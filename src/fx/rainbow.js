import { Color } from "three/webgpu";
import { createFlow } from "./flow.js";

export function createRainbow({ scene, camera, colors, order = 25 }) {
  const tint = new Color(),
    palette = colors.map((c) => new Color(c));
  const stream = createFlow(scene, 4800, order);
  const arrivals = new Float32Array(14).fill(-10);
  function draw(time, gate, player, ally, forward, flights, reduced) {
    const clock = time * (reduced ? 0.2 : 1);
    stream.begin(clock, camera);
    for (let i = 0; i < (flights ? Math.min(14, flights.length) : 2); i++) {
      const progress = flights ? flights[i] : 1;
      if (progress <= 0) continue;
      const target = i % 2 ? ally : player,
        side = i % 2 ? -1 : 1,
        band = i % 7;
      if (flights && progress < 1) arrivals[i] = time;
      const age = time - arrivals[i],
        power = flights ? (progress === 1 ? Math.max(0.12, 1 - age * 2) : 1) : 0.34;
      for (let k = 0; k < (reduced ? 1 : 4); k++) {
        stream.line(k === 1 ? 0xfff6cc : colors[i % colors.length], i * 4 + k);
        for (let j = 0; j <= 44; j++) {
          const u = j / 44,
            v = u * progress,
            w = Math.sin(v * Math.PI),
            a = clock * 6 + v * 12 + i + k * 1.57;
          const spread =
            w * (side * (flights ? 1.4 + band * 0.64 : 1.6) + Math.sin(a) * 0.28) +
            (i % 2 ? 0 : v * v * 0.95);
          const x = gate.x + (target.x - gate.x) * v - forward.z * spread;
          const z = gate.z + (target.z - gate.z) * v + forward.x * spread;
          const y =
            gate.y + (target.y - gate.y) * v + w * (0.9 + band * 0.32 + 0.24 * Math.cos(a)) - 0.38 * v;
          const cycle = (u * 2 + i + clock * 3) % palette.length,
            bandIndex = Math.floor(cycle);
          const packet = Math.exp(-130 * (u - (((clock * 0.9 + i * 0.37) % 1.4) - 0.2)) ** 2);
          stream.point(
            x,
            y,
            z,
            (k ? 0.064 : 0.19) + u ** 9 * 0.15,
            power * (0.18 + u ** 5 * 0.67 + (reduced ? 0 : packet * 0.28)),
            u * 12,
            !flights
              ? tint
                  .copy(palette[bandIndex])
                  .lerp(palette[(bandIndex + 1) % palette.length], cycle - bandIndex)
              : undefined,
          );
        }
      }
      if (flights && progress === 1 && age < 0.55) {
        for (let k = 0; k < 10; k++) {
          const a = k * 2.4 + i,
            r = age * 4;
          stream.line(k % 2 ? colors[i % colors.length] : 0xffedbf);
          for (let j = 0; j < 4; j++) {
            const d = r * (0.4 + j * 0.19);
            stream.point(
              target.x + d * Math.cos(a),
              0.21 + Math.sin(j) * age,
              target.z + d * Math.sin(a),
              0.12,
              0.6 - age,
              j,
            );
          }
        }
      }
    }
    stream.end();
  }
  return { draw, object: stream.mesh, dispose: stream.dispose };
}
