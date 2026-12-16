// Named geometry templates, for self-contained geometry-only assets. The
// caller supplies a decoder, metadata schema, and materials for visible parts.
// A preload publishes all meshes together. A rejected request is retryable.
export function createMeshLibrary({ name, url, parse, compression, describe = () => null }) {
  let entries, pending;

  async function load(request) {
    const response = await request(url);
    if (!response.ok) throw Error(name + " HTTP " + response.status);
    const bytes = compression
      ? await new Response(response.body.pipeThrough(new DecompressionStream(compression))).arrayBuffer()
      : await response.arrayBuffer();
    const root = await parse(bytes);
    const next = new Map(), materials = new Set();
    try {
      root.traverse(mesh => {
        if (!mesh.isMesh) return;
        if (Array.isArray(mesh.material)) {
          for (const material of mesh.material) materials.add(material);
        } else materials.add(mesh.material);
        if (!mesh.geometry || next.has(mesh.name)) throw Error("Invalid " + name + " / " + mesh.name);
        next.set(mesh.name, { geometry: mesh.geometry, metadata: describe(mesh) });
      });
      if (!next.size) throw Error("Empty mesh library " + name);
      entries = next;
    } finally {
      for (const material of materials) material?.dispose();
    }
  }

  function get(id) {
    const entry = entries?.get(id);
    if (!entry) throw Error("Missing mesh " + name + "/" + id);
    return entry;
  }

  return {
    preload(request = fetch) {
      return pending ??= load(request).catch(error => { pending = null; throw error; });
    },
    geometry: id => get(id).geometry.clone(),
    // Reset one packed stream without cloning the other attributes or index.
    copyAttribute(id, key, destination) {
      const source = get(id).geometry.attributes[key];
      if (!source || source.isInterleavedBufferAttribute || destination.isInterleavedBufferAttribute ||
          source.itemSize !== destination.itemSize || source.count !== destination.count ||
          source.normalized !== destination.normalized || source.array.constructor !== destination.array.constructor) {
        throw Error("Incompatible attribute " + name + "/" + id + "/" + key);
      }
      destination.copyArray(source.array);
    },
    metadata: id => get(id).metadata
  };
}

// For immutable, non-morphing geometry disposed as a group. Keep independent
// object IDs, draw ranges and bounds. Share just the finished attribute and
// index data. Each owner creates its own lookup and supplies the full recipe key.
export function createStaticGeometryCache(THREE) {
  const entries = new Map();
  return (key, build) => {
    const source = entries.get(key);
    if (!source) {
      const geometry = build();
      if (Object.keys(geometry.morphAttributes).length) throw Error("Expected static geometry");
      entries.set(key, geometry);
      return geometry;
    }
    const copy = new THREE.BufferGeometry();
    copy.name = source.name;
    copy.userData = { ...source.userData };
    copy.setIndex(source.index);
    for (const name in source.attributes) copy.setAttribute(name, source.attributes[name]);
    for (const group of source.groups) copy.addGroup(group.start, group.count, group.materialIndex);
    copy.setDrawRange(source.drawRange.start, source.drawRange.count);
    if (source.boundingBox) copy.boundingBox = source.boundingBox.clone();
    if (source.boundingSphere) copy.boundingSphere = source.boundingSphere.clone();
    return copy;
  };
}

// Finalize unit normals on render-only geometry after all transformations.
// WebGPU requires a four-byte stride. Keep three components for Three.js
// and let both backends normalize the signed shorts in the vertex fetch.
export function packStaticNormals(THREE, geometry) {
  const normal = geometry.attributes.normal;
  if (normal?.itemSize !== 3 || !(normal.array instanceof Float32Array) || normal.isInterleavedBufferAttribute) return;
  const packed = new Int16Array(normal.count * 4);
  for (let i = 0; i < normal.count; i++) {
    packed[i * 4] = Math.round(normal.array[i * 3] * 32767);
    packed[i * 4 + 1] = Math.round(normal.array[i * 3 + 1] * 32767);
    packed[i * 4 + 2] = Math.round(normal.array[i * 3 + 2] * 32767);
  }
  const buffer = new THREE.InterleavedBuffer(packed, 4);
  geometry.setAttribute("normal", new THREE.InterleavedBufferAttribute(buffer, 3, 0, true));
}

// A static batch is a prefix of complete sections in index order. Trim only
// its invisible ends so it still needs one draw and no new index uploads.
// The caller owns the scratch box and result, including across multiple views.
export function visibleIndexRange(sections, count, frustum, world, box, out) {
  out.start = 0;
  out.count = count;
  let first = 0, last = sections.length - 1;
  while (last >= 0 && sections[last].end > count) last--;
  if (last < 0 || sections[last].end !== count) return;
  while (first <= last && !frustum.intersectsBox(box.copy(sections[first].box).applyMatrix4(world))) first++;
  if (first > last) {
    out.count = 0;
    return;
  }
  while (last > first && !frustum.intersectsBox(box.copy(sections[last].box).applyMatrix4(world))) last--;
  out.start = first === 0 ? 0 : sections[first - 1].end;
  out.count = sections[last].end - out.start;
}
