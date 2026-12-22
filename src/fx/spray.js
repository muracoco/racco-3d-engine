import { Vector3 } from "three/webgpu";
import { createParticular } from "./particular.js";
import { particlePresets } from "./recipes.js";
import { budget } from "./quality.js";

// The emitter is in the same coordinate space as the supplied scene.
// Use a camera child group for reticle-local convergence.
export function createSpray({preset = "foam", reducedMotion = false, ...options}) {
  if (!Object.hasOwn(particlePresets, preset)) throw RangeError("Unknown spray preset");
  const params = {...particlePresets[preset], ...options};
  const fraction = budget(params.quality).fraction * (reducedMotion ? .2 : 1);
  if (reducedMotion) {
    params.rate *= .2;
    params.turbulence = {strength: 0};
    params.intensity = (params.intensity ?? 1) * .5;
  }
  const fx = createParticular(params);
  const pos = new Vector3(), velocity = new Vector3();
  let index = 0;
  fx.burst = (count = 48, center = fx.emitter) => {
    if (fx.disposed || !Number.isFinite(count) || count <= 0) return;
    const n = Math.min(params.capacity, Math.ceil(count * fraction));
    if (preset !== "focus") return fx.emit(n, center);
    // Golden-angle spacing avoids spokes even for small bursts.
    for (let i = 0; i < n; i++) {
      const angle = index++ * 2.39996;
      const r = (params.radius ?? 1) * (.94 + .19 * Math.sin(angle * 3.7));
      pos.set(r * Math.cos(angle), r * Math.sin(angle), 0);
      velocity.copy(pos).multiplyScalar(-1 / params.life);
      if (!fx.launch(pos.add(center), velocity)) break;
    }
  };
  return fx;
}
