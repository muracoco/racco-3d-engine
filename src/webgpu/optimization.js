// Keep the original import path for consumers of 2.4–2.6.
export { trial } from '../quality.js';

// r188 BundleGroup caches the visible draw list. Restrict recording to one
// camera and one renderer scope. Keep uniforms live (static=false). The caller
// supplies a fixed hierarchy with fixed transforms and opaque materials.
export function createStaticBundle(T, renderer, root, camera) {
  if (!root || !T.BundleGroup || !renderer.backend?.isWebGPUBackend ||
      typeof renderer.backend.beginBundle !== 'function') return null;
  const objects = [];
  let safe = true;
  root.traverse(object => {
    if (object === root || object.isGroup) return;
    if (!object.isMesh || object.isSkinnedMesh || object.isInstancedMesh ||
        object.morphTargetInfluences || Array.isArray(object.material) ||
        object.material.transparent || object.material.transmission > 0) safe = false;
    else objects.push({ object });
  });
  if (!safe || !objects.length) return null;
  const group = new T.BundleGroup();
  group.static = false;
  group.name = root.name + ' / recorded';
  group.add(...root.children.slice());
  root.add(group);
  const frustum = new T.Frustum(), clip = new T.Matrix4();
  let closed = false, lastTarget, width, height, recording = false;
  // Three r188 deliberately skips frustum tests inside a bundle. Supply only
  // the selected meshes during the main pass. Shadow maps nested in that
  // pass need the entire hierarchy and the shadow camera's own culling.
  const hierarchy = group.children, selected = [];
  function mainPass() {
    return recording && renderer.getRenderTarget() === lastTarget;
  }
  Object.defineProperties(group, {
    isBundleGroup: { get: mainPass },
    children: { get: () => mainPass() ? selected : hierarchy }
  });
  return {
    group,
    render(draw) {
      if (closed) throw Error('Retired bundle');
      camera.updateMatrixWorld();
      root.updateWorldMatrix(true, true);
      frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        camera.coordinateSystem, camera.reversedDepth);
      const target = renderer.getRenderTarget();
      const output = target ?? renderer.domElement;
      let dirty = target !== lastTarget || width !== output.width || height !== output.height;
      lastTarget = target;
      width = output.width;
      height = output.height;
      selected.length = 0;
      for (const row of objects) {
        const { object } = row, { geometry, material } = object;
        let visible = material.visible && object.layers.test(camera.layers) &&
          (!object.frustumCulled || object.intersectsFrustum(frustum));
        for (let p = object; visible && p !== group; p = p.parent) visible = !!p?.visible;
        if (visible) selected.push(object);
        const { start, count } = geometry.drawRange;
        const map = material.map;
        if (row.visible !== visible || row.geometry !== geometry || row.start !== start ||
            row.count !== count || row.material !== material || row.version !== material.version ||
            row.map !== map || row.upload !== map?.version || row.order !== object.renderOrder) {
          Object.assign(row, { visible, geometry, start, count, material, version: material.version,
            map, upload: map?.version, order: object.renderOrder });
          dirty = true;
        }
      }
      if (dirty) group.needsUpdate = true;
      // Do not record an empty list or accidentally reuse the last non-empty one.
      recording = selected.length > 0;
      try { return draw(); }
      finally { recording = false; }
    },
    invalidate() { group.needsUpdate = true; },
    dispose() {
      if (closed) return;
      closed = true;
      group.removeFromParent();
      for (const child of group.children.slice()) root.add(child);
      selected.length = objects.length = 0;
    }
  };
}
