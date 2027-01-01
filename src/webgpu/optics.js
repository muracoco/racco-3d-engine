// TSL render graph helpers. The caller supplies the nodes, scheduling callback
// and scratch pyramid, so no renderer, textures or frame state are retained.
export function hdrPyramid(N, { levels, source, emissive, size, threshold, pass, localLight = false, resolved = null, guideSource = null, exposure = null }) {
  if (levels.length < 2) throw new RangeError('Two or more bloom levels required');
  const { vec2, vec3, vec4, texture, screenUV: uv, luminance, mix } = N;
  // Optionally carry compressed scene luminance in the unused alpha lane.
  // It must come from the pre-threshold image, independent of emissive FX.
  const read = (t, p = uv) => {
    // A history texture changes role every frame. Keep its reference node
    // rather than capturing one side of the ping-pong pair at graph setup.
    if (resolved && t === source) return resolved.sample(p).rgb;
    const rgba = texture(t.texture, p);
    return !localLight || t === source ? rgba.rgb : rgba;
  };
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
    let c;
    if (i === 0) {
      // Same five fetches as the regular downsample. Reweight only the
      // first footprint, before adding the separate emissive layer. Keep
      // metering independent of the firefly filter and the bloom knee.
      const center = read(previous);
      let sum = center.mul(.35);
      const weight = rgb => luminance(rgb).max(0).mul(.25).add(1).reciprocal();
      let total = weight(center).mul(.35), filtered = center.mul(total);
      for (const x of [-1, 1]) for (const y of [-1, 1]) {
        const tap = read(previous, uv.add(vec2(x, y).div(size)));
        const w = weight(tap).mul(.1625);
        sum = sum.add(tap.mul(.1625));
        total = total.add(w);
        filtered = filtered.add(tap.mul(w));
      }
      c = mix(sum, filtered.div(total.max(1e-6)), .64);
      const guide = localLight ? luminance(resolved ? texture(source.texture, uv).rgb : sum).max(0) : null;
      c = (resolved ? c : c.add(emissive)).clamp(0, 64);
      const sceneL = luminance(c);
      const l = exposure ? sceneL.mul(exposure) : sceneL;
      const excess = l.sub(threshold);
      const knee = excess.add(.5).clamp().pow(2).mul(.5);
      c = c.mul(knee.max(excess).div(l.max(.001)));
      if (localLight) c = vec4(c, guideSource ? texture(guideSource, uv).a : guide.div(guide.add(1)));
    } else c = mix(read(previous), cross(previous, 2 ** i, true), .65);
    if (localLight) pass(target, c, true);
    else pass(target, c);
    previous = target;
  }
  // Reconstruct coarse to fine. A single fetch feeds the full-size composite.
  for (let i = levels.length - 2; i >= 0; i--) {
    const [fine, target] = levels[i];
    const stride = 2 ** (i + 1);
    const halo = cross(previous, stride * 1.75, true);
    const detail = cross(fine, stride * 1.35, false);
    const combined = mix(detail, halo, i === 0 ? .48 : .375);
    if (localLight) pass(target, vec4(combined.rgb, mix(detail.a, halo.a, .80)), true);
    else pass(target, combined);
    previous = target;
  }
  // Six rays. Bake the aperture and energy weights once in JS rather than
  // executing nested dynamic loops and trigonometry for every pixel.
  let rays = vec3(0);
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 3 * i + .25;
    const dir = vec2(Math.cos(a), Math.sin(a)).div(size);
    for (const [radius, strength] of [[3, .52], [11, .31], [28, .17]]) {
      const c = read(previous, uv.add(dir.mul(radius))).rgb;
      const peak = c.r.max(c.g).max(c.b);
      const brightness = exposure ? peak.mul(exposure) : peak;
      rays = rays.add(c.mul(brightness.smoothstep(.32, 1.8)).mul(strength));
    }
  }
  const reconstructed = read(previous);
  const result = { glow: reconstructed.rgb, rays: rays.mul(.018).min(.45) };
  if (localLight) result.guide = reconstructed.a;
  return result;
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

// Perspective reprojection. Pack linear eye distance in a floating-point
// history alpha lane. Reject disoccluded surfaces before colour clipping,
// including old samples that happen to have the same luminance as the snow.
export function depthHistory(N, { current, previous, expectedDepth, depth, minColor, maxColor, weight, filter, reactive }) {
  const error = previous.a.sub(expectedDepth).abs().div(expectedDepth.max(1));
  const sameSurface = error.smoothstep(.008, .055).oneMinus();
  if (filter) {
    // Preserve the linear depth magnitude. Its sign suppresses a second
    // trail on the first clear frame after an emitter or disocclusion.
    const trust = weight.mul(sameSurface).mul(reactive.oneMinus())
      .mul(previous.a.greaterThan(0).select(1, 0));
    const rgb = filter(previous.rgb, trust.clamp(0, .9));
    return N.vec4(rgb, depth.clamp(0, 65504).mul(reactive.greaterThan(.08).select(-1, 1)));
  }
  const change = N.luminance(current.sub(previous.rgb).abs());
  const stable = change.smoothstep(.08, .42).mul(.84).oneMinus();
  const bounded = previous.rgb.clamp(minColor, maxColor);
  const blend = weight.mul(sameSurface).mul(stable).clamp(0, .92);
  return N.vec4(N.mix(current, bounded, blend), depth.clamp(0, 65504));
}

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

// Use the pre-bloom measurement. Additive lights may change RGB but must
// not change the artistic exposure of the geometry behind them.
export function localExposure(N, guide, color, key = .155) {
  const l = guide.clamp(.001,.97);
  const mean = l.div(l.oneMinus());
  const gain = N.float(key).div(mean.add(.018)).log2().mul(.074).clamp(-.13,.16).exp2();
  return N.mix(gain,1,color.r.max(color.g).max(color.b).smoothstep(.48,1.22));
}

// Photographic aperture in normalised vertical UV units. A nearer in-focus
// object blocks the background; it must not be smeared across a blurred one.
export function lensGather(N, {uv, read, depthAt, focus, aspect, aperture,
  softness = 0, motion = N.vec2(0), samples = 12}) {
  if (!Number.isInteger(samples) || samples < 3 || samples > 32) throw RangeError('Invalid lens taps');
  const z = depthAt(uv).max(.001).toVar();
  const coc = d => d.sub(focus).abs().div(d.max(.001)).clamp();
  const radius = coc(z).mul(aperture).add(softness);
  let sum = read(uv), total = N.float(1);
  for (let i=0; i<samples; i++) {
    const angle = i*2.39996323, distance = Math.sqrt((i+.5)/samples);
    const disk = N.vec2(Math.cos(angle),Math.sin(angle)).mul(aspect).mul(distance);
    const p = uv.add(disk.mul(radius)).sub(motion.mul(i/(samples-1))).clamp();
    const other = depthAt(p).toVar();
    const related = other.sub(z).abs().div(z).smoothstep(.01,.08).oneMinus();
    const foreground = other.lessThan(z).select(coc(other).smoothstep(distance*.6,distance),0);
    const weight = related.max(foreground);
    sum = sum.add(read(p).mul(weight));
    total = total.add(weight);
  }
  return sum.div(total);
}
