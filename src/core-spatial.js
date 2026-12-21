// Project each swept XZ box onto one point in the ABI 2 hash. Query a
// circumscribed circle including the widest indexed sweep, then intersect
// the inclusive cell bounds. No second grid or per-cell duplication.
const MAX = 16384;

export function createSpatialIndex({
  capacity, cellSize = 1, position = item => item.position,
  previous = item => item.previousPosition, radius = item => item.radius,
  include = () => true, cellOrder = false
}) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX ||
      !Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError("Invalid spatial index");
  const rows = [], hits = [], byId = new Map();
  let core, batch = -1, neighbors, count = 0, width = 0, depth = 0, indexed = false;
  let left, front, closed = false;

  function write(i) {
    const row = rows[i];
    const x = (row.x0 + row.x1) / 2, z = (row.z0 + row.z1) / 2;
    // Half-cell centres must survive f32 conversion. Outside that range
    // retain exact candidate coverage with the same linear bounds filter.
    if (Math.fround(x) !== x || Math.fround(z) !== z) return false;
    if (row.id) return core.set_transform(row.id, x, 0, z, 0, 0, 0, 1, 1, 1, 1, true);
    row.id = core.spawn(batch, x, 0, z, 0) >>> 0;
    if (!row.id) return false;
    byId.set(row.id, row);
    return true;
  }
  function sync() {
    indexed = !!core && count <= capacity;
    for (let i = 0; indexed && i < count; i++) indexed = !!write(i);
    return indexed;
  }
  function attach(api) {
    if (closed || core || api.abi() !== 2) throw new Error("Invalid spatial core");
    batch = api.create_batch(capacity);
    if (batch < 0) throw new RangeError("Spatial batch unavailable");
    core = api;
    neighbors = new Uint32Array(api.memory.buffer, api.neighbor_ids(), MAX);
    sync();
  }
  function truncate(n) {
    hits.length = 0;
    while (count > n) {
      const row = rows[--count];
      if (row.id) {
        core.destroy(row.id);
        byId.delete(row.id);
        row.id = 0;
      }
      row.item = null;
    }
  }
  function rebuild(items) {
    if (closed) throw new Error("Spatial index disposed");
    let n = 0;
    width = depth = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !include(item, i)) continue;
      const end = position(item), start = previous(item) ?? end;
      const r = Number(radius(item)) || 0;
      const row = rows[n] ??= { index: n, id: 0 };
      row.item = item;
      row.x0 = Math.floor((Math.min(start.x, end.x) - r) / cellSize);
      row.x1 = Math.floor((Math.max(start.x, end.x) + r) / cellSize);
      row.z0 = Math.floor((Math.min(start.z, end.z) - r) / cellSize);
      row.z1 = Math.floor((Math.max(start.z, end.z) + r) / cellSize);
      width = Math.max(width, row.x1 - row.x0);
      depth = Math.max(depth, row.z1 - row.z0);
      n++;
    }
    truncate(n);
    count = n;
    return sync();
  }

  // Stable insertion order for scenery. For moving pairs, visit the first
  // shared cell in X/Z order before breaking ties by insertion order.
  function compare(a, b) {
    if (cellOrder) {
      const first = Math.max(left, a.x0) - Math.max(left, b.x0) ||
                    Math.max(front, a.z0) - Math.max(front, b.z0);
      if (first) return first;
    }
    return a.index - b.index;
  }
  function query(start, end, radius = 0) {
    hits.length = 0;
    if (!count || !start || !end) return hits;
    left = Math.floor((Math.min(start.x, end.x) - radius) / cellSize);
    front = Math.floor((Math.min(start.z, end.z) - radius) / cellSize);
    const right = Math.floor((Math.max(start.x, end.x) + radius) / cellSize);
    const back = Math.floor((Math.max(start.z, end.z) + radius) / cellSize);
    const x = (left + right) / 2, z = (front + back) / 2;
    const reach = Math.ceil(Math.hypot(right - left + width, back - front + depth) / 2);
    const hash = indexed && Math.fround(x) === x && Math.fround(z) === z && reach < 2 ** 24;
    const size = hash ? core.query_nearby(x, z, reach, MAX) : count;
    for (let i = 0; i < size; i++) {
      const row = hash ? byId.get(neighbors[i]) : rows[i];
      if (row && row.x0 <= right && row.x1 >= left && row.z0 <= back && row.z1 >= front)
        hits.push(row);
    }
    hits.sort(compare);
    for (let i = 0; i < hits.length; i++) hits[i] = hits[i].item;
    return hits;
  }
  function dispose() {
    if (closed) return;
    truncate(0);
    core?.release_batch(batch);
    core = neighbors = null;
    indexed = false;
    closed = true;
  }
  return { attach, rebuild, query, clear: () => truncate(0), dispose,
    snapshot: () => ({ cellSize, itemCount: count, indexed }) };
}
