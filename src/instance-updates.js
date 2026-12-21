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

// Offsets are in vertices. Keep pending writes until Three uploads them.
export function markAttributeRange(attribute, first, count) {
  if (count <= 0) return;
  const start = first * attribute.itemSize;
  const size = count * attribute.itemSize;
  const previous = attribute.updateRanges.at(-1);
  if (previous && start >= previous.start && start <= previous.start + previous.count) {
    previous.count = Math.max(previous.count, start + size - previous.start);
  } else {
    attribute.addUpdateRange(start, size);
  }
  attribute.needsUpdate = true;
}
