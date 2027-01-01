// Explicit opt-in for trials until measured on a physical adapter. Never read
// location at module evaluation or turn a renderer switch into a quality change.
export function trial(search, name) {
  const features = new URLSearchParams(search).get('racco24')?.split(',');
  return !!features && (features.includes('all') || features.includes(name));
}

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
  group.isBundleGroup = false;
  group.name = root.name + ' / recorded';
  group.add(...root.children.slice());
  root.add(group);
  const frustum = new T.Frustum(), clip = new T.Matrix4();
  let closed = false, lastTarget, width, height;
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
      for (const row of objects) {
        const { object } = row, { geometry, material } = object;
        let visible = material.visible && object.layers.test(camera.layers) &&
          (!object.frustumCulled || frustum.intersectsObject(object));
        for (let p = object; visible && p !== group; p = p.parent) visible = !!p?.visible;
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
      group.isBundleGroup = true;
      try { return draw(); }
      finally { group.isBundleGroup = false; }
    },
    invalidate() { group.needsUpdate = true; },
    dispose() {
      if (closed) return;
      closed = true;
      group.removeFromParent();
      for (const child of group.children.slice()) root.add(child);
      objects.length = 0;
    }
  };
}
