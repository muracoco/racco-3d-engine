import { Group } from "three";
import { nextPaint } from "./readiness.js";
import { createScenePool } from "./scene-pool.js";

// Radii are measured in cells around the current XZ cell. Each load returns
// { object, dispose } with chunk-local coordinates and ownership of its leases.
export function createChunkStream({ root, size, loadRadius, unloadRadius, load,
  onError = console.warn, yieldFrame = nextPaint }) {
  if (!(Number.isFinite(size) && size > 0 && Number.isSafeInteger(loadRadius) &&
    loadRadius >= 0 && Number.isSafeInteger(unloadRadius) && unloadRadius > loadRadius))
    throw new RangeError("Invalid chunk size or radii");
  const pool = createScenePool({ create: () => new Group(), dispose: group => group.clear(), maxIdlePerType: 8 });
  const active = new Map();
  let closed = false, lastX, lastZ;
  function drop(chunk) {
    active.delete(chunk.key);
    chunk.controller.abort();
    if (chunk.group) {
      chunk.group.clear();
      pool.release(chunk.group);
      chunk.content.dispose();
    }
  }
  async function request(chunk) {
    const { x, z, key, controller: { signal } } = chunk;
    let content;
    try {
      content = await load(x, z, signal);
      signal.throwIfAborted();
      await yieldFrame(signal);
      signal.throwIfAborted();
      const group = pool.acquire("chunk");
      group.position.set(x * size, 0, z * size);
      group.add(content.object);
      chunk.group = group;
      chunk.content = content;
      root.add(group);
    } catch (error) {
      if (active.get(key) === chunk) active.delete(key);
      content?.dispose();
      if (!signal.aborted) {
        lastX = undefined;
        onError(error, x, z);
      }
    }
  }
  function update(x, z) {
    const cx = Math.floor(x / size), cz = Math.floor(z / size);
    if (closed || !Number.isSafeInteger(cx) || !Number.isSafeInteger(cz) ||
        (cx === lastX && cz === lastZ)) return;
    lastX = cx;
    lastZ = cz;
    for (const chunk of active.values()) {
      if ((chunk.x-cx)**2 + (chunk.z-cz)**2 > unloadRadius**2) drop(chunk);
    }
    for (let dx = -loadRadius; dx <= loadRadius; dx++) {
      for (let dz = -loadRadius; dz <= loadRadius; dz++) {
        if (dx*dx + dz*dz > loadRadius**2) continue;
        const x = cx + dx, z = cz + dz, key = x + "," + z;
        if (active.has(key)) continue;
        const chunk = { x, z, key, controller: new AbortController() };
        active.set(key, chunk);
        void request(chunk);
      }
    }
  }
  function dispose() {
    closed = true;
    for (const chunk of active.values()) drop(chunk);
    pool.clear();
  }
  return { update, dispose };
}
