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
    ? ["bubble", "tide", "sea", "rainbow", "goldBubble"]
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
    next = t + 1.8;
    fx.emit({ position: new Vector3(0, -1, 0), from: new Vector3(.65, .65, 0), approach: .5 });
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
  const {createRainbow, advanceSupport} = await import("../src/fx/rainbow.js");
  const fx = createRainbow({ ...options, colors });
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
      advanceSupport(flights, t % 3.3);
      fx.draw(t, gate, left, right, { x: 0, z: 1 }, flights, false);
      fx.object.material.opacity = intensity.value;
    },
  };
}

export async function charged(options) {
  const {createChargedBeam} = await import("../src/fx/chargedBeam.js");
  const fx = createChargedBeam({...options, preset: "helix", from: new Vector3(-2.45,0,0),
    to: new Vector3(2.45,0,0), waterY: -1.15});
  return animate(fx, () => { if (!fx.active) fx.play(); });
}

export async function sky(options) {
  const {createSkyTrails, skyPatterns} = await import("../src/fx/sky.js");
  const fx = createSkyTrails({...options, origin: new Vector3(0,0,-6),
    aim: new Vector3(0,-1.4,4), height: 1.9});
  let i = 0;
  return animate(fx, () => { if (!fx.active) fx.play(skyPatterns[i++ % skyPatterns.length]); });
}

export async function spray(options) {
  const {createSpray} = await import("../src/fx/spray.js");
  const choices = ["focus","foam","powder","diamondDust"];
  const intensity = {value: 1};
  let fx, base, next = 0, index = 0, time = 0, burst = 0;
  return {
    intensity, dispose() {fx?.dispose();},
    update(dt) {
      time += dt;
      if (time >= next) {
        fx?.dispose();
        const preset = choices[index++ % choices.length];
        fx = createSpray({...options, preset});
        base = fx.intensity.value;
        next = time + 2.5;
        burst = time;
      }
      if (time >= burst && !fx.rate) {
        fx.burst(72);
        burst = time + .55;
      }
      fx.intensity.value = intensity.value * base;
      fx.update(dt);
    },
  };
}

export async function charms({scene, owner, camera, quality}) {
  const {createCharms} = await import("../src/fx/charms.js");
  const {Mesh, IcosahedronGeometry, MeshStandardMaterial, DataTexture, SRGBColorSpace} =
    await import("three/webgpu");
  const actor = new Mesh(owner.own(new IcosahedronGeometry(.92, 1)),
    owner.own(new MeshStandardMaterial({color: 0x128aad, flatShading: true})));
  scene.add(actor);
  owner.defer(() => actor.removeFromParent());
  const pixels = new Uint8Array(64*64*4);
  for (let i=0;i<4096;i++) {
    const d = Math.abs(i%64-31.5)*1.4 + Math.abs((i>>6)-31.5);
    pixels.set([255,d>21?245:166,d>21?193:48,d<31?255:0],i*4);
  }
  const map = owner.own(new DataTexture(pixels,64,64));
  map.colorSpace = SRGBColorSpace;
  map.needsUpdate = true;
  const fx = createCharms({parent:actor,camera,map,quality,scale:.77});
  return animate(fx, t => actor.rotation.set(.5*t,t,.2*t));
}

export async function aquatic(options) {
  const {createAquatic} = await import("../src/fx/aquatic.js");
  const fx = createAquatic(options);
  const position = new Vector3(), velocity = new Vector3();
  let next = 0, index = 0;
  return animate(fx, t => {
    if (t < next) return;
    next = t + .12;
    position.set(1.4*Math.sin(t*2), .5*Math.sin(t*3), 0);
    velocity.set(2*Math.cos(t*2), Math.cos(t*3), 0);
    fx.emit("finWake",{position,velocity});
    if (index % 3 === 0) fx.emit("bioluminescence",{position});
    if (index++ % 9 === 0) {
      for (const name of ["surfaceSplash","microBubble","waterGlint"]) fx.emit(name,{position,count:32});
      fx.emit("sandPuff",{position:position.setY(-1.1)});
      fx.emit("marineSnow",{position:position.set(0,0,0)});
    }
  });
}
