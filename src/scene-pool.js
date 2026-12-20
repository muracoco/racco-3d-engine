import { createResourceScope } from "./resources.js";

// For a fixed set of visual types. A lease owns its transform and material.
// The caller supplies the disposal policy for any shared geometry/textures.
export function createScenePool({ create, dispose, maxIdlePerType }) {
  const bins = new Map();
  const handles = new WeakMap();

  function acquire(type) {
    if (!bins.has(type)) bins.set(type, []);
    const bin = bins.get(type);
    let object = bin.pop();
    if (!object) {
      object = create(type);
      handles.set(object, { bin, active: true });
    } else {
      handles.get(object).active = true;
    }
    return object;
  }

  function release(object) {
    const handle = handles.get(object);
    if (!handle) return false;
    if (!handle.active) return true;
    handle.active = false;
    object.removeFromParent();
    if (handle.bin.length < maxIdlePerType) handle.bin.push(object);
    else dispose(object);
    return true;
  }

  function clear() {
    for (const bin of bins.values()) {
      for (const object of bin) dispose(object);
      bin.length = 0;
    }
  }

  function forEachIdle(visit) {
    for (const bin of bins.values()) for (const object of bin) visit(object);
  }

  return { acquire, release, clear, forEachIdle };
}

// Keep programs in Three's cache until the new scene has drawn once. A caller
// can also retire an entire geometry here to transfer it to the next owner.
export const materialTextureSlots = [
  "map", "alphaMap", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "lightMap", "aoMap", "envMap"
];

export function createMaterialHandoff() {
  let pending;
  function retire(resource) { (pending ??= createResourceScope()).own(resource); }
  function keep(material) {
    if (!material) return;
    pending.forget(material);
    // A new material can still use the previous owner's texture.
    for (const key of materialTextureSlots) if (material[key]) pending.forget(material[key]);
  }
  function finish(nextRoot) {
    if (!pending) return;
    nextRoot?.traverse(({ material, geometry }) => {
      if (geometry) pending.forget(geometry);
      if (Array.isArray(material)) {
        for (const part of material) keep(part);
      } else keep(material);
    });
    const outgoing = pending;
    pending = null;
    outgoing.dispose();
  }
  return { retire, finish };
}
