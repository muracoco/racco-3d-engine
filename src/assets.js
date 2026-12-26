import { TextureUtils } from "three";

export function estimateAssetBytes(asset) {
  if (ArrayBuffer.isView(asset) || asset instanceof ArrayBuffer) return asset.byteLength;
  if (asset.isBufferGeometry) {
    const buffers = new Set();
    let bytes = 0;
    for (const attribute of [asset.index, ...Object.values(asset.attributes),
      ...Object.values(asset.morphAttributes).flat()]) {
      if (!attribute) continue;
      const buffer = attribute.data ?? attribute;
      if (!buffers.has(buffer)) bytes += buffer.array.byteLength;
      buffers.add(buffer);
    }
    return bytes;
  }
  if (!asset.isTexture) throw new TypeError("Expected geometry or texture");
  const images = asset.isCubeTexture ? asset.image : [asset.image];
  let bytes = 0;
  for (const image of images) {
    const levels = asset.isCubeTexture ? image.mipmaps : asset.mipmaps;
    if (levels?.length && !asset.generateMipmaps) {
      for (const level of levels) bytes += level.data?.byteLength ??
        TextureUtils.getByteLength(level.width, level.height, asset.format, asset.type);
      continue;
    }
    let { width, height, depth = 1 } = image;
    if (!(width > 0 && height > 0)) throw new Error("Texture is not ready");
    for (;;) {
      bytes += TextureUtils.getByteLength(width, height, asset.format, asset.type) * depth;
      if (!asset.generateMipmaps || (width === 1 && height === 1 && (!asset.isData3DTexture || depth === 1))) break;
      width = Math.max(1, width >> 1);
      height = Math.max(1, height >> 1);
      if (asset.isData3DTexture) depth = Math.max(1, depth >> 1);
    }
  }
  return bytes;
}

// The cache owns individual resources. A key and object must identify each other.
export function createAssetCache({ budget, onPressure = console.warn }) {
  if (!Number.isFinite(budget) || budget < 0) throw new RangeError("Invalid byte budget");
  const entries = new Map(), idle = new Set(), owners = new WeakMap(), pending = new Map();
  let bytes = 0, reserved = 0, closed = false;
  function evict(entry) {
    idle.delete(entry);
    entries.delete(entry.key);
    owners.delete(entry.asset);
    bytes -= entry.size;
    entry.asset.dispose?.();
  }
  function balance() {
    while (bytes + reserved > budget && idle.size) evict(idle.values().next().value);
    if (bytes + reserved > budget) onPressure({ bytes: bytes + reserved, budget, pendingBytes: reserved });
  }
  function entryFor(key, create, estimate) {
    if (closed) throw new Error("Cache closed");
    if (pending.has(key)) throw new Error("Use acquireAsync for a pending asset");
    let entry = entries.get(key);
    if (!entry) {
      const asset = create();
      if (owners.has(asset)) throw new Error("Use the existing key for a shared asset");
      const size = estimate(asset);
      if (!Number.isFinite(size) || size < 0) throw new RangeError("Invalid asset size");
      entry = { key, asset, size, refs: 0 };
      owners.set(asset, entry);
      entries.set(key, entry);
      bytes += size;
    }
    return entry;
  }
  function borrow(entry) {
    idle.delete(entry);
    entry.refs++;
    let released = false;
    return {
      asset: entry.asset,
      release() {
        if (released) return;
        released = true;
        if (--entry.refs) return;
        if (closed || bytes + reserved > budget) evict(entry);
        else idle.add(entry);
      }
    };
  }
  function acquire(key, create, estimate = estimateAssetBytes) {
    const lease = borrow(entryFor(key, create, estimate));
    try {
      balance();
      return lease;
    } catch (error) {
      lease.release();
      throw error;
    }
  }
  function usage() {
    let idleBytes = 0;
    for (const entry of idle) idleBytes += entry.size;
    return { activeBytes: bytes - idleBytes, idleBytes, pendingBytes: reserved, pending: pending.size };
  }
  function forget(task) {
    if (pending.get(task.key) !== task) return;
    pending.delete(task.key);
    reserved -= task.reserve;
  }
  function checkBudget(priority, increase) {
    if (priority > 1 && usage().activeBytes + reserved + increase > budget)
      throw new DOMException("Asset budget exhausted", "QuotaExceededError");
  }
  async function fetchAsset(task, create, estimate) {
    const { key, controller: { signal }, clients } = task;
    let asset, pin;
    try {
      asset = await create(signal);
      signal.throwIfAborted();
      const size = estimate(asset);
      signal.throwIfAborted();
      forget(task);
      // The reservation is an estimate. Recheck the actual charge, including
      // other in-flight requests, before admitting a background-only asset.
      if (![...clients].some(client => client.priority <= 1)) checkBudget(2, size);
      const entry = entryFor(key, () => asset, () => size);
      // Pressure/eviction callbacks can synchronously cancel any subscriber.
      // Pin once across callbacks, then issue leases to live subscribers only.
      pin = borrow(entry);
      balance();
      for (const client of clients) {
        if (closed) client.cancel();
        else client.resolve(borrow(entry));
      }
    } catch (error) {
      forget(task);
      for (const client of clients) client.reject(error);
      if (!pin && asset && !owners.has(asset)) asset.dispose?.();
    } finally {
      for (const client of clients) client.signal?.removeEventListener("abort", client.cancel);
      clients.clear();
      pin?.release();
    }
  }
  async function acquireAsync(key, create, { signal, estimate = estimateAssetBytes, reserve = 0, priority = 1 } = {}) {
    signal?.throwIfAborted();
    if (closed) throw new Error("Cache closed");
    if (!Number.isFinite(reserve) || reserve < 0) throw RangeError("Invalid asset reservation");
    const entry = entries.get(key);
    if (entry) {
      if (!entry.refs) checkBudget(priority, entry.size);
      return borrow(entry);
    }
    let task = pending.get(key);
    const first = !task;
    if (first) {
      checkBudget(priority, reserve);
      task = { key, controller: new AbortController(), clients: new Set(), reserve: 0 };
      pending.set(key, task);
    } else if (reserve > task.reserve) checkBudget(priority, reserve - task.reserve);
    return new Promise((resolve, reject) => {
      const client = { resolve, reject, signal, priority, reserve, cancel() {
        signal?.removeEventListener("abort", client.cancel);
        task.clients.delete(client);
        reject(signal?.reason ?? new DOMException("Cache closed", "AbortError"));
        if (!task.clients.size) {
          forget(task);
          task.controller.abort();
        } else if (pending.get(key) === task && reserve === task.reserve) {
          const next = Math.max(...Array.from(task.clients, c => c.reserve));
          reserved -= task.reserve - next;
          task.reserve = next;
        }
      } };
      task.clients.add(client);
      signal?.addEventListener("abort", client.cancel, { once: true });
      // A shared key consumes its largest live estimate, never their sum.
      if (reserve > task.reserve) {
        reserved += reserve - task.reserve;
        task.reserve = reserve;
        try { balance(); }
        catch (error) { reject(error); client.cancel(); }
      }
      if (first && task.clients.size) void fetchAsset(task, create, estimate);
    });
  }
  function dispose() {
    closed = true;
    for (const task of pending.values()) for (const client of task.clients) client.cancel();
    for (const entry of idle) evict(entry);
  }
  return { acquire, acquireAsync, usage, dispose, get bytes() { return bytes; } };
}
