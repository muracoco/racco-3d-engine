// Optional half-resolution receiver field. Derive view-space normals
// from signed axial depths. Foreground/backdrop edges and narrow silhouettes
// have no consistent tangent pair and contribute no contact darkening.
import { contactBands } from "./optics.js";

function horizonIntegral(N) {
  return N.wgslFn(`
    fn horizonIntegral(depths:texture_2d<f32>, q:vec2f, p:vec3f, n:vec3f, focal:vec2f, radius:f32)->f32{
      let size=vec2f(textureDimensions(depths));
      let v=normalize(-p);
      var covered=0.;
      for(var i=0;i<2;i++){
        let axis=select(vec2f(.92388,.38268),vec2f(-.38268,.92388),i==1);
        let tangent=normalize(vec3f(axis,0.)-v*dot(v.xy,axis));
        let projected=vec2f(dot(n,v),dot(n,tangent));
        let strength=length(projected);
        let angle=atan2(projected.y,max(projected.x,.0001));
        var visible=0.;
        for(var j=0;j<2;j++){
          let side=f32(j)*2.-1.;
          var horizon=-1.;
          for(var k=1;k<=4;k++){
            let d=radius*f32(k*k)/16.;
            let uv=q+side*axis*vec2f(.5,-.5)*focal*d/(-p.z);
            if(any(uv<=vec2f(0.))||any(uv>=vec2f(1.))){continue;}
            let z=textureLoad(depths,vec2i(uv*size),0).a;
            if(z<=0.){continue;}
            let ray=vec3f((uv*2.-1.)*vec2f(1.,-1.)/focal,-1.);
            let diff=ray*z-p;
            let len=max(.00001,length(diff));
            let falloff=1.-smoothstep(radius*.55,radius,len);
            // Ignore samples at or below the local tangent plane.
            let cosine=dot(diff,v)/len;
            let plane=dot(diff,n)/len;
            if(plane>.045){horizon=max(horizon,mix(-1.,cosine,falloff));}
          }
          let a=angle+clamp(side*acos(clamp(horizon,-1.,1.))-angle,-1.5707963,1.5707963);
          visible+=.25*(cos(angle)+2.*a*sin(angle)-cos(2.*a-angle));
        }
        covered+=strength*saturate(1.-visible);
      }
      return .5*covered;
    }`);
}

// The caller encodes one extra directional visibility in G if required.
// B and A carry log depth and facing for edge-aware reprojection. Use the
// existing depth history at its native resolution, not a max-depth mip.
export function receiverField(N, { history, size, focal, valid, mode = 'bands', radius = 1.6, contact }) {
  const { vec2, vec3, vec4, screenUV: q } = N;
  const depthAt = p => history.sample(p).level(0).a;
  const integral = mode === 'gtao' ? horizonIntegral(N) : null;
  return N.Fn(() => {
    const field = vec4(0).toVar();
    const z = depthAt(q).toVar();
    N.If(valid.greaterThan(.5).and(z.greaterThan(.35)).and(z.lessThan(126)), () => {
      const v = q.mul(2).sub(1).mul(vec2(1,-1)).div(focal);
      const p = vec3(v,-1).mul(z).toVar();
      const texel = vec2(1).div(size);
      const slope = d => {
        const a = depthAt(q.add(d)).sub(z), b = z.sub(depthAt(q.sub(d)));
        // On a plane the two one-sided tangents agree, even on steep
        // slopes. Preserve the shorter tangent but also track disagreement.
        return vec2(a.abs().lessThan(b.abs()).select(a,b), a.sub(b).abs());
      };
      const sx = slope(vec2(texel.x,0)).toVar(), sy = slope(vec2(0,texel.y)).toVar();
      const dx = sx.x, dy = sy.x;
      const span = texel.mul(2).mul(z).div(focal);
      const limit = span.x.max(span.y).mul(6).add(.025);
      const bend = sx.y.max(sy.y).div(limit);
      const confidence = bend.smoothstep(.18, 1.25).oneMinus();
      N.If(dx.abs().max(dy.abs()).lessThan(limit).and(bend.lessThan(1.25)), () => {
        const tx = vec3(span.x,0,0).add(vec3(v,-1).mul(dx));
        const ty = vec3(0,span.y.negate(),0).add(vec3(v,-1).mul(dy));
        const n = ty.cross(tx).normalize().toVar();
        const facing = n.dot(p.normalize().negate()).clamp().toVar();
        let occlusion = N.float(0);
        if (integral) {
          occlusion = integral(history,q,p,n,focal,N.float(radius)).mul(.58);
        } else if (mode === 'bands') {
          const bands = contactBands(N,{ depthAt, size, radius:radius*.5 });
          occlusion = bands.dot(vec2(.21,.12));
        }
        const fade = confidence.mul(facing.smoothstep(.08,.34)).mul(z.smoothstep(60,124).oneMinus());
        const shade = contact ? contact({ q,p,n,z,focal,depthAt }) : N.float(0);
        field.assign(vec4(occlusion.clamp(0,.38).mul(fade), shade.mul(fade), z.add(1).log2().div(7), facing));
      });
    });
    return field;
  })();
}

// Only a matching receiver may use the sampled occlusion. Both channels
// represent lost light. Sky, invalid history and offscreen taps yield zero.
export function receiveField(N, { map, previousClip, normal, view }) {
  const z = previousClip.w;
  const q = previousClip.xy.div(z.max(.001)).mul(N.vec2(.5,-.5)).add(.5);
  const data = N.texture(map,q).level(0);
  const margin = q.min(q.oneMinus());
  const edge = margin.x.min(margin.y).smoothstep(0,.015);
  const error = data.b.mul(7).exp2().sub(1).sub(z).abs().div(z.max(1));
  const facing = normal.dot(view).abs();
  const trust = error.smoothstep(.014,.038).oneMinus()
    .mul(data.a.sub(facing).abs().smoothstep(.12,.32).oneMinus()).mul(edge);
  return data.rg.mul(trust);
}

// March only toward the key light, in the history camera's view space.
// Adjacent hits are required, so a single stray sample cannot cast a line.
// Contact is a missing fraction of direct light, independent of AO.
export function sunContact(N, {p,n,z,focal,depthAt}, light, {
  reach = .55, thickness = .14, fadeStart = 18, fadeEnd = 45,
} = {}) {
  const shade = N.float(0).toVar();
  N.If(z.lessThan(fadeEnd).and(n.dot(light).greaterThan(.025)), () => {
    const last = N.float(0).toVar();
    for (let i=1; i<=8; i++) {
      const point = p.add(light.mul(i * reach / 8));
      const expected = point.z.negate();
      const uv = point.xy.mul(focal).mul(N.vec2(.5,-.5)).div(expected.max(.001)).add(.5);
      const margin = uv.min(uv.oneMinus());
      const sample = depthAt(uv).toVar();
      const delta = expected.sub(sample);
      const hit = delta.smoothstep(.012,.035)
        .mul(delta.smoothstep(thickness*.75,thickness).oneMinus())
        .mul(margin.x.min(margin.y).smoothstep(.002,.015))
        .mul(sample.greaterThan(.35).select(1,0)).toVar();
      shade.assign(shade.max(last.min(hit)));
      last.assign(hit);
    }
  });
  return shade.mul(z.smoothstep(fadeStart,fadeEnd).oneMinus()).mul(.36);
}

// A finite line caster with a smooth penumbra. Positions, radius, and
// light direction share one world basis. No texture, geometry or pass.
export function segmentContact(N, point, light, a, b, radius) {
  const axis = b.sub(a);
  const tangent = axis.sub(light.mul(axis.dot(light)));
  const delta = point.sub(a);
  const t = delta.dot(tangent).div(tangent.dot(tangent).max(.00001)).clamp();
  const ray = axis.mul(t).sub(delta);
  const depth = ray.dot(light);
  const distance = ray.sub(light.mul(depth)).length();
  const spread = depth.max(0).mul(.15).add(.032);
  return distance.smoothstep(radius.sub(spread).max(0),radius.add(spread)).oneMinus()
    .mul(depth.smoothstep(-.055,.015)).mul(depth.smoothstep(.24,.55).oneMinus());
}
