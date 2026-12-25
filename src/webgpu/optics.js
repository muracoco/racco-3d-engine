// TSL render graph helpers. The caller supplies the nodes, scheduling callback
// and scratch pyramid, so no renderer, textures or frame state are retained.
export function hdrPyramid(N, { levels, source, emissive, size, threshold, pass }) {
  if (levels.length < 2) throw new RangeError('Two or more bloom levels required');
  const { vec2, vec3, texture, screenUV: uv, luminance, mix } = N;
  const read = (t, p = uv) => texture(t.texture, p).rgb;
  function cross(t, stride, diagonal) {
    const d = vec2(stride).div(size);
    const pair = v => read(t, uv.add(v)).add(read(t, uv.sub(v)));
    const a = diagonal ? d : d.mul(vec2(1, 0));
    const b = diagonal ? d.mul(vec2(1, -1)) : d.mul(vec2(0, 1));
    return pair(a).add(pair(b)).mul(.25);
  }
  // Bilinear taps on alternating axes prefilter before each decimation.
  let previous = source;
  for (const [i, [target]] of levels.entries()) {
    let c = mix(read(previous), cross(previous, 2 ** i, true), .65);
    if (i === 0) {
      c = c.add(emissive).clamp(0, 64);
      const l = luminance(c), excess = l.sub(threshold);
      const knee = excess.add(.5).clamp().pow(2).mul(.5);
      c = c.mul(knee.max(excess).div(l.max(.001)));
    }
    pass(target, c);
    previous = target;
  }
  // Reconstruct coarse to fine. A single fetch feeds the full-size composite.
  for (let i = levels.length - 2; i >= 0; i--) {
    const [fine, target] = levels[i];
    const stride = 2 ** (i + 1);
    const halo = cross(previous, stride * 1.75, true);
    pass(target, mix(cross(fine, stride * 1.35, false), halo, i === 0 ? .48 : .375));
    previous = target;
  }
  // Six rays. Bake the aperture and energy weights once in JS rather than
  // executing nested dynamic loops and trigonometry for every pixel.
  let rays = vec3(0);
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 3 * i + .25;
    const dir = vec2(Math.cos(a), Math.sin(a)).div(size);
    for (const [radius, strength] of [[3, .52], [11, .31], [28, .17]]) {
      const c = read(previous, uv.add(dir.mul(radius)));
      const peak = c.r.max(c.g).max(c.b);
      rays = rays.add(c.mul(peak.smoothstep(.32, 1.8)).mul(strength));
    }
  }
  return { glow: read(previous), rays: rays.mul(.018).min(.45) };
}

// Symmetric depth pairs reject the first-order slope of a plane. A ramp
// should not darken merely because the camera looks downhill. Output the
// narrow and broad bands separately so a consumer can tint indirect light.
export function contactBands(N, { depthAt, size, radius = 1 }) {
  const { vec2, screenUV: uv } = N;
  const z = depthAt(uv);
  const extent = size.y.mul(radius).div(z.max(1)).clamp(3, size.y.mul(.055));
  function band(scale, diagonal) {
    const r = extent.mul(scale).max(1.5);
    const span = r.mul(z).div(size.y).max(.01);
    const value = v => {
      const d = vec2(...v).mul(r).div(size);
      const a = z.sub(depthAt(uv.add(d))), b = z.sub(depthAt(uv.sub(d)));
      const h = a.add(b).div(span);
      const blocker = a.max(b).div(span);
      return h.smoothstep(.08, 1.6).mul(blocker.smoothstep(1.8, 5).oneMinus());
    };
    return diagonal ? value([.7071, .7071]).add(value([.7071, -.7071]))
      : value([1, 0]).add(value([0, 1]));
  }
  return vec2(band(.22, false), band(1, true)).mul(.5).mul(z.smoothstep(55, 155).oneMinus());
}
