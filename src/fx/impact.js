import { createFlow, streak, arc, blood, ink, violet, tau } from "./flow.js";

export function drawMeteor(
  { a, b, ground: g, impacted, live, hue = violet, radius, age, glow = 1, width, waterY = g.y },
  i,
  t,
  ultra,
  reduced,
  light,
  shadow,
) {
  // Put the high contrast crest exactly on the sampled footprint.
  light.line(impacted ? (live ? arc : hue) : 0xff2857, i * 3.1);
  for (let j = 0; j <= 60; j++) {
    const angle = (j * tau) / 60,
      wave = Math.sin(angle * 7 + t * 11 + i) * 0.5 + 0.5;
    light.point(
      g.x + radius * Math.cos(angle),
      waterY + 0.21 + (impacted ? 0.3 : 0.04) * wave,
      g.z + radius * Math.sin(angle),
      impacted ? 0.23 + 0.34 * wave : 0.14,
      glow * (impacted ? (live ? 0.83 : 0.22) : 0.54 + wave * 0.33),
      j * (14 / 60),
    );
  }
  if (impacted) {
    const phase = Math.min(1, Math.max(0, age / 0.68));
    const flash = Math.exp(-age * 15);
    const drift = 1 - Math.exp(-phase * 4);
    for (let k = 0; k < (ultra ? 20 : 7); k++) {
      const angle = k * 2.4 + i + phase * 0.5,
        reach = 0.4 + 0.6 * Math.abs(Math.sin(k * 13 + i));
      light.line(k % 4 === 0 ? arc : k % 2 ? blood : hue, i * 27 + k);
      for (let j = 0; j <= 9; j++) {
        const u = j / 9,
          s = angle + 0.32 * Math.sin(u * 4 + phase * 4),
          r = radius * (0.13 + u * 0.87) * reach * (0.65 + 0.35 * drift);
        const lift = 4 * drift * (1 - drift);
        const y = radius * (Math.sin(u * 2.7) * reach * (0.35 + 0.65 * lift) * (1 - phase) + phase * u * 0.8);
        light.point(
          g.x + r * Math.cos(s),
          waterY + 0.2 + y,
          g.z + r * Math.sin(s),
          radius * (0.26 - 0.24 * u),
          glow *
            (0.105 + 0.315 * (1 - Math.min(1, phase / 0.56)) + (reduced ? 0 : 0.4 * flash)) *
            (1 - u * u),
          u * 6,
        );
      }
    }
  } else if (live) {
    // Follow the tapered collider, including the first frame with a=b.
    for (let k = -1; k < (ultra ? 12 : 4); k++) {
      const out = k < 0 ? shadow : light;
      out.line(k < 0 ? ink : k === 0 ? arc : k % 3 ? hue : 0xff4264, i * 27 + k);
      for (let j = 0; j <= 16; j++) {
        const u = j / 16,
          r = width * (0.04 + 0.96 * u),
          s = i + k * 2.4 + u * 8 - t * 8;
        const d = k <= 0 ? 0 : r * (0.62 + 0.23 * Math.sin(s * 2 + i)) * Math.sin(u * 2.7);
        out.point(
          a.x + (b.x - a.x) * u + d * Math.cos(s),
          a.y + (b.y - a.y) * u,
          a.z + (b.z - a.z) * u + d * Math.sin(s),
          r * (k < 0 ? 1.36 : k === 0 ? 0.36 : 0.15 + 0.25 * u),
          u * (k <= 0 ? 0.98 : 0.62),
          u * 7,
        );
      }
    }
  }
}

export function createImpact({ scene, camera, capacity = 12, quality = "ultra", reducedMotion = false }) {
  const light = createFlow(scene, capacity * 270),
    shadow = createFlow(scene, capacity * 18, 12, true);
  const events = [],
    intensity = { value: 1 };
  let time = 0,
    closed = false;
  return {
    intensity,
    emit({ position, from, radius = 2, life = 0.68, flight = 0.5, color = violet, approach = 0, onImpact }) {
      if (closed || events.length >= capacity) return;
      const lead = from && from.y > position.y && flight > 0 && !reducedMotion &&
        Number.isFinite(approach) ? Math.max(0, approach) : 0;
      events.push({
        onImpact,
        height: lead ? from.y + (from.y - position.y) * lead / flight : 0,
        ground: position.clone(),
        a: from?.clone(),
        b: from?.clone(),
        age: from ? -flight - lead : 0,
        radius,
        flight,
        width: radius * 0.24,
        hue: color,
        life,
        live: true,
      });
    },
    update(dt) {
      if (closed) return;
      time += dt * (reducedMotion ? 0.23 : 1);
      light.begin(time, camera);
      shadow.begin(time, camera);
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        e.age += dt;
        if (e.age >= e.life) {
          events.splice(i, 1);
          continue;
        }
        if (e.age < -e.flight) {
          drawApproach(light, e.a, e.ground, e.age + e.flight, e.flight, e.height, e.width, e.hue, i);
          continue;
        }
        e.impacted = e.age >= 0;
        if (e.impacted && e.onImpact) {
          const notify = e.onImpact;
          e.onImpact = null;
          notify(e.ground);
          if (closed) return;
        }
        if (!e.impacted) e.b.lerpVectors(e.a, e.ground, 1 + e.age / e.flight);
        e.glow = intensity.value * (1 - Math.max(0, e.age / e.life));
        drawMeteor(e, i, time, quality === "ultra", reducedMotion, light, shadow);
      }
      light.end();
      shadow.end();
    },
    dispose() {
      if (closed) return;
      closed = true;
      events.length = 0;
      light.dispose();
      shadow.dispose();
    },
  };
}

// Extend the locked descent backwards before first contact. No gameplay events.
export function drawApproach(flow, from, ground, seconds, fallTime, height, width, hue, seed) {
  const span=from.y-ground.y;
  if (span<=0 || seconds>=0 || fallTime<=0) return;
  const u=-seconds/fallTime, max=(height-from.y)/span;
  if (u>=max) return;
  const along=v=>({x:from.x+(from.x-ground.x)*v,y:from.y+span*v,z:from.z+(from.z-ground.z)*v});
  const head=along(u), tail=along(u+.64);
  const power=Math.min(1,(max-u)*3);
  streak(flow,head,tail,hue,width*1.15,power*.68,seed,.35);
  streak(flow,head,tail,arc,width*.26,power,seed);
}
