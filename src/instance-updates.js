const ranges = new WeakMap();

// A renderer may skip invisible batches for several frames. Each new
// snapshot replaces the previous dirty range, including after a shrink.
export function updateInstancePrefix(attribute, count) {
  if (!attribute || count <= 0) return;
  let range = ranges.get(attribute);
  if (!range) {
    range = { start: 0, count: 0 };
    ranges.set(attribute, range);
  }
  range.start = 0;
  range.count = count * attribute.itemSize;
  attribute.clearUpdateRanges();
  attribute.updateRanges.push(range);
  attribute.needsUpdate = true;
}

export function updateInstanceStreams(mesh) {
  updateInstancePrefix(mesh.instanceMatrix, mesh.count);
  updateInstancePrefix(mesh.instanceColor, mesh.count);
}
