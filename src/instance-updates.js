const ranges = new WeakMap();

// A renderer may skip invisible batches for several frames. Each new
// snapshot replaces the previous dirty range, including after a shrink.
export function updateInstancePrefix(attribute, count) {
  if (!attribute || count <= 0) return;
  setRange(attribute, 0, count * attribute.itemSize);
}

// [first, end) is in rows. Three clears updateRanges only after a draw.
// A culled batch can accumulate several edits, including a swap and shrink.
export function updateInstanceSpan(attribute, first, end, live) {
  const size = attribute.itemSize;
  const pending = attribute.updateRanges[0];
  const start = Math.min(first * size, pending?.start ?? Infinity);
  const stop = Math.min(live * size, Math.max(end * size, pending ? pending.start + pending.count : 0));
  // With an unconsumed version, clearing the final range means "upload
  // everything" in both backends. Leave it until the next draw or birth.
  if (start >= stop) return;
  setRange(attribute, start, stop - start);
}

function setRange(attribute, start, count) {
  let range = ranges.get(attribute);
  if (!range) {
    range = { start: 0, count: 0 };
    ranges.set(attribute, range);
  }
  range.start = start;
  range.count = count;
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
