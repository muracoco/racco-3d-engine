import { Color, PointLight } from "three/webgpu";
import { makeSurface } from "./surface.js";
import { vortex, shell } from "./aura.js";
import { createParticular } from "./particular.js";
const TAU = Math.PI * 2;
export const tidePresets = {
  arrival: [1.35, 2.8, 32],
  range: [0.62, 1, 0],
  lane: [0.58, 0.2, 0],
  charge: [0.45, 2.2, 0],
  block: [0.4, 2.25, 7],
  unlock: [0.9, 2.4, 42],
  hurt: [0.26, 0.72, 6],
  rush: [0.48, 1.05, 10],
  clone: [0.7, 1.1, 12],
  phase: [1, 2.8, 32],
  awaken: [1.7, 3.4, 64],
  defeat: [1.5, 3.7, 96],
  retreat: [1, 2.3, 22],
};

// Broken crests travel along the warning boundary or diverge from a rush.
// Deck coordinates stay in world space after the actor has passed.
function crest(surface, e, t, gain) {
  const lane = e.kind === "lane",
    rush = e.kind === "rush",
    warning = e.kind === "range";
  const retreat = e.kind === "retreat";
  const r = e.radius * (warning ? 1 + t : retreat ? 1 - t : 0.16 + Math.sqrt(t) * 1.17);
  const dx = e.end.x - e.at.x,
    dz = e.end.z - e.at.z,
    length = Math.hypot(dx, dz) || 1;
  const nx = -dz / length,
    nz = dx / length;
  const n = lane || rush ? 2 : 5;
  for (let k = 0; k < n; k++) {
    const sign = k ? 1 : -1;
    surface.strand(e, k + e.seed, (j, u, put) => {
      const phase = u * 11 + k * 3 + e.seed - t * 12;
      const wave = Math.sin(phase) + 0.45 * Math.sin(phase * 2.7);
      const envelope = Math.sin(Math.PI * u);
      const h = (lane || warning ? 0.12 : 0.26) * (0.82 + 0.32 * wave) * envelope;
      if (lane || rush) {
        const offset = sign * (rush ? r * (0.3 + 1.6 * u) : e.radius * 0.61 + 0.035 * wave);
        const f = lane ? (u - 0.5) * (1 + t) + 0.5 : u;
        const pulse = lane ? 0.36 + 0.64 * Math.exp(-65 * (u - t) ** 2) : 1;
        put(
          j,
          e.at.x + dx * f + nx * offset,
          0.105 + h,
          e.at.z + dz * f + nz * offset,
          nx * 0.09,
          h + 0.05,
          nz * 0.09,
          gain * envelope * pulse,
        );
      } else {
        const a = ((k + u * 1.15) * TAU) / n + e.seed + t * 0.76;
        const x = Math.cos(a),
          z = Math.sin(a),
          reach = r + wave * (warning ? 0.026 : 0.095);
        put(
          j,
          e.at.x + x * reach,
          0.1 + h,
          e.at.z + z * reach,
          x * 0.16,
          h + 0.06,
          z * 0.16,
          gain * envelope,
        );
      }
    });
  }
}

function burst(surface, e, t, gain) {
  for (let k = 0; k < 18; k++) {
    const seed = e.seed + k * 2.4;
    surface.strand(e, seed, (j, u, put) => {
      const f = t * (0.36 + 0.64 * u),
        a = seed + f * 0.65;
      const r = e.radius * (1 - Math.exp(-3 * f)) * (0.71 + 0.29 * Math.cos(seed * 3));
      const y = 1.6 + f * (2 + 7 * Math.sin(seed * 4)) - 7 * f * f;
      const w = Math.sin(Math.PI * u) * 0.12;
      put(
        j,
        e.at.x + r * Math.cos(a),
        y,
        e.at.z + r * Math.sin(a),
        0,
        w,
        w * 0.6,
        gain * Math.sin(Math.PI * u) * Math.min(1, Math.max(0, y * 4)),
      );
    });
  }
}

export function createTides({ scene: root, order = 30, quality = "ultra", onWake, reducedMotion = false }) {
  const surface = makeSurface(root, order);
  const spray = createParticular({
    scene: root,
    quality,
    rate: 0,
    capacity: 480,
    blend: "additive",
    speed: 4.7,
    speedRandom: 0.86,
    spread: 1.36,
    gravity: [0, -12, 0],
    life: 0.73,
    drag: 1.8,
    colors: [0xffffff, 0x87efff, 0x2489c3],
    size: [0.015, 0.048, 0.018, 0],
    opacity: [1, 0.95, 0.48, 0],
    intensity: 2.1,
    stretch: 1.9,
    turbulence: { strength: 0.22, frequency: 3, speed: 3 },
  });
  spray.object.renderOrder = order + 1;
  const light = new PointLight(0xffffff, 0, 8, 2);
  root.add(light);

  const intensity = { value: 1 },
    events = [];
  let serial = 0,
    clock = 0,
    lastHit = 0,
    closed = false;
  function emit(kind, position, color, { end, radius, life, contact, water, follow } = {}) {
    if (closed || !position) return;
    const [duration, size, drops] = tidePresets[kind];
    if (kind === "hurt" || kind === "block") {
      if (clock < lastHit) return;
      lastHit = clock + 0.075;
    }
    const at = position.clone();
    if (kind === "hurt" && contact) at.copy(contact);
    else at.y = kind === "block" || kind === "unlock" || kind === "hurt" ? 2 : 0.14;
    const dx = contact ? contact.x - position.x : 0,
      dz = contact ? contact.z - position.z : 1;
    const length = Math.hypot(dx, dz);
    const e = {
      kind,
      at,
      color: new Color(color),
      end: end?.clone() ?? at,
      age: 0,
      life: life ?? duration,
      radius: radius ?? size,
      seed: ++serial * 2.4,
      nx: length ? dx / length : 0,
      nz: length ? dz / length : 1,
      follow,
    };
    if (events.length >= 24) events.shift();
    events.push(e);
    if (drops && !reducedMotion)
      spray.emit(drops, contact && contact.distanceToSquared(at) < 16 ? contact : at);
    if (drops) onWake?.(water, e, position);
  }
  function update(dt, extend) {
    if (closed) return;
    clock += dt;
    spray.update(dt);
    surface.begin(dt);
    light.intensity = 0;
    let totalPower = 0;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i],
        t = (e.age += dt) / e.life;
      if (t >= 1) {
        events.splice(i, 1);
        continue;
      }
      if (e.follow) e.at.copy(e.follow.position);
      const gain = intensity.value * (reducedMotion ? 0.35 : 1) * Math.min(1, t * 10) * (1 - t * t);
      if (e.kind === "lane" || e.kind === "range" || e.kind === "rush") crest(surface, e, t, gain);
      else if (e.kind === "block" || e.kind === "hurt") shell(surface, e, t, gain);
      else {
        crest(surface, e, t, gain);
        if (e.kind === "defeat") burst(surface, e, t, gain);
        else if (e.kind === "unlock") shell(surface, e, t, gain);
        else if (e.kind !== "phase") vortex(surface, e, t, gain);
      }
      const power = gain * (e.kind === "lane" || e.kind === "range" ? 1 : e.kind === "defeat" ? 15 : 6);
      // Blend coincident impulses instead of snapping to the strongest event.
      if (power > 0) {
        totalPower += power * power;
        const weight = (power * power) / totalPower;
        light.color.lerp(e.color, weight);
        light.position.lerp(e.at, weight);
        light.intensity = Math.max(light.intensity, power);
      }
    }
    if (totalPower > 0) light.position.y = Math.max(1.2, light.position.y);
    if (typeof extend === "function") extend(dt);
    surface.flush();
  }
  function reset() {
    events.length = 0;
    light.intensity = clock = lastHit = 0;
    surface.begin(0);
    surface.flush();
    spray.update(1);
  }
  return {
    intensity,
    surface,
    spray,
    light,
    emit,
    update,
    reset,
    dispose() {
      if (closed) return;
      closed = true;
      events.length = 0;
      surface.dispose();
      spray.dispose();
      light.removeFromParent();
      light.dispose();
    },
  };
}
