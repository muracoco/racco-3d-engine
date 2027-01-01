// Optional linear-HDR temporal filter. No state, allocation of targets or
// frame rotation here. The caller owns both histories and the jitter.
import { depthHistory } from "./optics.js";

// One decision for reprojection, motion vectors and optical history. Begin
// before submitting the graph. Only a completed submission is a predecessor.
// A skipped commit (failed submission) cannot leak a half-written sample.
export function createTemporalSequence(maxGap = .1) {
  if (!Number.isFinite(maxGap) || maxGap <= 0) throw new RangeError("Expected a positive history interval");
  let revision = 0, last = 0, key, pending = false, valid = false, delta = 0;
  function reset() {
    if (pending || valid) revision++;
    pending = valid = false;
    delta = 0;
    key = undefined;
  }
  return {
    get revision() { return revision; },
    get valid() { return valid; },
    get delta() { return delta; },
    begin(now, scope, active = true) {
      if (pending) reset();
      const elapsed = now - last;
      const running = active && Number.isFinite(now);
      const reuse = running && valid && key === scope && elapsed >= 0 && elapsed <= maxGap;
      if (!reuse) reset();
      delta = reuse ? elapsed : 0;
      valid = false;
      pending = running;
      last = now;
      key = running ? scope : undefined;
      return reuse;
    },
    commit() {
      valid = pending;
      pending = false;
    },
    reset,
  };
}

// Separable Catmull-Rom. Merge the two positive central weights on each
// axis into a single bilinear sample. Never convolve the history depth.
function cubic(N, image, coord, size) {
  const p = coord.mul(size);
  const center = p.sub(.5).floor().add(.5);
  const f = p.sub(center), square = f.mul(f);
  const a = f.mul(f.oneMinus()).mul(f.oneMinus()).mul(-.5);
  const d = square.mul(f.sub(1)).mul(.5);
  const c = f.mul(square.mul(-1.5).add(f.mul(2)).add(.5));
  const middle = a.add(d).oneMinus();
  const points = [center.sub(1), center.add(c.div(middle)), center.add(2)];
  const weights = [a, middle, d];
  let value = N.vec3(0);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
    const q = N.vec2(points[x].x, points[y].y).div(size);
    value = value.add(image.sample(q).level(0).rgb.mul(weights[x].x.mul(weights[y].y)));
  }
  return value.max(0);
}

// Clamp a ray from the centre of the variance box rather than clipping
// each channel independently. Undo the luminance compression after mixing.
export function hdrHistory(N, {
  source, coord, size, current, previous, expectedDepth, depth, weight,
  speed, reactive, exposureRatio = 1, five = false, catmull = false, adaptive = false, neighbours,
}) {
  const compress = N.wgslFn(`
    fn compressHistory(rgb:vec3f)->vec3f {
      let c = max(rgb,vec3f(0.));
      let y = dot(c,vec3f(.25,.5,.25));
      return vec3f(y,(c.r-c.b)*.5,c.g-y)/(1.+y);
    }`);
  const resolve = N.wgslFn(`
    fn resolveHistory(rgb:vec3f, past:vec3f, mean:vec3f, second:vec3f,
                      low:vec3f, high:vec3f, trust:f32, motion:f32)->vec3f {
      if (trust<=0.) {return rgb;}
      let radius = sqrt(max(second-mean*mean,vec3f(0.)))*mix(1.22,.82,motion);
      let lo = max(low,mean-radius);
      let hi = min(high,mean+radius);
      let mid = .5*(lo+hi);
      let offset = past-mid;
      let extent = abs(offset)/max((hi-lo)*.5,vec3f(.00001));
      let clipped = mid+offset/max(1.,max(max(extent.x,extent.y),extent.z));
      let now = compressHistory(rgb);
      let change = abs(now.x-past.x)/max(.12,max(now.x,past.x));
      // Stable subpixel edges fluctuate around their local average.
      // Do not apply that tolerance to moving or newly exposed pixels.
      let detail = smoothstep(.02,.24,high.x-low.x)*(1.-motion);
      let stability = 1.-smoothstep(.08+.06*detail,.54+.08*detail-.16*motion,change);
      let fade = 1.-smoothstep(.84,.95,past.x);
      let value = mix(now,clipped,trust*stability*fade);
      let y = value.x;
      return max(vec3f(0.),vec3f(y+value.y-value.z,y+value.z,y-value.y-value.z)/max(.00001,1.-y));
    }`, [compress]);
  const pixel = coord.mul(size).floor().add(.5);
  const offsets = [[0,0], [1,0], [-1,0], [0,1], [0,-1]];
  if (!five) offsets.push([1,1], [1,-1], [-1,1], [-1,-1]);
  return N.Fn(() => {
    const rgb = (catmull ? cubic(N, source, coord, size) : current).toVar();
    const hot = rgb.r.max(rgb.g).max(rgb.b).smoothstep(5, 12);
    const motion = speed.clamp().toVar();
    // A nearer previous sample indicates a newly uncovered background.
    // Use the magnitude here. Signed validity is checked by depthHistory.
    const uncovered = expectedDepth.sub(previous.a.abs()).div(expectedDepth.max(1))
      .smoothstep(.006, N.mix(.035, .016, motion));
    const reject = reactive.max(hot).max(uncovered).clamp().toVar();
    const limit = adaptive
      ? N.mix(.93, .62, motion).mul(N.mix(1, .65, reject))
      : N.mix(.90, .70, motion);
    return depthHistory(N, {
      current: rgb, previous, expectedDepth, depth,
      weight: weight.clamp().mul(limit), reactive: reject,
      filter: (past, trust) => {
        const result = rgb.toVar();
        N.If(trust.greaterThan(0), () => {
          let sum = N.vec3(0), squared = N.vec3(0), low, high;
          for (const [i, [x,y]] of offsets.entries()) {
            // Reuse only exact pixel-centre samples, never a jittered tap.
            const tap = neighbours?.[i] ?? source.sample(pixel.add(N.vec2(x, y)).div(size)).level(0).rgb;
            const q = compress(tap).toVar();
            low = low ? low.min(q) : q;
            high = high ? high.max(q) : q;
            sum = sum.add(q);
            squared = squared.add(q.mul(q));
          }
          result.assign(resolve(rgb, compress(past.mul(exposureRatio)), sum.div(offsets.length),
            squared.div(offsets.length), low, high, trust, motion));
        });
        return result;
      },
    });
  })();
}

// Advect a premultiplied bank, not the composited sky. Borrow two equal MRTs.
// RGBA = radiance + transmission. Second attachment = radial first moment,
// transmission, opaque radial limit and caller diagnostics. Publish only on
// success, keeping the bindings live even when a material outlives a frame.
export function cloudHistory(T,N,targets){
  if(targets.length!==2 || targets[0]===targets[1] ||
    targets.some(t=>t.textures?.length!==2))throw Error('Cloud history needs two independent MRTs');
  const current=N.texture(targets[0].textures[0]),geometry=N.texture(targets[0].textures[1]);
  const past=N.texture(targets[1].textures[0]),oldGeometry=N.texture(targets[1].textures[1]);
  const valid=N.uniform(0),rotation=N.uniform(new T.Matrix4()),translation=N.uniform(new T.Vector3());
  const sun=new T.Vector3(),lastEye=new T.Vector3();
  let index=0,ready=false,power=0,width,height;
  function bind(){
    const write=targets[index],read=targets[1-index];
    current.value=write.textures[0];geometry.value=write.textures[1];
    past.value=read.textures[0];oldGeometry.value=read.textures[1];
  }
  function resolve(value,ray,metres,limit,uv){
    const result=value.toVar();
    N.If(valid.greaterThan(0).and(value.a.lessThan(.9999)),()=>{
      const delta=translation.add(ray.mul(metres));
      const clip=rotation.mul(N.vec4(delta,0));
      const q=clip.xy.div(clip.w.max(.001)).mul(N.vec2(.5,-.5)).add(.5);
      const edge=q.min(q.oneMinus());
      N.If(clip.w.greaterThan(0).and(edge.x.min(edge.y).greaterThan(0)),()=>{
        const g=oldGeometry.sample(q).level(0),h=past.sample(q).level(0);
        const shift=q.sub(uv).length().smoothstep(.015,.10).oneMinus();
        const disjoint=g.r.sub(delta.length()).abs().div(metres.max(120)).smoothstep(.04,.12);
        const depth=g.b.sub(limit).abs().div(limit.max(50)).smoothstep(.014,.055);
        const weight=valid.mul(shift).mul(disjoint.max(depth).oneMinus())
          .mul(g.g.sub(value.a).abs().smoothstep(.045,.25).oneMinus());
        const room=value.abs().mul(.24).add(.022);
        result.assign(N.mix(value,h.clamp(value.sub(room),value.add(room)),weight));
      });
    });
    return result;
  }
  return {current,geometry,valid,resolve,
    get target(){return targets[index];},
    begin(eye,advection,light,intensity,continuous){
      bind();
      translation.value.copy(eye).sub(lastEye).sub(advection);
      const change=light.distanceTo(sun)*8+Math.abs(power-intensity);
      valid.value=ready&&continuous&&width===targets[0].width&&height===targets[0].height
        ? .78*Math.max(0,1-change*4) : 0;
    },
    commit(camera,projection,eye,light,intensity,save){
      ready=save;
      if(!save)return;
      width=targets[0].width;height=targets[0].height;
      rotation.value.multiplyMatrices(projection,camera.matrixWorldInverse);
      lastEye.copy(eye);sun.copy(light);power=intensity;
      index=1-index;
    },
    reset(){ready=false;valid.value=0;},
    warm(draw){
      valid.value=0;ready=false;
      const initial=index;
      try {for(index=0;index<2;index++){bind();draw();}}
      finally {index=initial;bind();}
    }
  };
}

// Actor RG is previous UV (bottom origin), B current axial depth, A
// previous depth. Borrow a neighbour's displacement only for a matching
// surface, and translate the endpoint back to the centre of this pixel.
export function dilateMotion(N, actor, uv, pixel, depth) {
  const center = actor.sample(uv).level(0).toVar();
  let best = center;
  const error = sample => sample.a.greaterThan(0).select(sample.b.sub(depth).abs(),1e8);
  let score = error(center);
  for (const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const step = pixel.mul(N.vec2(x,y));
    const coord = uv.add(step).clamp(pixel.mul(.5),pixel.mul(.5).oneMinus());
    const tap = actor.sample(coord).level(0).toVar();
    const candidate = error(tap);
    const offset = coord.sub(uv).mul(N.vec2(1,-1));
    const better = candidate.add(.001).lessThan(score).and(candidate.lessThan(depth.mul(.01).add(.01)));
    best = better.select(N.vec4(tap.xy.sub(offset), tap.zw), best);
    score = better.select(candidate,score);
  }
  return best;
}
