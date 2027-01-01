// Perspective focal length in CSS pixels, or viewport heights when height=1.
// The projection includes camera zoom. Render resolution and DPR do not.
export function focalLength(camera, height = 1) {
  const value = height * .5 * camera?.projectionMatrix?.elements[5];
  return Number.isFinite(value) && value > 0 && !camera.isOrthographicCamera ? value : 0;
}

// Inclusive dead band. Values can be distances or squared distances as
// long as both limits use the same units. Retain the last choice on bad data.
export function prefersFullDetail(current, distance, enter, leave) {
  if (!Number.isFinite(distance)) return current;
  return current ? distance <= leave : distance < enter;
}

// Project an object-space error using the nearest bound (not its centre).
// A separate release threshold keeps camera oscillation from flipping LOD.
export function detailForError(current, distance, error, focal, enter, leave) {
  if (!(enter >= leave && leave > 0 && error >= 0 && focal > 0)) return true;
  return prefersFullDetail(current,distance,error*focal/enter,error*focal/leave);
}

// Two concatenated index ranges per geometry, described by userData.detail
// { full, reduced, error } in index counts and object-space error. All
// passes and copies sharing a buffer use the most demanding visible copy.
// Only opt in to caching meshes with fixed world transforms and visibility.
export function createRangeDetail(THREE, root, {
  pixelError = 1, nearRadius = 0, hysteresis = .1, fixed, forceFull
} = {}) {
  const shared = new Map();
  root.traverse(mesh => {
    const g = mesh.geometry;
    if (!g?.userData.detail) return;
    if (!shared.has(g)) shared.set(g, []);
    shared.get(g).push(mesh);
  });
  const cached = [], dynamic = [];
  for (const [geometry, meshes] of shared) {
    const stationary = meshes.length === 1 && !meshes[0].isInstancedMesh && fixed?.(meshes[0]);
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    (stationary ? cached : dynamic).push({
      geometry, meshes, bounds: geometry.boundingSphere, ...geometry.userData.detail,
    });
  }
  const center = new THREE.Vector3(), instance = new THREE.Matrix4();
  const eye = new THREE.Vector3(), lastEye = new THREE.Vector3();
  function near(matrix, bounds, reach, current) {
    center.copy(bounds.center).applyMatrix4(matrix);
    const enter = reach * matrix.getMaxScaleOnAxis();
    const leave = enter * (1 + hysteresis);
    return prefersFullDetail(current, center.distanceToSquared(eye), enter * enter, leave * leave);
  }
  function needsFull(meshes, bounds, reach, current, focus) {
    for (const mesh of meshes) {
      if (!mesh.visible) continue;
      if (forceFull?.(mesh, focus)) return true;
      if (!mesh.isInstancedMesh) {
        if (near(mesh.matrixWorld, bounds, reach, current)) return true;
        continue;
      }
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, instance);
        instance.premultiply(mesh.matrixWorld);
        if (near(instance, bounds, reach, current)) return true;
      }
    }
    return false;
  }
  function select(levels, pixels, focus) {
    for (const { geometry, meshes, bounds, full, reduced, error } of levels) {
      const reach = bounds.radius + Math.max(nearRadius * bounds.radius, pixels * error / pixelError);
      const current = geometry.drawRange.start === 0;
      const high = needsFull(meshes, bounds, reach, current, focus);
      if (high !== current || geometry.drawRange.count !== (high ? full : reduced))
        geometry.setDrawRange(high ? 0 : full, high ? full : reduced);
    }
  }
  let lastPixels, lastFocus;
  return function update(camera, height, focus) {
    const pixels = focalLength(camera, height);
    if (!pixels) return;
    if (camera.parent) camera.getWorldPosition(eye);
    else eye.copy(camera.position);
    if (pixels !== lastPixels || focus !== lastFocus || !lastEye.equals(eye)) {
      select(cached, pixels, focus);
      lastEye.copy(eye);
      lastPixels = pixels;
      lastFocus = focus;
    }
    select(dynamic, pixels, focus);
  };
}

// Project absolute errors from buildDetailChain. Stay on the current level
// inside the dead band. The caller can attach an atlas beyond the last mesh.
export function selectDetailLevel(levels, previous, distance, focalPixels, pixelError = 1, band = .15) {
  if (!levels.length || !(distance > 0 && focalPixels > 0 && pixelError > 0 && band >= 0 && band < 1)) return 0;
  let level = Number.isInteger(previous) && previous >= 0 && previous < levels.length ? previous : 0;
  const threshold = pixelError * distance / focalPixels;
  while (level && levels[level].error > threshold * (1+band)) level--;
  while (level+1 < levels.length && levels[level+1].error <= threshold * (1-band)) level++;
  return level;
}
