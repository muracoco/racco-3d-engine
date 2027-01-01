// Experimental, opt-in TSL nodes. Elevations use a UNORM quarter turn.
// A fixed azimuth needs just one number per vertex. For a moving light,
// azimuth rows go from world +X toward +Z, at 45 degree intervals.
export function horizonVisibility(N, light, elevation, bearings, halfAngle = Math.PI / 360) {
  let angle = elevation;
  if (bearings) {
    const blend = N.wgslFn(`
      fn horizonAt(d:vec2f,a:vec4f,b:vec4f)->f32 {
        let u=fract(atan2(d.y,d.x)*.15915494309)*8.;
        let i=u32(u)&7u;
        let j=(i+1u)&7u;
        let l=select(a[i&3u],b[i&3u],i>=4u);
        let h=select(a[j&3u],b[j&3u],j>=4u);
        return mix(l,h,fract(u));
      }`);
    angle = blend(light.xz, bearings[0], bearings[1]);
  }
  const height = light.y.clamp(-1, 1).asin();
  return height.sub(angle.mul(Math.PI / 2)).smoothstep(-halfAngle, halfAngle);
}

// Return the near interval's fraction. The caller partitions one screen-door
// pattern into [0, near) and [near, 1), including in depth/normal variants.
// Height and distance must use the same units as transitionWidth.
export function projectedLod(distance, height, focalPixels, crossoverPixels, transitionWidth) {
  const center = height * focalPixels / crossoverPixels;
  const u = Math.max(0, Math.min(1, (distance - center) / transitionWidth + .5));
  return 1 - u * u * (3 - 2 * u);
}

// Capture convention: +Z to +X, then elevation from the equator up to the
// pole. Stacks are arranged vertically. Inputs are linear premultiplied
// RGBA8 and coverage-weighted object normal + front depth, per-tile mips.
// No automatic atlas mip generation, private textures or render passes.
export function hemispherePair(N, { color, surface, cols, rows, stacks, tile, levels },
                               { direction, rotation, stack, uv, projectedHeight, parallax = 0 }) {
  const { vec2, varying, mix, texture } = N;
  const turn = N.atan(direction.x, direction.z).sub(rotation).div(2 * Math.PI).fract().mul(cols);
  const row = direction.y.clamp().asin().mul((rows - 1) * 2 / Math.PI).round().add(stack.mul(rows));
  const x = turn.floor();
  const level = varying(N.float(tile[1]).div(projectedHeight.max(1)).log2().clamp(0, levels - 1));
  // Even the coarser trilinear footprint stays inside one capture.
  const guard = level.ceil().exp2().mul(.5).div(vec2(...tile));
  const st = uv.max(guard).min(guard.oneMinus());
  const coord = column => varying(vec2(column, row)).add(st).div(vec2(cols, rows * stacks));
  const a = coord(x), b = coord(x.add(1).mod(cols));
  let left = a, right = b;
  const phase = varying(turn.fract());
  if (parallax) {
    // The surface atlas stores premultiplied front depth. Pivot at
    // mid-depth and keep both bilinear footprints inside their capture.
    const shift = (p, angle) => {
      const coverage = texture(color,p).level(level).a;
      const z = texture(surface,p).level(level).a.div(coverage.max(.001)).clamp();
      const du = z.sub(.5).mul(angle).mul(parallax*2*Math.PI/cols)
        .mul(coverage.smoothstep(.08,.4)).clamp(-.08,.08);
      const offset = st.x.add(du).clamp(guard.x,guard.x.oneMinus()).sub(st.x);
      return p.add(vec2(offset.div(cols),0));
    };
    left = shift(a,phase);
    right = shift(b,phase.sub(1));
  }
  const ca = texture(color, left).level(level), cb = texture(color, right).level(level);
  const na = texture(surface, left).level(level), nb = texture(surface, right).level(level);
  // Favour the nearer surface when two projections hit different branches.
  // Coverage stays continuous through the 7 -> 0 wrap, including disocclusion.
  const dz = nb.w.div(cb.w.max(.001)).sub(na.w.div(ca.w.max(.001)));
  const weight = phase.add(dz.clamp(-.5, .5).mul(phase).mul(phase.oneMinus()));
  const rgba = mix(ca, cb, weight);
  const normal = mix(na.xyz, nb.xyz, weight).mul(2).sub(rgba.w);
  return {
    albedo: rgba.rgb.div(rgba.w.max(.001)),
    coverage: mix(ca.w, cb.w, phase),
    normal: normal.div(normal.length().max(.001))
  };
}
