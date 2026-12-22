import { Vector3 } from "three/webgpu";

function animate(fx, tick) {
  let time = 0;
  return {
    ...fx,
    update(dt) {
      time += dt;
      tick(time);
      fx.update(dt);
    },
  };
}

export async function volley(options, type) {
  const fluid = type === "fluid";
  const fx = fluid
    ? (await import("../src/fx/fluid.js")).createFluid(options)
    : (await import("../src/fx/plasma.js")).createPlasma(options);
  const names = fluid
    ? ["bubble", "tide", "sea", "rainbow"]
    : ["pressure", "fire", "storm", "blade", "gold", "void"];
  let next = 0,
    index = 0;
  return animate(fx, (time) => {
    if (time < next) return;
    next = time + 0.72;
    const y = ((index % 3) - 1) * 1.15;
    fx.emit({
      preset: names[index++ % names.length],
      position: [-3, y, 0],
      velocity: [3, 0.06, 0],
      life: 2,
      radius: 0.42,
    });
  });
}

export async function trail(options) {
  const source = new Vector3();
  const fx = (await import("../src/fx/trail.js")).createTrail({ ...options, source });
  return animate(fx, (t) => source.set(2 * Math.sin(t * 4), 1.3 * Math.cos(t * 8), Math.cos(t * 4)));
}

export async function impacts(options) {
  const fx = (await import("../src/fx/impact.js")).createImpact(options);
  let next = 0;
  return animate(fx, (t) => {
    if (t < next) return;
    next = t + 1.2;
    fx.emit({ position: new Vector3(0, -1, 0), from: new Vector3(1.4, 2.5, 0) });
  });
}

export async function tides(options) {
  const fx = (await import("../src/fx/environment.js")).createTides(options);
  let next = 0,
    index = 0;
  return animate(fx, (t) => {
    if (t < next) return;
    next = t + 1.45;
    fx.emit(["arrival", "unlock", "defeat"][index++ % 3], new Vector3(), 0x35baff, { radius: 1.75 });
  });
}

export async function rainbow(options) {
  const colors = [0xff325a, 0xff9022, 0xffe94c, 0x3cffba, 0x37dfff, 0x836aff, 0xe148ff];
  const fx = (await import("../src/fx/rainbow.js")).createRainbow({ ...options, colors });
  const gate = new Vector3(0, -1, -3),
    left = new Vector3(-1, -0.8, 2),
    right = new Vector3(1, -0.8, 2);
  const flights = new Float32Array(14),
    intensity = { value: 1 };
  let t = 0;
  return {
    intensity,
    dispose: fx.dispose,
    update(dt) {
      t += dt;
      for (let i = 0; i < 14; i++) flights[i] = Math.min(1, (t * 0.62 + i / 14) % 1.32);
      fx.draw(t, gate, left, right, { x: 0, z: 1 }, flights, false);
      fx.object.material.opacity = intensity.value;
    },
  };
}
