import { createFlow, violet, blood, arc, ink } from "./flow.js";

// Endpoints are borrowed. Surface contacts are optional for aerial beams.
export function drawBeam(
  h,
  id,
  t,
  ultra,
  reduced,
  light,
  shadow,
  { twist = 12, flatten = 1, hue = violet, waterY, intensity = 1 } = {},
) {
  const { a, b, radius: r, live } = h,
    dx = b.x - a.x,
    dz = b.z - a.z,
    len = Math.hypot(dx, dz);
  if (len < 1e-6 && Math.abs(a.y - b.y) < 1e-6) return;
  const nx = len ? dz / len : 1,
    nz = len ? -dx / len : 0;
  const speed = (id % 2 ? -1 : 1) * t,
    steps = ultra ? 120 : 60;
  for (let k = waterY == null ? 0 : -2; k < (live ? (ultra ? 16 : 5) : 1); k++) {
    const shore = k < 0,
      core = k === 0,
      bolt = k >= 5 && k % 3 === 2;
    const out = core && live ? shadow : light;
    out.line(
      shore
        ? h.aimOnWarning
          ? arc
          : 0xff4265
        : core
          ? live
            ? ink
            : hue
          : bolt
            ? arc
            : k % 3
              ? hue
              : hue === blood
                ? violet
                : blood,
    );
    for (let j = 0; j <= steps; j++) {
      const u = j / steps,
        p = u * twist - speed * 6 + k * 2.4,
        noise = Math.sin(u * 83 + speed * 11 + k) * 0.09 + Math.sin(u * 165 - k - t * 8) * 0.05;
      const extent = r * (bolt ? 0.89 + 0.1 * Math.sin(73 * j + t * 17) : 0.28 + 0.14 * (k % 5) + noise);
      const x = shore ? (k === -2 ? -r : r) : core ? 0 : extent * Math.cos(p);
      const y = shore
        ? waterY + 0.21
        : a.y + (b.y - a.y) * u + (core || !len ? 0 : extent * Math.sin(p) * flatten);
      const w = shore
        ? live
          ? 0.42
          : 0.17
        : core
          ? r * (live ? 1.46 : 0.11)
          : bolt
            ? 0.09
            : r * (k <= 2 ? 0.64 : 0.13 + noise * 0.6);
      const strength = shore
        ? 0.64
        : core
          ? live
            ? 0.94
            : 0.38
          : (0.48 + 0.35 * Math.cos(p + u * 27)) * (bolt ? 1.25 : k <= 2 ? 0.94 : 0.7);
      out.point(
        a.x + u * dx + x * nx,
        y,
        a.z + u * dz + x * nz + (len || core ? 0 : extent * Math.sin(p)),
        w,
        intensity * strength * (reduced && !shore ? 0.63 : 1),
        u * 44,
      );
    }
  }
  if (!ultra || !live || waterY == null) return;
  // Small shearing wakes travel along the two water contacts.
  for (let k = 0; k < 56; k++) {
    const u = (k * 0.618 + t * 0.34) % 1,
      sign = k % 2 ? 1 : -1;
    light.line(k % 3 ? 0x9975fe : 0xff6781);
    for (let j = 0; j <= 5; j++) {
      const v = j / 5,
        f = u + v * 0.025,
        x = sign * (r + v * v * 0.8);
      light.point(
        a.x + dx * f + nx * x,
        waterY + 0.22 + Math.sin(v * 2.9) * (0.28 + 0.2 * Math.sin(k + t * 6)),
        a.z + dz * f + nz * x,
        0.13 - v * 0.11,
        intensity * 0.48 * (1 - v),
        v * 3,
      );
    }
  }
}

export function createBeam({
  scene,
  camera,
  from,
  to,
  radius = 0.3,
  quality = "ultra",
  reducedMotion = false,
  ...params
}) {
  const shadow = createFlow(scene, 128, 12, true),
    light = createFlow(scene, 2600);
  const ray = { a: from, b: to, radius, live: true };
  const intensity = { value: params.intensity ?? 1 };
  let time = 0,
    closed = false;
  return {
    ray,
    intensity,
    update(dt) {
      if (closed) return;
      time += dt * (reducedMotion ? 0.22 : 1);
      light.begin(time, camera);
      shadow.begin(time, camera);
      params.intensity = intensity.value;
      drawBeam(ray, 0, time, quality === "ultra", reducedMotion, light, shadow, params);
      light.end();
      shadow.end();
    },
    dispose() {
      if (closed) return;
      closed = true;
      light.dispose();
      shadow.dispose();
    },
  };
}
