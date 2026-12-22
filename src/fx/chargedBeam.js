import { beamAccents, drawBeam } from "./beam.js";
import { createFlow } from "./flow.js";
import { createParticular } from "./particular.js";
import { beamPresets, particlePresets } from "./recipes.js";
import { budget } from "./quality.js";

// One reusable channel. Endpoints are borrowed from the simulation.
// Negative ages are telegraphs. The renderer never schedules damage.
export function createChargedBeam(options) {
  const { preset = "helix", scene, camera, from, to, quality = "ultra",
    reducedMotion = false, onRelease, waterY } = options;
  if (!Object.hasOwn(beamPresets, preset)) throw RangeError("Unknown beam preset");
  const { charge, life, radius, kick, ...style } = { ...beamPresets[preset], ...options };
  if (![charge,life,radius].every(v => v > 0 && Number.isFinite(v)) || !from || !to)
    throw RangeError("Expected two endpoints and positive charge, life and radius");
  const tier = budget(quality).index;
  const ray = { a: from, b: to, radius, life, live: false };
  const light = createFlow(scene, 3600), dark = createFlow(scene, 128, 12, true);
  const accents = !reducedMotion && tier >= 2 ? createFlow(scene, 512, 15) : null;
  const sparks = accents && createParticular({ ...particlePresets.discharge, scene, quality });
  if (sparks) sparks.object.renderOrder = 16;
  const intensity = { value: style.intensity ?? 1 };
  let age = 0, active = false, disposed = false;
  function play() {
    if (disposed || active) return false;
    age = -charge;
    active = true;
    return true;
  }
  function update(dt) {
    if (!active || disposed || !Number.isFinite(dt) || dt < 0) return;
    const prev = age;
    age += dt;
    const time = (age + charge) * (reducedMotion ? .22 : 1);
    light.begin(time, camera);
    dark.begin(time, camera);
    ray.live = age >= 0 && age < life;
    style.intensity = intensity.value;
    if (age < life) drawBeam(ray, 0, time, tier === 3, reducedMotion, light, dark, style);
    light.end();
    dark.end();
    if (accents) {
      accents.begin(time, camera);
      if (age < life + .42)
        beamAccents(accents, sparks, ray, 0, age, prev, charge, style.hue, waterY);
      accents.end();
      sparks.update(dt);
    }
    if (age >= life + (accents ? .6 : 0)) active = false;
    if (prev < 0 && ray.live && !reducedMotion) onRelease?.(kick);
  }
  return {
    play, update, intensity, get active() { return active; },
    dispose() {
      if (disposed) return;
      disposed = true;
      active = false;
      light.dispose();
      dark.dispose();
      accents?.dispose();
      sparks?.dispose();
    },
  };
}
