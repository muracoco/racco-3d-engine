// Optional linear-HDR temporal filter. No state, allocation of targets or
// frame rotation here. The caller owns both histories and the jitter.
import { depthHistory } from "./optics.js";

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
  speed, reactive, exposureRatio = 1, five = false, catmull = false,
}) {
  const compress = N.wgslFn(`
    fn compressHistory(rgb:vec3f)->vec3f {
      let c = max(rgb,vec3f(0.));
      let y = dot(c,vec3f(.25,.5,.25));
      return vec3f(y,(c.r-c.b)*.5,c.g-y)/(1.+y);
    }`);
  const resolve = N.wgslFn(`
    fn resolveHistory(rgb:vec3f, past:vec3f, mean:vec3f, second:vec3f,
                      low:vec3f, high:vec3f, trust:f32)->vec3f {
      if (trust<=0.) {return rgb;}
      let radius = sqrt(max(second-mean*mean,vec3f(0.)))*1.15;
      let lo = max(low,mean-radius);
      let hi = min(high,mean+radius);
      let mid = .5*(lo+hi);
      let offset = past-mid;
      let extent = abs(offset)/max((hi-lo)*.5,vec3f(.00001));
      let clipped = mid+offset/max(1.,max(max(extent.x,extent.y),extent.z));
      let now = compressHistory(rgb);
      let change = abs(now.x-past.x)/max(.12,max(now.x,past.x));
      let stability = 1.-smoothstep(.08,.54,change);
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
    const reject = reactive.max(hot).clamp().toVar();
    const limit = N.mix(.90, .78, speed.clamp());
    return depthHistory(N, {
      current: rgb, previous, expectedDepth, depth,
      weight: weight.clamp().mul(limit), reactive: reject,
      filter: (past, trust) => {
        const result = rgb.toVar();
        N.If(trust.greaterThan(0), () => {
          let sum = N.vec3(0), squared = N.vec3(0), low, high;
          for (const [x, y] of offsets) {
            const tap = source.sample(pixel.add(N.vec2(x, y)).div(size)).level(0).rgb;
            const q = compress(tap).toVar();
            low = low ? low.min(q) : q;
            high = high ? high.max(q) : q;
            sum = sum.add(q);
            squared = squared.add(q.mul(q));
          }
          result.assign(resolve(rgb, compress(past.mul(exposureRatio)), sum.div(offsets.length),
            squared.div(offsets.length), low, high, trust));
        });
        return result;
      },
    });
  })();
}
