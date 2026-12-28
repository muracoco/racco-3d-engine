import { Vector2, Vector3 } from "three/webgpu";
import { Fn, If, Loop, interleavedGradientNoise, screenCoordinate, float, luminance, sin, uniform, uv } from "three/tsl";
import { budget, controls, gradient } from "./base.js";
import { bright, optical } from "./optics.js";

export function createShine(options = {}) {
  const { source = [.5,.5], length = .85, threshold = .65, shimmer = .08,
    colors = [0x214989, 0xf69c52, 0xfff7cf] } = options;
  const taps = [12, 20, 36, 56][budget(options.quality).index];
  const world = new Vector3();
  const point = uniform(new Vector2());
  const visible = uniform(1);
  function track(camera) {
    if (source.isVector2) point.value.copy(source);
    else if (source.length === 2 && Array.isArray(source)) point.value.fromArray(source);
    else {
      if (source.isObject3D) source.getWorldPosition(world);
      else if (source.isVector3) world.copy(source);
      else world.fromArray(source);
      camera.updateWorldMatrix(true, false);
      world.applyMatrix4(camera.matrixWorldInverse);
      visible.value = world.z < -camera.near ? 1 : 0;
      if (!visible.value) return;
      world.applyMatrix4(camera.projectionMatrix);
      point.value.set(world.x*.5+.5, .5-world.y*.5);
    }
  }
  const params = { ...controls(options), point, length: uniform(length),
    threshold: uniform(threshold), shimmer: uniform(shimmer) };
  return optical(options, params, input => Fn(() => {
    const sum = float(0).toVar();
    const ray = point.sub(uv());
    const haze = sin(ray.x.mul(36).add(ray.y.mul(17)).add(params.time.mul(3)));
    const extent = params.length.clamp();
    // Stratify the ray samples so a small highlight doesn't repeat as a row of disks.
    const jitter = interleavedGradientNoise(screenCoordinate.xy).toVar();
    // Source visibility and intensity are uniform across the draw. Keep
    // texture derivatives uniform and skip the ray walk for unlit flashes.
    If(visible.greaterThan(0).and(params.intensity.notEqual(0)), () => {
      Loop(taps, ({ i }) => {
        const t = float(i).add(jitter).div(taps);
        const sample = uv().add(ray.mul(extent).mul(t));
        const value = luminance(bright(input.sample(sample).rgb, params.threshold));
        const edge = sample.sub(.5).abs();
        const inside = edge.x.max(edge.y).lessThan(.5);
        sum.addAssign(inside.select(value.mul(t.mul(-.65).add(1)), 0));
      });
    });
    const strength = sum.div(taps).mul(params.intensity).mul(visible).mul(haze.mul(params.shimmer).add(1));
    return gradient(colors, strength).mul(strength);
  })(), track);
}
