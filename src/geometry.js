const EPSILON = 1e-9;

export function pointToSegmentDistanceSquared(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dy * dy + dz * dz;
  let t = 0;
  if (lengthSquared > EPSILON) {
    t = ((point.x - start.x) * dx + (point.y - start.y) * dy + (point.z - start.z) * dz) / lengthSquared;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const closestX = start.x + dx * t;
  const closestY = start.y + dy * t;
  const closestZ = start.z + dz * t;
  const offsetX = point.x - closestX;
  const offsetY = point.y - closestY;
  const offsetZ = point.z - closestZ;
  return offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ;
}

export function segmentsOverlapWithinRadius(firstStart, firstEnd, firstRadius, secondStart, secondEnd, secondRadius) {
  const radius = Number(firstRadius || 0) + Number(secondRadius || 0);
  const radiusSquared = radius * radius;
  const firstDx = firstEnd.x - firstStart.x;
  const firstDy = firstEnd.y - firstStart.y;
  const firstDz = firstEnd.z - firstStart.z;
  const secondDx = secondEnd.x - secondStart.x;
  const secondDy = secondEnd.y - secondStart.y;
  const secondDz = secondEnd.z - secondStart.z;
  const firstLengthSquared = firstDx * firstDx + firstDy * firstDy + firstDz * firstDz;
  const secondLengthSquared = secondDx * secondDx + secondDy * secondDy + secondDz * secondDz;
  // The quadratic minimum is either inside both segments or on an endpoint.
  // Sampling misses a crossing when both bodies travel several radii per frame.
  const rx = firstStart.x - secondStart.x, ry = firstStart.y - secondStart.y, rz = firstStart.z - secondStart.z;
  const cross = firstDx * secondDx + firstDy * secondDy + firstDz * secondDz;
  const firstDot = firstDx * rx + firstDy * ry + firstDz * rz;
  const secondDot = secondDx * rx + secondDy * ry + secondDz * rz;
  const determinant = firstLengthSquared * secondLengthSquared - cross * cross;
  if (determinant > 1e-12 * firstLengthSquared * secondLengthSquared) {
    const s = (cross * secondDot - firstDot * secondLengthSquared) / determinant;
    const t = (firstLengthSquared * secondDot - cross * firstDot) / determinant;
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
      const dx = rx + firstDx * s - secondDx * t;
      const dy = ry + firstDy * s - secondDy * t;
      const dz = rz + firstDz * s - secondDz * t;
      if (dx * dx + dy * dy + dz * dz <= radiusSquared) return true;
    }
  }
  return pointToSegmentDistanceSquared(firstStart, secondStart, secondEnd) <= radiusSquared
    || pointToSegmentDistanceSquared(firstEnd, secondStart, secondEnd) <= radiusSquared
    || pointToSegmentDistanceSquared(secondStart, firstStart, firstEnd) <= radiusSquared
    || pointToSegmentDistanceSquared(secondEnd, firstStart, firstEnd) <= radiusSquared;
}

export function sweptBounds(previous, current, radius = 0) {
  const safeRadius = Number(radius) || 0;
  return {
    minX: Math.min(previous.x, current.x) - safeRadius,
    maxX: Math.max(previous.x, current.x) + safeRadius,
    minY: Math.min(previous.y, current.y) - safeRadius,
    maxY: Math.max(previous.y, current.y) + safeRadius,
    minZ: Math.min(previous.z, current.z) - safeRadius,
    maxZ: Math.max(previous.z, current.z) + safeRadius
  };
}
