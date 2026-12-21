import { mx_fractal_noise_float, uniform, vec3 } from "three/tsl";
import { vector } from "./base.js";

// Local-space field uniforms can be moved without rebuilding the graph.
export function field(options, params, level) {
  const { frequency = 1, octaves = 3, speed = .45, scroll = [.28, .11, -.17], ridge = false } = options;
  const layers = Math.min(level.index + 2, Math.max(1, Math.floor(octaves)));
  const drift = uniform(vector(scroll)).mul(params.time.mul(speed));
  params.forces = (options.forces ?? []).map(({ position, radius = 1, strength = 1, feather = .7 }) => ({
    position: uniform(vector(position)), radius: uniform(radius), strength: uniform(strength),
    feather: uniform(feather)
  }));
  function noise(point) {
    const n = mx_fractal_noise_float(point.mul(frequency).add(drift), layers);
    return ridge ? n.abs().mul(-2).add(1) : n;
  }
  function force(point) {
    let offset = vec3(0);
    for (const f of params.forces) {
      const delta = point.sub(f.position);
      const dist = delta.length().max(.00001);
      const fade = dist.div(f.radius.max(.00001)).smoothstep(f.feather.clamp(.001, 1).oneMinus(), 1).oneMinus();
      offset = offset.add(delta.div(dist).mul(f.strength).mul(fade));
    }
    return offset;
  }
  return { noise, force };
}
