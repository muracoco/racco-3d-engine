import { TextureUtils } from "three";

export function estimateAssetBytes(asset) {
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
  const entries = new Map(), idle = new Set(), owners = new WeakMap();
  let bytes = 0, closed = false;
  function evict(entry) {
    idle.delete(entry);
    entries.delete(entry.key);
    owners.delete(entry.asset);
    bytes -= entry.size;
    entry.asset.dispose();
  }
  function acquire(key, create, estimate = estimateAssetBytes) {
    if (closed) throw new Error("Cache closed");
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
  function dispose() {
    closed = true;
    for (const entry of idle) evict(entry);
  }
  return { acquire, dispose, get bytes() { return bytes; } };
}
