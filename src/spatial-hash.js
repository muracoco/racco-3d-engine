// Each grid owns its ordering and visit stamps. The same input may belong
// to multiple independent spatial indexes, even when it is frozen.
function cellKey(x, z) {
  return `${x},${z}`;
}

function clampCell(value) {
  return Math.floor(value);
}

export class StaticAabbGrid {
  constructor(cellSize = 4) {
    this.cellSize = Math.max(0.25, Number(cellSize) || 4);
    this.cells = new Map();
    this.items = [];
    this.visited = [];
    this.queryResult = [];
    this.queryStamp = 0;
  }

  clear() {
    this.cells.clear();
    this.items.length = this.visited.length = 0;
    this.queryResult.length = 0;
    this.queryStamp = 0;
  }

  rebuild(items) {
    this.clear();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item) continue;
      const slot = this.items.length;
      this.items.push(item);
      const half = Number(item.half) || 0;
      const minX = clampCell((item.x - half) / this.cellSize);
      const maxX = clampCell((item.x + half) / this.cellSize);
      const minZ = clampCell((item.z - half) / this.cellSize);
      const maxZ = clampCell((item.z + half) / this.cellSize);
      for (let cellX = minX; cellX <= maxX; cellX += 1) {
        for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
          const key = cellKey(cellX, cellZ);
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(slot);
        }
      }
    }
  }

  querySwept(previous, current, radius = 0) {
    this.queryResult.length = 0;
    if (!previous || !current || !this.items.length) return this.queryResult;
    const safeRadius = Number(radius) || 0;
    const minX = clampCell((Math.min(previous.x, current.x) - safeRadius) / this.cellSize);
    const maxX = clampCell((Math.max(previous.x, current.x) + safeRadius) / this.cellSize);
    const minZ = clampCell((Math.min(previous.z, current.z) - safeRadius) / this.cellSize);
    const maxZ = clampCell((Math.max(previous.z, current.z) + safeRadius) / this.cellSize);
    const stamp = ++this.queryStamp || (this.queryStamp = 1);
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
        const bucket = this.cells.get(cellKey(cellX, cellZ));
        if (!bucket) continue;
        for (const slot of bucket) {
          if (this.visited[slot] === stamp) continue;
          this.visited[slot] = stamp;
          this.queryResult.push(slot);
        }
      }
    }
    this.queryResult.sort((first, second) => first - second);
    for (let i = 0; i < this.queryResult.length; ++i) this.queryResult[i] = this.items[this.queryResult[i]];
    return this.queryResult;
  }

  snapshot() {
    return { cellSize: this.cellSize, itemCount: this.items.length, cellCount: this.cells.size };
  }
}

// Exact integer packing in the common range. Outliers retain distinct string keys.
function dynamicKey(x, z) {
  return x >= -32768 && x < 32768 && z >= -32768 && z < 32768
    ? x * 65536 + z : cellKey(x, z);
}

export class DynamicSpatialHash {
  constructor(cellSize = 2.5) {
    this.cellSize = Math.max(0.25, Number(cellSize) || 2.5);
    this.cells = new Map();
    this.freeBuckets = [];
    this.visited = new WeakMap();
    this.queryResult = [];
    this.queryStamp = 0;
  }

  clear() {
    for (const bucket of this.cells.values()) {
      bucket.length = 0;
      if (this.freeBuckets.length < 2048) this.freeBuckets.push(bucket);
    }
    this.cells.clear();
    this.queryResult.length = 0;
  }

  insert(item, previous, current, radius = 0) {
    const safeRadius = Number(radius) || 0;
    const minX = clampCell((Math.min(previous.x, current.x) - safeRadius) / this.cellSize);
    const maxX = clampCell((Math.max(previous.x, current.x) + safeRadius) / this.cellSize);
    const minZ = clampCell((Math.min(previous.z, current.z) - safeRadius) / this.cellSize);
    const maxZ = clampCell((Math.max(previous.z, current.z) + safeRadius) / this.cellSize);
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
        const key = dynamicKey(cellX, cellZ);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = this.freeBuckets.pop() ?? [];
          this.cells.set(key, bucket);
        }
        bucket.push(item);
      }
    }
  }

  query(previous, current, radius = 0) {
    this.queryResult.length = 0;
    if (!previous || !current) return this.queryResult;
    const safeRadius = Number(radius) || 0;
    const minX = clampCell((Math.min(previous.x, current.x) - safeRadius) / this.cellSize);
    const maxX = clampCell((Math.max(previous.x, current.x) + safeRadius) / this.cellSize);
    const minZ = clampCell((Math.min(previous.z, current.z) - safeRadius) / this.cellSize);
    const maxZ = clampCell((Math.max(previous.z, current.z) + safeRadius) / this.cellSize);
    const stamp = ++this.queryStamp || (this.queryStamp = 1);
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
        const bucket = this.cells.get(dynamicKey(cellX, cellZ));
        if (!bucket) continue;
        for (const item of bucket) {
          if (this.visited.get(item) === stamp) continue;
          this.visited.set(item, stamp);
          this.queryResult.push(item);
        }
      }
    }
    return this.queryResult;
  }

  snapshot() {
    let entries = 0;
    for (const bucket of this.cells.values()) entries += bucket.length;
    return { cellSize: this.cellSize, cellCount: this.cells.size, entries };
  }
}
