import { Color } from "three/webgpu";
import { makeSurface } from "./surface.js";

// Water columns lift and twist into a vortex, then unravel at different
// heights. Charge runs inward; withdrawal drains down to the floor.
export function vortex(surface, e, t, gain) {
  const charging = e.kind === "charge",
    drain = e.kind === "retreat";
  const awakening = e.kind === "awaken",
    small = e.kind === "clone";
  const n = awakening ? 12 : charging || small ? 5 : 8;
  for (let k = 0; k < n; k++) {
    const seed = e.seed + k * 2.4;
    surface.strand(e, seed, (j, u, put) => {
      const f = drain ? 1 - t : t;
      const height = (small ? 2.6 : awakening ? 6.5 : 4.9) * (0.87 + 0.13 * Math.sin(seed));
      const a =
        seed + u * (charging ? 2.8 : 4.6) + f * (charging ? 3 : 5) + 0.13 * Math.sin(u * 8 - f * 12 + seed);
      const x = Math.cos(a),
        z = Math.sin(a);
      const r =
        e.radius *
        (charging ? (1 - u) * 0.95 + 0.04 : (0.75 + 0.22 * Math.sin(seed + u * 4)) * (1 - 0.68 * f * u));
      const y = charging ? 0.22 + u * 2.05 : height * u * Math.min(1, f * 2.3);
      const feather = Math.sin(u * Math.PI);
      const focus = charging ? Math.exp(-14 * (u - t) ** 2) : 1;
      const width =
        feather * (1 + 0.18 * Math.sin(seed + u * 11 - f * 9)) * (charging ? 0.16 : awakening ? 0.38 : 0.26);
      put(
        j,
        e.at.x + x * r,
        (e.baseY ?? 0) + 0.09 + y,
        e.at.z + z * r,
        x * width,
        width * (0.55 + u),
        z * width,
        gain * feather * focus * (1 - 0.35 * Math.max(0, z) ** 2),
      );
    });
  }
}

// Great-circle arcs spread from the actual contact normal. When protection
// breaks the shell separates into independently tumbling fragments.
export function shell(surface, e, t, gain) {
  const broken = e.kind === "unlock",
    hit = e.kind === "hurt";
  const n = broken ? 14 : 6;
  for (let k = 0; k < n; k++) {
    const seed = e.seed + k * 2.4;
    surface.strand(e, seed, (j, u, put) => {
      const a = seed + (u - 0.5) * (broken ? 1.25 : 1.7);
      const b = broken
        ? 0.4 + k * 0.16 + t * Math.cos(seed)
        : (0.08 + Math.sqrt(t) * 1.35) * (0.8 + 0.23 * Math.cos(seed));
      const r = e.radius * (broken ? 1 + t * (0.5 + 0.45 * Math.sin(seed)) : 1);
      const side = Math.cos(a) * Math.sin(b),
        up = Math.sin(a) * Math.sin(b),
        front = Math.cos(b);
      const x = side * e.nz + front * e.nx,
        z = front * e.nz - side * e.nx;
      const w = Math.sin(Math.PI * u) * (hit ? 0.085 : 0.15);
      put(
        j,
        e.at.x + r * x,
        e.at.y + r * up - (broken ? t * t * 1.4 : 0),
        e.at.z + r * z,
        x * w,
        up * w + 0.04,
        z * w,
        gain * Math.sin(u * Math.PI),
      );
    });
  }
}

export function createAura({
  scene,
  source,
  color = 0x71dcff,
  radius = 1.25,
  kind = "charge",
  period = 1.4,
  order = 30,
  reducedMotion = false,
}) {
  const surface = makeSurface(scene, order, "aura");
  const event = { kind, at: source, color: new Color(color), radius, seed: 2.4, nx: 0, nz: 1 };
  const intensity = { value: 1 };
  let time = 0,
    closed = false;
  return {
    intensity,
    update(dt) {
      if (closed) return;
      time += dt * (reducedMotion ? 0.18 : 1);
      surface.begin(dt);
      const t = (time / period) % 1;
      event.baseY = source.y;
      const shape = ["unlock", "block", "hurt"].includes(kind) ? shell : vortex;
      shape(surface, event, t, Math.sin(t * Math.PI) * intensity.value);
      surface.flush();
    },
    dispose() {
      if (!closed) surface.dispose();
      closed = true;
    },
  };
}
