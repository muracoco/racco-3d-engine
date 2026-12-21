import { AdditiveBlending, MeshBasicNodeMaterial, NormalBlending, Vector3 } from "three/webgpu";
import { color, float, mix, uniform } from "three/tsl";

// The app supplies seconds. No private clock, render loop, device or global cache.
export function budget(quality = "high") {
  const index = ["low", "medium", "high", "ultra"].indexOf(quality.toLowerCase());
  if (index < 0) throw RangeError("Expected low, medium, high or ultra");
  return { index, fraction: [.25, .5, .75, 1][index] };
}

export function vector(value) {
  return value.isVector3 ? value.clone() : new Vector3().fromArray(value);
}

export function curve(keys, t, convert = float) {
  if (!Array.isArray(keys)) return convert(keys);
  if (!keys.length) throw RangeError("Empty FX curve");
  const phase = t.clamp().mul(keys.length - 1);
  let out = convert(keys[0]);
  for (let i = 1; i < keys.length; i++) {
    out = mix(out, convert(keys[i]), phase.sub(i - 1).clamp());
  }
  return out;
}

export const gradient = (colors, t) => curve(colors, t, c => color(c));

export function glow(rgb, alpha, blend = "additive") {
  const material = new MeshBasicNodeMaterial({
    color: 0, transparent: true, depthWrite: false,
    blending: blend === "additive" ? AdditiveBlending : NormalBlending
  });
  // Write linear HDR to both the main pass and the selective bloom attachment.
  material.emissiveNode = rgb;
  material.opacityNode = alpha;
  material.userData.transparentVfx = true;
  return material;
}

export function controls({ intensity = 1 }) {
  return { time: uniform(0), intensity: uniform(intensity) };
}

// All draws in an effect are owned. Textures, cameras, sources and lights are borrowed.
export function mount(scene, object, params, tick, release) {
  let disposed = false;
  object.traverse(child => { child.frustumCulled = false; });
  scene?.add(object);
  return {
    object, ...params,
    get disposed() { return disposed; },
    update(dt, camera) {
      if (disposed || !Number.isFinite(dt) || dt < 0) return;
      params.time.value += dt;
      tick?.(dt, camera);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      object.removeFromParent();
      const owned = new Set();
      object.traverse(child => {
        if (child.isInstancedMesh) owned.add(child);
        if (child.geometry) owned.add(child.geometry);
        if (child.material) owned.add(child.material);
      });
      for (const handle of owned) handle.dispose();
      release?.();
    }
  };
}

export function randomStream(seed = 137) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
