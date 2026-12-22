import { Color } from "three/webgpu";
import { vector, budget } from "./base.js";
import { shotReveal, shotRadius } from "./projectile.js";

// Optional cosmetic integrator. For authoritative physics use the batches directly.
export function createVolley(options, batch, presets, fallback) {
  const { camera, capacity = 64, reducedMotion = false, quality = "ultra" } = options;
  const limit = Math.max(1, Math.floor(capacity * budget(quality).fraction));
  const active = new Set();
  const intensity = { value: 1 };
  let elapsed = 0,
    serial = 0,
    closed = false;
  function emit({ preset = fallback, position, velocity, radius = 0.25, life = 2, clearance, ...params }) {
    if (closed || active.size >= limit) return null;
    if (!Object.hasOwn(presets, preset)) throw RangeError("Unknown projectile preset");
    const spec = { ...presets[preset], ...params };
    const origin = vector(position);
    const shot = {
      ...spec,
      origin,
      position: origin.clone(),
      velocity: vector(velocity),
      tint: new Color(spec.color),
      radius,
      life,
      clearance,
      age: 0,
      record: { seed: ++serial * 2.4 },
      stop: () => active.delete(shot),
    };
    active.add(shot);
    return shot;
  }
  function update(dt) {
    if (closed || !Number.isFinite(dt) || dt < 0) return;
    elapsed += dt;
    batch.reset();
    batch.begin(elapsed, reducedMotion, dt);
    for (const shot of active) {
      shot.age += dt;
      if (shot.age >= shot.life) {
        active.delete(shot);
        continue;
      }
      shot.position.addScaledVector(shot.velocity, dt);
      const distance = shot.position.distanceTo(shot.origin);
      const reveal = shot.clearance
        ? shotReveal(shot.position, shot.origin, camera.position, shot.clearance.start, shot.clearance.end)
        : 1;
      if (!reveal) {
        shot.record.wake = null;
        continue;
      }
      shot.shotReveal = reveal;
      shot.gain = intensity.value * (shot.intensity ?? 1);
      const radius = shot.clearance ? shotRadius(shot.radius, distance, reveal) : shot.radius;
      batch.add(shot, shot.record, radius, elapsed, distance, reducedMotion);
    }
    batch.flush();
  }
  return {
    emit,
    update,
    intensity,
    dispose() {
      if (closed) return;
      closed = true;
      active.clear();
      batch.dispose();
    },
  };
}
