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
  function acquire(key, create, estimate = estimateAssetBytes) {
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
    idle.delete(entry);
    entry.refs++;
    while (bytes > budget && idle.size) evict(idle.values().next().value);
    if (bytes > budget) onPressure({ bytes, budget });
    let released = false;
    return {
      asset: entry.asset,
      release() {
        if (released) return;
        released = true;
        if (--entry.refs) return;
        if (closed || bytes > budget) evict(entry);
        else idle.add(entry);
      }
    };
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
  async function fetchAsset(task, create, estimate) {
    const { key, controller: { signal }, clients } = task;
    let asset;
    try {
      asset = await create(signal);
      signal.throwIfAborted();
      forget(task);
      for (const client of clients) {
        const lease = acquire(key, () => asset, estimate);
        client.resolve(lease);
      }
    } catch (error) {
      forget(task);
      for (const client of clients) client.reject(error);
      if (asset && !owners.has(asset)) asset.dispose?.();
    } finally {
      for (const client of clients) client.signal?.removeEventListener("abort", client.cancel);
      clients.clear();
    }
  }
  async function acquireAsync(key, create, { signal, estimate = estimateAssetBytes, reserve = 0, priority = 1 } = {}) {
    signal?.throwIfAborted();
    if (closed) throw new Error("Cache closed");
    if (entries.has(key)) return acquire(key, create, estimate);
    if (!Number.isFinite(reserve) || reserve < 0) throw RangeError("Invalid asset reservation");
    let task = pending.get(key);
    const first = !task;
    if (first) {
      if (priority > 1 && usage().activeBytes + reserved + reserve > budget)
        throw new DOMException("Asset budget exhausted", "QuotaExceededError");
      task = { key, controller: new AbortController(), clients: new Set(), reserve };
      pending.set(key, task);
      reserved += reserve;
    }
    return new Promise((resolve, reject) => {
      const client = { resolve, reject, signal, cancel() {
        signal?.removeEventListener("abort", client.cancel);
        task.clients.delete(client);
        reject(signal?.reason ?? new DOMException("Cache closed", "AbortError"));
        if (!task.clients.size) {
          forget(task);
          task.controller.abort();
        }
      } };
      task.clients.add(client);
      signal?.addEventListener("abort", client.cancel, { once: true });
      if (first) void fetchAsset(task, create, estimate);
    });
  }
  function dispose() {
    closed = true;
    for (const task of pending.values()) for (const client of task.clients) client.cancel();
    for (const entry of idle) evict(entry);
  }
  return { acquire, acquireAsync, usage, dispose, get bytes() { return bytes; } };
}
