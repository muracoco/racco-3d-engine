import * as T from "three/webgpu";

function sculpture({ scene, owner }, geometry, material) {
  const mesh = new T.Mesh(owner.own(geometry), owner.own(material));
  scene.add(mesh);
  owner.defer(() => mesh.removeFromParent());
  return mesh;
}

export async function echoes(options) {
  const { createEchospace } = await import("../src/fx/echospace.js");
  const source = sculpture(options, new T.TorusGeometry(.52, .065, 12, 64, Math.PI*1.84),
    new T.MeshStandardMaterial({ color: 0xffb659, emissive: 0xff7014, roughness: .22 }));
  const fx = createEchospace({ ...options, source, delay: .064, count: 36, scale: .971,
    colors: [0xff9028, 0xe7444d, 0x8b2dbf, 0x125dff], opacity: [.9,.6,.33,0],
    rotation: [.008,0,.02], jitter: .008 });
  function update(dt) {
    const t = fx.time.value*1.38;
    source.position.set(1.93*Math.sin(t), .94*Math.sin(2*t), .95*Math.cos(t));
    source.rotation.set(t*1.3, t*.87, -t*.82);
    fx.update(dt);
  }
  for (let i = 0; i < 100; i++) update(1/60);
  return { ...fx, update };
}

export async function sky(options) {
  const { createHorizon } = await import("../src/fx/horizon.js");
  const fx = createHorizon({ ...options, zenith: 0x0364c7, horizon: 0xffc192,
    softness: .22, ground: 0x25203c, sunSize: .043, halo: 1.13,
    dusk: { zenith: 0x130a51, horizon: 0xee5564, ground: 0x120a25 } });
  options.camera.position.set(0, .2, 6);
  options.camera.lookAt(0, 0, 0);
  const palette = [0x493550, 0x291e3b, 0x15162b, 0x081020];
  for (let layer = 0; layer < 4; layer++) {
    const ridge = new T.CylinderGeometry(1, 1, 1, 180, 1, true);
    const p = ridge.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getX(i), p.getZ(i));
      const y = Math.cos(9*a+layer)*.036 + Math.sin(23*a+layer)*.019 + Math.sin(41*a+layer)*.017;
      p.setY(i, p.getY(i) < 0 ? -1 : -.04-layer*.06 + y + .05*Math.sin(a*4+layer));
    }
    const hill = sculpture(options, ridge, new T.MeshBasicMaterial({ color: palette[layer], side: T.BackSide }));
    hill.scale.setScalar(32-5*layer);
  }
  return {
    ...fx,
    update(dt) {
      fx.update(dt);
      const phase = fx.time.value*.26;
      fx.blend.value = .5+.5*Math.sin(phase);
      fx.sunDirection.value.set(.24*Math.cos(phase), .22-.22*fx.blend.value, -1);
    }
  };
}

export async function audio(options) {
  const { createSoundKeys } = await import("../src/fx/soundKeys.js");
  const colors = [0xff8959, 0xf7e2a0, 0x4de0df];
  const groups = colors.map((color,i) => {
    const ring = sculpture(options, new T.TorusKnotGeometry(.48, .035, 124, 8, 2+i, 3+i),
      new T.MeshStandardMaterial({ color, emissive: color, roughness: .21 }));
    ring.position.set((i-1)*1.76, 0, 0);
    return ring;
  });
  let ctx, keys, paused = false;
  const button = document.querySelector("#audio");
  const { owner } = options;
  button.hidden = false;
  button.textContent = "Play tones";
  owner.defer(() => {
    button.hidden = true;
    button.onclick = null;
    ctx?.close();
  });
  // Three locally synthesised bands. Keep the listening level independent
  // of the analyser and never open an audio device until a user gesture.
  button.onclick = async () => {
    if (!ctx) {
      ctx = new AudioContext();
      const input = ctx.createGain(), volume = ctx.createGain();
      volume.gain.value = .035;
      input.connect(volume).connect(ctx.destination);
      for (const [i, hz] of [110, 440, 2640].entries()) {
        const tone = ctx.createOscillator(), level = ctx.createGain();
        const lfo = ctx.createOscillator(), depth = ctx.createGain();
        tone.frequency.value = hz;
        lfo.frequency.value = [.56, .85, 1.12][i];
        level.gain.value = depth.gain.value = .12;
        lfo.connect(depth).connect(level.gain);
        tone.connect(level).connect(input);
        lfo.start(); tone.start();
        owner.defer(() => { tone.stop(); lfo.stop(); });
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.maxDecibels = -10;
      analyser.minDecibels = -52;
      analyser.smoothingTimeConstant = .34;
      input.connect(analyser);
      keys = owner.own(createSoundKeys({ analyser }));
    }
    volumeSwitch();
    await (paused ? ctx.suspend() : ctx.resume());
  };
  function volumeSwitch() {
    paused = button.textContent === "Mute tones";
    button.textContent = paused ? "Play tones" : "Mute tones";
  }
  const intensity = { value: 1 };
  return {
    intensity,
    update(dt) {
      const bands = keys && !paused ? keys.update(dt) : null;
      groups.forEach((ring, i) => {
        const level = bands?.[i] ?? 0;
        ring.rotation.y += dt*(.4+level);
        ring.rotation.z += dt*(i+1)*.18;
        ring.scale.setScalar(.81+level*.54);
        ring.material.emissiveIntensity = (.28+level*2)*intensity.value;
      });
    }
  };
}
