// Only load trusted Detour binaries generated for the same mesh and library version.
export function attachTiles(core, navMesh, refresh) {
  const { Detour, UnsignedCharArray, statusFailed } = core;
  // Tiles supplied here are borrowed by Detour (flags=0). Free their buffers
  // only after removal or destruction of the entire mesh.
  const owned = new Map();
  let closed = false;

  function removeTile(x, y, layer = 0) {
    if (closed) return null;
    const ref = navMesh.getTileRefAt(x, y, layer);
    if (!ref) return null;
    const tile = navMesh.getTileAt(x, y, layer);
    const bytes = new Uint8Array(tile.dataSize());
    for (let i = 0; i < bytes.length; i++) bytes[i] = tile.data(i);
    navMesh.removeTile(ref);
    if (navMesh.getTileRefAt(x, y, layer)) return null;
    owned.get(ref)?.destroy();
    owned.delete(ref);
    refresh();
    return bytes;
  }

  function addTile(bytes) {
    if (closed || !(bytes instanceof Uint8Array) || bytes.length < 100) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== Detour.DT_NAVMESH_MAGIC ||
        view.getUint32(4, true) !== Detour.DT_NAVMESH_VERSION) return false;
    const data = new UnsignedCharArray();
    data.copy(bytes);
    const { tileRef, status } = navMesh.addTile(data, 0, 0);
    if (statusFailed(status)) {
      data.destroy();
      return false;
    }
    owned.set(tileRef, data);
    refresh();
    return true;
  }

  return {
    api: { removeTile, addTile },
    dispose() {
      closed = true;
      for (const data of owned.values()) data.destroy();
      owned.clear();
    }
  };
}
