import * as T from "three/webgpu";
import { pass } from "three/tsl";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createPanel } from "./examples/fx-panel.js";

// These presets are example artwork. Each selection imports only its own plugin.
function knot(p, q) {
  return Array.from({ length: 80 }, (_, i) => {
    const a = i*Math.PI/40, r = 1.45+.56*Math.cos(q*a);
    return [r*Math.sin(p*a), .92*Math.sin(q*a), r*Math.cos(p*a)];
  });
}

async function optics(name, options) {
  const { fixture } = await import("./examples/fx-lights.js");
  const rig = fixture(options, name);
  let fx, local;
  if (name === "starglow") {
    const { createStarglow } = await import("./src/fx/starglow.js");
    fx = createStarglow({ ...options, length: .36, intensity: 1.5, rotation: .16,
      directions: [1, .4, .7, .4, 1, .4, .7, .4] });
    local = options.owner.own(createStarglow({ ...options, scene: rig.stage, mode: "local", length: .54,
      directions: [1, .72, .7, 1, .72, .7], color: 0xffc377 }));
  } else if (name === "shine") {
    const { createShine } = await import("./src/fx/shine.js");
    fx = createShine({ ...options, source: rig.sun, intensity: 4, length: .88 });
  } else {
    const { createLux } = await import("./src/fx/lux.js");
    fx = createLux({ ...options, light: rig.light, intensity: .28, noise: .52, falloff: 1.25 });
  }
  return {
    ...fx,
    update(dt) {
      rig.move(fx.time.value + dt);
      local?.update(dt);
      fx.update(dt);
    }
  };
}

const studies = {
  plasma: async options => (await import("./examples/fx-combat.js")).volley(options,"plasma"),
  fluid: async options => (await import("./examples/fx-combat.js")).volley(options,"fluid"),
  trail: async options => (await import("./examples/fx-combat.js")).trail(options),
  chargedBeam: async options => (await import("./examples/fx-combat.js")).charged(options),
  sky: async options => (await import("./examples/fx-combat.js")).sky(options),
  spray: async options => (await import("./examples/fx-combat.js")).spray(options),
  aquatic: async options => (await import("./examples/fx-combat.js")).aquatic(options),
  charms: async options => (await import("./examples/fx-combat.js")).charms(options),
  beam: async options => (await import("./src/fx/beam.js")).createBeam({...options,
    from:new T.Vector3(-3, -.55, 0),to:new T.Vector3(3,.55,0),waterY:-1.4}),
  impact: async options => (await import("./examples/fx-combat.js")).impacts(options),
  aura: async options => (await import("./src/fx/aura.js")).createAura({...options,
    source:new T.Vector3(0,-1,0),kind:"charge",radius:2}),
  environment: async options => (await import("./examples/fx-combat.js")).tides(options),
  rainbow: async options => (await import("./examples/fx-combat.js")).rainbow(options),
  soundKeys: async options => (await import("./examples/fx-space.js")).audio(options),
  echospace: async options => (await import("./examples/fx-space.js")).echoes(options),
  horizon: async options => (await import("./examples/fx-space.js")).sky(options),
  starglow: options => optics("starglow", options),
  shine: options => optics("shine", options),
  lux: options => optics("lux", options),
  tao: async options => {
    const { createTao } = await import("./src/fx/tao.js");
    return createTao({ ...options, points: knot(2,3), loop: true, segments: 240, section: "polygon",
      sides: 6, thickness: .115, displacement: .1, uvSpeed: .32, speed: .055, intensity: 1.3,
      taper: [.02, 1, .65, 1.1, .02], colors: [0x4735a7, 0x2584ef, 0xff508c, 0xffbf52],
      repeat: { count: 4, rotation: [.11,.08,0], scale: .94, timeOffset: .56, decay: .72 } });
  },
  stroke3d: async options => {
    const { createStroke3D } = await import("./src/fx/stroke3d.js");
    return createStroke3D({ ...options, points: knot(1, 3), loop: true, speed: .18,
      end: .75, thickness: .052, feather: .84, intensity: 2.6, segments: 200,
      colors: [0x281453, 0x5a27ca, 0x16ccef, 0xb7ffff],
      repeat: { count: 16, rotation: [0,.045,.04], timeOffset: -.09, scale: .982, decay: .86 } });
  },
  geo: async options => {
    const { createGeo } = await import("./src/fx/geo.js");
    const shard = new T.ConeGeometry(.092, .36, 5).rotateX(-Math.PI/2);
    try {
      return createGeo({ ...options, mode: "sphere", source: shard, count: 850,
        lookAt: [0,0,0], displacement: .1, scaleNoise: .85, jitter: { scale: .23 },
        forces: [{ position: [1,0,1.2], radius: 1.3, strength: .65 }] });
    } finally { shard.dispose(); }
  },
  particular: async options => {
    const { createParticular } = await import("./src/fx/particular.js");
    const fx = createParticular({ ...options, shape: "ring", direction: [0, 1, 0], radius: .42,
      position: [0, -1.4, 0], spread: .46, speed: 5.3, rate: 450, capacity: 4800,
      gravity: [0, -6.4, 0], drag: .24, floor: -1.46, bounce: .58, life: 2.15,
      intensity: 2.2, colors: [0xc1fffb, 0x26dbfe, 0x266ace, 0xf5985b],
      turbulence: { strength: .16, fadeIn: .33 }, aux: { interval: .13, onCollision: 4 } });
    for (let i = 0; i < 90; i++) fx.update(1/60);
    return fx;
  },
  form: async options => {
    const { createForm } = await import("./src/fx/form.js");
    const fx = createForm({ ...options, shape: "hex", density: [72, 38, 3], dimensions: [5, 2.6, .35],
      twist: .38, intensity: 1.55, size: .024, displacement: .66, frequency: .84,
      forces: [{ position: [0, 0, 0], radius: 1.25, strength: .58 }] });
    fx.object.rotation.x = -.25;
    return fx;
  },
  mir: async options => {
    const { createMir } = await import("./src/fx/mir.js");
    const fx = createMir({ ...options, width: 5.5, height: 4, segments: [154, 110],
      amplitude: .66, frequency: .78, ridge: true, speed: .65, roughness: .31,
      colors: [0x092033, 0x004766, 0x39d4c0, 0xffe8ad] });
    fx.object.rotation.x = -1.18;
    return fx;
  }
};

// Only the emissive studies opt into an additional bloom pass in this gallery.
async function galleryBloom({ scene, camera, renderer, owner, quality }) {
  if (!["high", "ultra"].includes(quality)) return;
  if (renderer.backend.isWebGLBackend && !renderer.getContext().getExtension("EXT_color_buffer_float")) return;
  const { bloom } = await import("three/addons/tsl/display/BloomNode.js");
  if (owner.closed) return;
  const capture = owner.own(pass(scene, camera, { samples: 0 }));
  const input = capture.getTextureNode();
  const light = owner.own(bloom(input, .38, .33, .8));
  const pipeline = owner.own(new T.RenderPipeline(renderer, input.add(light)));
  return () => pipeline.render();
}

export async function createShowcase({ scene, camera, renderer, runtime, draw }) {
  const panel = createPanel(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.minDistance = 2;
  controls.maxDistance = 12;
  const key = new T.DirectionalLight(0xc5f6ff, 2.6);
  key.position.set(-3, 4, 2);
  const fill = new T.HemisphereLight(0xa5c9ff, 0xf49b7a, 1.4);
  scene.add(key, fill);
  scene.background = new T.Color(0x060c1b);
  let effect, owner, renderFX, elapsed = 0, baseGain = 1, paused = false, loading = false;
  function redraw() {
    if (paused && effect && !loading) draw?.();
  }
  async function select(name) {
    if (loading || runtime.signal.aborted) return;
    loading = true;
    panel.notice.textContent = "Loading…";
    effect = renderFX = null;
    owner?.dispose();
    owner = runtime.scope();
    const quality = panel.quality.value.toLowerCase();
    const options = { scene, camera, renderer, quality, owner };
    try {
      camera.position.set(1.5, 1, name === "particular" ? 7.8 : 6.4);
      camera.lookAt(0, 0, 0);
      const next = await runtime.enable(() => studies[name](options), owner);
      const extra = ["particular", "form", "stroke3d", "tao", "echospace"].includes(name)
        ? await galleryBloom(options) : null;
      if (owner.closed) return;
      controls.update();
      controls.saveState();
      baseGain = next.intensity.value;
      elapsed = 0;
      effect = next;
      renderFX = next.render ?? extra;
      panel.select(name);
      panel.notice.textContent = "";
    } catch (error) {
      owner.dispose();
      if (!runtime.signal.aborted) {
        panel.notice.textContent = error.message;
        console.error(error);
      }
    } finally {
      loading = false;
      redraw();
    }
  }
  const dispose = () => {
    owner?.dispose();
    controls.dispose();
    scene.remove(key, fill);
    key.dispose();
    fill.dispose();
  };
  controls.addEventListener("change", redraw);
  await select(panel.initial);
  panel.bind(select, () => controls.reset(), redraw);
  return {
    step(dt) { elapsed += dt; },
    sync() {
      if (!effect) return;
      effect.intensity.value = baseGain*panel.gain.valueAsNumber/100;
      if (effect.forces?.length) effect.forces[0].position.value.x = 1.55*Math.sin(effect.time.value);
      effect.update(elapsed, camera);
      elapsed = 0;
    },
    render() {
      if (!effect) return;
      if (renderFX) renderFX();
      else renderer.render(scene, camera);
    },
    setPaused(value) { paused = value; },
    dispose
  };
}
