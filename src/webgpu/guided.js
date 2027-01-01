// Choose an actual surface from a 2x2 footprint, never an interpolated
// depth between two silhouettes. Prefer the front in the case of a tie.
export function representativeDepth(N, read, uv, pixel) {
  const at = (x,y) => read(uv.add(pixel.mul(N.vec2(x,y)))).toVar();
  const a = at(-.5,-.5), b = at(.5,-.5), c = at(-.5,.5), d = at(.5,.5);
  return a.min(b).max(c.min(d)).min(a.max(b).min(c.max(d)));
}

// Joint reconstruction. Reject taps across a depth or normal discontinuity.
// Caller supplies the depth decoder since packed AO, mist and cloud data differ.
export function guidedSample(N, image, uv, size, depth, decode, fallback, agreement) {
  const pos = uv.mul(size).sub(.5);
  const f = pos.fract();
  let sum = N.vec4(0), weight = N.float(0);
  for (const i of [0,1]) for (const j of [0,1]) {
    const p = pos.floor().add(N.vec2(i,j)).clamp(N.vec2(0),size.sub(1));
    const tap = image.load(N.ivec2(p)).toVar();
    const error = decode(tap).sub(depth).abs().div(depth.max(1));
    const spatial = (i ? f.x : f.x.oneMinus()).mul(j ? f.y : f.y.oneMinus());
    const w = spatial.mul(error.smoothstep(.012,.09).oneMinus()).mul(agreement ? agreement(tap) : 1);
    weight = weight.add(w);
    sum = sum.add(tap.mul(w));
  }
  return weight.greaterThan(.001).select(sum.div(weight.max(.001)),fallback);
}
