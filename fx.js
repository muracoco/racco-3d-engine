import * as T from "three/webgpu";

// These presets are example artwork. Each selection imports only its own plugin.
const studies = {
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

export async function createShowcase({ scene, camera, renderer, runtime }) {
  const url = new URL(location.href);
  const selection = url.searchParams.get("effect");
  const name = Object.hasOwn(studies, selection) ? selection : "particular";
  const quality = url.searchParams.get("quality") || "high";
  document.title = document.querySelector("h1").textContent = "Racco FX · " + name;
  document.querySelector("p").textContent = "Procedural 3D • " + quality.toUpperCase();
  const legend = document.querySelector("#legend");
  for (const key of Object.keys(studies)) {
    const link = document.createElement("a");
    url.searchParams.set("effect", key);
    link.href = url.href;
    link.textContent = key;
    legend.append(link);
  }
  const key = new T.DirectionalLight(0xc5f6ff, 2.6);
  key.position.set(-3, 4, 2);
  const fill = new T.HemisphereLight(0xa5c9ff, 0xf49b7a, 1.4);
  scene.add(key, fill);
  scene.background = new T.Color(0x060c1b);
  camera.position.set(1.5, 1, 6.4);
  camera.lookAt(0, 0, 0);
  renderer.domElement.setAttribute("aria-label", name + " • real-time 3D");
  const effect = await runtime.enable(() => studies[name]({ scene, camera, renderer, quality }));
  let elapsed = 0;
  return {
    step(dt) { elapsed += dt; },
    sync() {
      if (effect.forces?.length) effect.forces[0].position.value.x = 1.55*Math.sin(effect.time.value);
      effect.update(elapsed, camera);
      elapsed = 0;
    },
    dispose() {
      scene.remove(key, fill);
      key.dispose();
      fill.dispose();
    }
  };
}
