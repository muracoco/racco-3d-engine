import { BatchedMesh, Matrix4, Vector3 } from "three";
import { focalLength, prefersFullDetail } from "./detail.js";

// Source geometries and material stay with the caller. Each shape is copied once.
export function createDetailBatch({ material, maxInstances, maxVertices, maxIndices,
  nearRadius = 0, pixelError = 1, hysteresis = .1 }) {
  const mesh = new BatchedMesh(maxInstances, maxVertices, maxIndices, material);
  // Per-instance culling remains enabled as the aggregate bounds change.
  mesh.frustumCulled = false;
  const shapes = new Map(), instances = new Map();
  const world = new Matrix4(), eye = new Vector3(), center = new Vector3();
  function register(geometry) {
    if (!shapes.has(geometry)) shapes.set(geometry, mesh.addGeometry(geometry));
    return shapes.get(geometry);
  }
  function add(geometry, matrix, { reduced, error = 0 } = {}) {
    const full = register(geometry);
    const low = reduced ? register(reduced) : full;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const id = mesh.addInstance(full);
    mesh.setMatrixAt(id, matrix);
    instances.set(id, { full, low, error, bounds: geometry.boundingSphere, high: true });
    return id;
  }
  function remove(id) {
    if (instances.delete(id)) mesh.deleteInstance(id);
  }
  function update(camera, height) {
    const pixels = focalLength(camera, height);
    if (!pixels) return;
    camera.getWorldPosition(eye);
    mesh.updateWorldMatrix(true, false);
    for (const [id, shape] of instances) {
      if (shape.full === shape.low) continue;
      mesh.getMatrixAt(id, world).premultiply(mesh.matrixWorld);
      const { radius } = shape.bounds;
      center.copy(shape.bounds.center).applyMatrix4(world);
      const reach = radius + Math.max(nearRadius * radius, pixels * shape.error / pixelError);
      const enter = reach * world.getMaxScaleOnAxis();
      const high = prefersFullDetail(shape.high, center.distanceTo(eye), enter, enter * (1+hysteresis));
      if (high !== shape.high) {
        mesh.setGeometryIdAt(id, high ? shape.full : shape.low);
        shape.high = high;
      }
    }
  }
  function dispose() {
    mesh.removeFromParent();
    instances.clear();
    shapes.clear();
    mesh.dispose();
  }
  return { mesh, add, setMatrix: (id, matrix) => mesh.setMatrixAt(id, matrix), remove, update, dispose };
}
