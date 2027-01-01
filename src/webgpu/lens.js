// Relative depth separates foreground and background. Give out-of-focus
// silhouettes a soft edge instead of rejecting every tap on the other side.
// The radius is expressed as a fraction of the vertical field of view.
export function lensGather(N, {uv, read, depthAt, focus, aspect, aperture,
  softness = 0, motion = N.vec2(0), samples = 12}) {
  if (!Number.isInteger(samples) || samples < 3 || samples > 32) throw RangeError('Invalid lens taps');
  const z = depthAt(uv).max(.001).toVar();
  const defocus = d => d.sub(focus).abs().div(d).clamp();
  const center = defocus(z).toVar();
  const radius = center.mul(aperture).add(softness).toVar();
  // Keep the artist's softness and motion independent of optical blur.
  const strength = N.float(aperture).smoothstep(0,.002).toVar();
  const spread = center.smoothstep(.015,.4).toVar();
  let sum = read(uv), total = N.float(1);
  for (let i=0; i<samples; i++) {
    const angle = i*2.39996323, distance = Math.sqrt((i+.5)/samples);
    const disk = N.vec2(Math.cos(angle),Math.sin(angle)).mul(aspect).mul(distance);
    const p = uv.add(disk.mul(radius)).sub(motion.mul(i/(samples-1))).clamp().toVar();
    const other = depthAt(p).max(.001).toVar();
    const relative = other.sub(z).div(z).toVar();
    // Across an edge the nearer surface determines how much the two
    // colours may mix. Sharply focused edges retain a small AA footprint.
    const nearSpread = defocus(other).smoothstep(.015,.4);
    const coverage = N.mix(nearSpread, spread, relative.smoothstep(-.04,.04));
    const edge = relative.abs().smoothstep(.012,.12);
    const weight = edge.mul(coverage.oneMinus()).mul(strength).mul(-.94).add(1).toVar();
    sum = sum.add(read(p).mul(weight));
    total = total.add(weight);
  }
  return sum.div(total);
}
