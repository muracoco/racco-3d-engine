import { markAttributeRange } from "./instance-updates.js";

// Source order is also draw order. Group adjacent rows for a cheap broad pass.
// Matrices are in the same local space as the view frustum.
export function staticBounds(T, geometry, instances, cellSize = 8) {
  if (!Number.isInteger(cellSize) || cellSize < 1) throw new RangeError("Invalid cell size");
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const cells = [], bounds = [];
  for (const instance of instances) {
    if (bounds.length % cellSize === 0) cells.push(new T.Box3());
    const box = geometry.boundingBox.clone().applyMatrix4(instance.matrix);
    cells[cells.length - 1].union(box);
    bounds.push(box);
  }
  return { cells, bounds, cellSize };
}

// One independent stream per different view. A depth and colour pass can
// share one if they use identical clip coordinates. Rebuild after edits to
// the source transforms, colours or row order. No ownership of source assets.
export function createStaticView(T, source, { cells, bounds, cellSize }, { cacheProjection = false } = {}) {
  const capacity = source.instanceMatrix.count;
  if (bounds.length !== source.count || source.count > capacity) throw new RangeError("Invalid instance bounds");
  const packet = new T.InstancedMesh(source.geometry, source.material, capacity);
  packet.frustumCulled = false;
  packet.receiveShadow = source.receiveShadow;
  packet.renderOrder = source.renderOrder;
  packet.matrixAutoUpdate = false;
  packet.count = 0;
  if (source.instanceColor) packet.instanceColor = source.instanceColor.clone();
  const rows = new Int32Array(capacity).fill(-1);
  const projection = cacheProjection ? new T.Matrix4() : null;
  const center = new T.Vector3(), extent = new T.Vector3(), matrix = new T.Matrix4();
  let convention, reversed, saved = false, disposed = false;

  // clip is projection * view * world after any capture crop. pixelScale
  // includes projection, capture height and object scale for small mirrors.
  function select(frustum, clip, camera, world, pixelScale = null, occluded = null) {
    if (disposed) throw new Error("Disposed static view");
    packet.material = source.material;
    if (!occluded && saved && pixelScale === null && convention === camera.coordinateSystem &&
        reversed === camera.reversedDepth && projection.equals(clip)) return packet.count;
    saved = false;
    let first = -1, endChanged = 0, count = 0;
    for (let j = 0; j < cells.length; j++) {
      if (!frustum.intersectsBox(cells[j])) continue;
      const end = Math.min(bounds.length, (j + 1) * cellSize);
      for (let i = j * cellSize; i < end; i++) {
        const box = bounds[i];
        if (!frustum.intersectsBox(box) || occluded?.(box)) continue;
        if (pixelScale !== null) {
          box.getCenter(center).applyMatrix4(world);
          if (box.getSize(extent).lengthSq() * pixelScale * pixelScale < 1.69 * camera.position.distanceToSquared(center)) continue;
        }
        if (rows[count] !== i) {
          rows[count] = i;
          if (packet.instanceColor) packet.instanceColor.copyAt(count, source.instanceColor, i);
          source.getMatrixAt(i, matrix);
          packet.setMatrixAt(count, matrix);
          if (first < 0) first = count;
          endChanged = count + 1;
        }
        count++;
      }
    }
    if (first >= 0) {
      markAttributeRange(packet.instanceMatrix, first, endChanged - first);
      if (packet.instanceColor) markAttributeRange(packet.instanceColor, first, endChanged - first);
    }
    if (!occluded && projection && pixelScale === null) {
      projection.copy(clip);
      convention = camera.coordinateSystem;
      reversed = camera.reversedDepth;
      saved = true;
    }
    packet.count = count;
    return count;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    packet.removeFromParent();
    packet.dispose();
  }
  return { packet, select, dispose };
}

// Restrict the CPU frustum to a bottom-origin row interval. Pass a scratch
// projection-view matrix, never the actual camera's projection matrix.
export function cropFrustumRows(matrix, bottom, rows, height) {
  if (rows <= 0 || rows >= height) return matrix;
  const scale = height / rows, offset = (height - 2 * bottom - rows) / rows;
  const e = matrix.elements;
  for (let col = 0; col < 16; col += 4) e[col + 1] = scale * e[col + 1] + offset * e[col + 3];
  return matrix;
}
