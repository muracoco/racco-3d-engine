import { Color, ConeGeometry, Group, IcosahedronGeometry, Mesh } from "three/webgpu";
import { Fn, Loop, interleavedGradientNoise, screenCoordinate, cos, float, screenSize, sin, uniform, uv, vec2, vec3 } from "three/tsl";
import { budget, controls, glow, gradient, mount } from "./base.js";
import { bright, optical } from "./optics.js";

function flare(options, params, rays, colors, level) {
  const { scene, width = .04, color = 0xffffff, radiance = 3 } = options;
  const root = new Group();
  const source = uniform(new Color(color).multiplyScalar(radiance));
  const glowColor = bright(source, params.threshold).mul(params.intensity);
  const core = new Mesh(new IcosahedronGeometry(width*1.7, level.index), glow(glowColor, float(1)));
  root.add(core);
  const spike = new ConeGeometry(width, 1, 5+level.index*2).translate(0, .5, 0);
  const shimmer = params.time.mul(13).sin().mul(params.shimmer).add(1);
  const rgb = gradient(colors, uv().y).mul(glowColor).mul(shimmer);
  const material = glow(rgb, uv().y.oneMinus().pow(1.6));
  const beams = rays.map((_, i) => {
    const beam = new Mesh(spike, material);
    beam.rotation.x = .21*Math.sin(i*2.4);
    root.add(beam);
    return beam;
  });
  function align() {
    rays.forEach((weight, i) => {
      const beam = beams[i];
      beam.visible = weight.value > 0;
      beam.rotation.z = params.rotation.value + i*2*Math.PI/rays.length - Math.PI/2;
      beam.scale.y = params.length.value * weight.value *
        (1 + params.shimmer.value * Math.sin(params.time.value*15 + i*7.2));
    });
  }
  align();
  return mount(scene, root, params, align);
}

export function createStarglow(options = {}) {
  const { mode = "post", threshold = .8, length = mode === "local" ? 1 : .22,
    rotation = 0, directions = [1,1,1,1], shimmer = .08,
    colors = [0xfffffa, 0x70dcff, 0x496aff, 0xf376d2] } = options;
  if (!directions.length || directions.length > 8) throw RangeError("Expected 1–8 rays");
  const level = budget(options.quality);
  const params = { ...controls(options), threshold: uniform(threshold), length: uniform(length),
    shimmer: uniform(shimmer), rotation: uniform(rotation), directions: directions.map(x => uniform(Number(x))) };
  if (mode === "local") return flare(options, params, params.directions, colors, level);
  const taps = [5, 9, 15, 24][level.index];
  return optical(options, params, input => Fn(() => {
    const sum = vec3(0).toVar();
    const aspect = vec2(screenSize.y.div(screenSize.x), 1);
    const deltas = params.directions.map((weight, i) => {
      const angle = params.rotation.add(i*2*Math.PI/directions.length);
      const flicker = sin(params.time.mul(13).add(i*7.2)).mul(params.shimmer).add(1);
      return vec2(cos(angle), sin(angle)).mul(aspect).mul(weight).mul(params.length).mul(flicker).toVar();
    });
    // Stratify the ray samples so a small highlight doesn't repeat as a row of disks.
    const jitter = interleavedGradientNoise(screenCoordinate.xy).toVar();
    Loop(taps, ({ i }) => {
      const t = float(i).add(jitter).div(taps).pow(1.5).toVar();
      const tint = gradient(colors, t).mul(t.oneMinus().pow(1.8)).toVar();
      for (const [j, delta] of deltas.entries()) {
        const sample = uv().sub(delta.mul(t));
        const source = bright(input.sample(sample).rgb, params.threshold);
        const edge = sample.sub(.5).abs();
        const inside = edge.x.max(edge.y).lessThan(.5);
        const enabled = params.directions[j].greaterThan(0).and(inside);
        sum.addAssign(enabled.select(source.mul(tint), vec3(0)));
      }
    });
    return sum.mul(params.intensity).div(taps);
  })());
}
