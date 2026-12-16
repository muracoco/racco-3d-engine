// The fixed grid ABI stores inclusive XZ bounds. Predicates and accessors
// let the caller keep its own records, without allocating per-sample boxes.
const MAX_ITEMS = 2048, MAX_QUERIES = 80, MAX_RESULTS = 16384;
const all = () => true;
const point = item => item.position;
const previousPoint = item => item.previousPosition;
const extent = item => item.radius;

export function createSweptGrid(api, {
  cellSize, position = point, previous = previousPoint, radius = extent,
  queryRadius = radius, include = all, activeQuery = all
}) {
  if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError("Invalid cell size");
  const buffer = api.memory.buffer;
  const boxes = new Int32Array(buffer, api.input(), (MAX_ITEMS + MAX_QUERIES) * 4);
  const offsets = new Uint16Array(buffer, api.starts(), MAX_QUERIES + 1);
  const results = new Uint16Array(buffer, api.output(), MAX_RESULTS);
  const records = [], candidates = [], enabled = new Uint8Array(MAX_QUERIES);
  let queryCount = 0;

  function pack(index, item, size) {
    const current = position(item), start = previous(item) ?? current;
    const r = Number(size) || 0;
    const x0 = Math.floor((Math.min(start.x, current.x) - r) / cellSize);
    const x1 = Math.floor((Math.max(start.x, current.x) + r) / cellSize);
    const z0 = Math.floor((Math.min(start.z, current.z) - r) / cellSize);
    const z1 = Math.floor((Math.max(start.z, current.z) + r) / cellSize);
    if (!(x0 >= -32 && x1 < 32 && z0 >= -32 && z1 < 32)) return false;
    boxes[index * 4] = x0;
    boxes[index * 4 + 1] = x1;
    boxes[index * 4 + 2] = z0;
    boxes[index * 4 + 3] = z1;
    return true;
  }

  return {
    prepare(items, queries) {
      queryCount = 0;
      if (items.length > MAX_ITEMS || queries.length > MAX_QUERIES) return false;
      let count = 0;
      for (const item of items) {
        if (!include(item)) continue;
        if (!pack(count, item, radius(item))) return false;
        records[count++] = item;
      }
      records.length = count;
      for (let i = 0; i < queries.length; i++) {
        const item = queries[i];
        enabled[i] = activeQuery(item) ? 1 : 0;
        if (!enabled[i]) boxes.fill(0, (count + i) * 4, (count + i + 1) * 4);
        else if (!pack(count + i, item, queryRadius(item))) return false;
      }
      if (api.search(count, queries.length) < 0) return false;
      queryCount = queries.length;
      return true;
    },
    // Results are borrowed until the next query. Callers retain stable item
    // references even when they splice the original array during resolution.
    query(i) {
      candidates.length = 0;
      if (i >= 0 && i < queryCount && enabled[i]) {
        for (let j = offsets[i]; j < offsets[i + 1]; j++) candidates.push(records[results[j]]);
      }
      return candidates;
    },
    clear() {
      queryCount = records.length = candidates.length = 0;
    }
  };
}
