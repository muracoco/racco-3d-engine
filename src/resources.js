// One scope per owner (view, renderer, scene change). Register only objects
// created or explicitly adopted by that owner. Borrowed cache entries stay
// with the cache. Multiple references inside a scope share one disposer.
export function createResourceScope() {
  const owned = new Set();
  let closed = false;
  function destroy(resource) {
    try { resource.dispose(); }
    catch (error) { console.warn("3D resource cleanup failed", error); }
  }
  function own(resource) {
    if (!resource) return resource;
    if (closed) destroy(resource); // An asynchronous load outlived the view.
    else owned.add(resource);
    return resource;
  }
  function forget(resource) { return owned.delete(resource); }
  function release(resource) {
    if (forget(resource)) destroy(resource);
  }
  function dispose() {
    if (closed) return;
    closed = true;
    // Tear down dependents before their targets and the device. Remove each
    // entry first, so callbacks can release others or re-enter dispose().
    for (const resource of Array.from(owned).reverse()) release(resource);
  }
  return {
    own, forget, release, dispose,
    defer: dispose => own({ dispose }),
    get closed() { return closed; },
    get size() { return owned.size; },
  };
}

// Three r181 shares a CPU-side DFG lookup across WebGLRenderer instances.
// Its dispose listeners otherwise keep every prior renderer alive. The
// reference is only exposed in the uniforms of an already drawn PBR material.
// Release the upload before disposing those materials, without changing or
// closing the table. Another view can upload the very same data again.
export function releaseWebGLLighting(renderer, scene) {
  if (!renderer?.isWebGLRenderer) return;
  let table;
  function inspect(material) {
    if (!table && material?.isMeshStandardMaterial) {
      table = renderer.properties.get(material).uniforms?.dfgLUT?.value;
    }
  }
  scene.traverse(({ material }) => {
    if (!material || table) return;
    if (Array.isArray(material)) material.forEach(inspect);
    else inspect(material);
  });
  table?.dispose();
}

// A view may keep its CPU scene across a device change. Notify Three while
// the old renderer still owns the bindings. This does not close source images
// or clear application caches. Render targets belong to their pass, not to
// the materials sampling them. Use only for a view with an exclusive device.
export function releaseSceneBindings(collect, renderer) {
  const buffers = createResourceScope();
  const materials = new Set();
  function texture(map) {
    if (map?.isTexture && !map.isRenderTargetTexture && !map.isDepthTexture) buffers.own(map);
  }
  function material(value) {
    if (Array.isArray(value)) return value.forEach(material);
    if (!value || materials.has(value)) return;
    materials.add(value);
    buffers.own(value);
    for (const map of Object.values(value)) texture(map);
    if (value.uniforms) {
      for (const uniform of Object.values(value.uniforms)) {
        const map = uniform?.value;
        if (Array.isArray(map)) map.forEach(texture);
        else texture(map);
      }
    }
  }
  function visit(object) {
    buffers.own(object.geometry);
    if (object.isInstancedMesh) buffers.own(object);
    material(object.material);
    material(object.customDepthMaterial);
    material(object.customDistanceMaterial);
    if (object.shadow?.map) {
      buffers.own(renderer?.racco?.shadowOwner?.(object) ?? object.shadow.map);
      object.shadow.map = null;
      object.shadow.needsUpdate = true;
    }
  }
  try {
    collect({ root: object => object?.traverse(visit), geometry: buffers.own, material, texture });
  } finally {
    buffers.dispose();
  }
}

// WebGLRenderer r181 replaces its caches on restore. Detach the listeners
// while the context is lost, including those on detached, prewarmed resources.
// Dropping WebGLProperties alone leaves a texture listener per restoration.
export function invalidateWebGLBindings(renderer, collect) {
  if (!renderer.isWebGLRenderer || !renderer.getContext().isContextLost()) return;
  try {
    releaseSceneBindings(collect);
  } finally {
    renderer.properties.dispose();
  }
}
