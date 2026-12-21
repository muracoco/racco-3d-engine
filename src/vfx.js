import { AdditiveBlending, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh,
  LinearFilter, Matrix4, MeshBasicMaterial, NormalBlending, PlaneGeometry, Quaternion,
  SRGBColorSpace, TextureLoader, Vector3 } from "three";
import { updateInstancePrefix } from "./instance-updates.js";

// TsubuNova Atlas.json stores midpoint times and gutter-free top-left UVs.
// Grid sheets use the same playback table, including partially filled last rows.
function timeline(sheet, flipY) {
  const { cells, cols, rows, fps, start = 0 } = sheet;
  const count = cells?.length ?? sheet.frames ?? cols * rows;
  const interval = sheet.secondsPerFrame ?? 1 / fps;
  const duration = cells && sheet.end != null ? sheet.end - start : count * interval;
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(duration) || duration <= 0 ||
      (!cells && (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || count > cols * rows)))
    throw RangeError("Invalid flipbook dimensions or timing");
  const rects = new Float32Array(count * 4), ends = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const x = i % cols, y = Math.floor(i / cols);
    const [u, v, right, bottom] = cells ? cells[i].uv :
      [x/cols, y/rows, (x+1)/cols, (y+1)/rows];
    if (!(0 <= u && u < right && right <= 1 && 0 <= v && v < bottom && bottom <= 1))
      throw RangeError("Invalid flipbook cell");
    rects.set([u, flipY ? 1-bottom : bottom, right-u, flipY ? bottom-v : v-bottom], i*4);
    ends[i] = i === count-1 ? duration : cells ?
      (cells[i].time + cells[i+1].time)/2 - start : (i+1)*interval;
    if (!(ends[i] > (i ? ends[i-1] : 0) && ends[i] <= duration)) throw RangeError("Invalid sample time");
  }
  return { rects, ends, duration };
}

async function spriteMaterial(renderer, atlas, blend) {
  const options = { transparent: true, depthWrite: false, toneMapped: false,
    blending: blend === "additive" ? AdditiveBlending : NormalBlending };
  if (renderer.isWebGPURenderer) {
    const { MeshBasicNodeMaterial, TSL } = await import("three/webgpu");
    const material = new MeshBasicNodeMaterial(options);
    const rect = TSL.attribute("spriteRect", "vec4");
    const coord = rect.xy.add(TSL.uv().mul(rect.zw));
    material.colorNode = TSL.texture(atlas, coord).mul(TSL.attribute("spriteTint", "vec4"));
    return material;
  }
  const material = new MeshBasicMaterial({ ...options, map: atlas });
  material.onBeforeCompile = shader => {
    shader.vertexShader = "attribute vec4 spriteRect, spriteTint; varying vec4 vTint;\n" +
      shader.vertexShader.replace("#include <uv_vertex>",
        "#include <uv_vertex>\nvMapUv = spriteRect.xy + uv * spriteRect.zw; vTint = spriteTint;");
    shader.fragmentShader = "varying vec4 vTint;\n" + shader.fragmentShader.replace(
      "#include <map_fragment>", "#include <map_fragment>\ndiffuseColor *= vTint;");
  };
  return material;
}

// Borrow the supplied atlas. One draw call per pool/blend mode. Positions are
// world-space with the pool attached to an identity parent.
export async function createFlipbook(renderer, atlas, sheet, {
  capacity = 64, blend = "normal", loop = sheet.loop ?? false, fadeIn = 0, fadeOut = 0
} = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw RangeError("Invalid pool capacity");
  const { rects, ends, duration } = timeline(sheet, atlas.flipY);
  const material = await spriteMaterial(renderer, atlas, blend);
  const geometry = new PlaneGeometry(1, 1);
  const stream = () => new InstancedBufferAttribute(new Float32Array(capacity*4), 4).setUsage(DynamicDrawUsage);
  const rect = stream(), tint = stream();
  geometry.setAttribute("spriteRect", rect);
  geometry.setAttribute("spriteTint", tint);
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  const slots = Array.from({ length: capacity }, () => ({
    position: new Vector3(), color: new Color(), id: 0, time: 0, frame: 0
  }));
  const rotation = new Quaternion(), matrix = new Matrix4(), scale = new Vector3();
  let active = 0, sequence = 0, disposed = false;
  function play({ x = 0, y = 0, z = 0, color = 0xffffff, emission = 1, scale = 1,
    loop: repeat = loop, fadeIn: enter = fadeIn, fadeOut: exit = fadeOut } = {}) {
    if (disposed || active === capacity) return 0;
    const slot = slots[active++];
    slot.position.set(x,y,z);
    slot.color.set(color).multiplyScalar(emission);
    slot.scale = scale;
    slot.loop = repeat;
    slot.enter = enter;
    slot.exit = exit;
    slot.time = slot.frame = 0;
    return slot.id = ++sequence;
  }
  function retire(i) {
    const old = slots[i];
    slots[i] = slots[--active];
    slots[active] = old;
  }
  function stop(id) {
    for (let i=0; i<active; i++) if (slots[i].id === id) {
      retire(i);
      return true;
    }
    return false;
  }
  function update(dt, camera) {
    if (disposed || !Number.isFinite(dt) || dt < 0) return;
    camera.getWorldQuaternion(rotation);
    for (let i=0; i<active;) {
      const slot = slots[i];
      slot.time += dt;
      if (slot.time >= duration) {
        if (!slot.loop) { retire(i); continue; }
        slot.time %= duration;
        slot.frame = 0;
      }
      while (slot.time >= ends[slot.frame]) slot.frame++;
      const k = slot.frame * 4;
      rect.setXYZW(i, rects[k], rects[k+1], rects[k+2], rects[k+3]);
      const alpha = Math.min(1, slot.enter > 0 ? slot.time/slot.enter : 1,
        slot.exit > 0 ? (duration-slot.time)/slot.exit : 1);
      tint.setXYZW(i, slot.color.r, slot.color.g, slot.color.b, alpha);
      matrix.compose(slot.position, rotation, scale.setScalar(slot.scale));
      mesh.setMatrixAt(i++, matrix);
    }
    mesh.count = active;
    updateInstancePrefix(mesh.instanceMatrix, active);
    updateInstancePrefix(rect, active);
    updateInstancePrefix(tint, active);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    mesh.count = active = 0;
    mesh.removeFromParent();
    mesh.dispose();
    geometry.dispose();
    material.dispose();
  }
  return { mesh, play, stop, update, dispose };
}

// A loader-created pool owns its atlas. Override image to use a local KTX2
// conversion without changing the exporter JSON.
export async function loadFlipbook(renderer, url, { grid, image, basisPath, ...options } = {}) {
  const base = new URL(url, document.baseURI);
  let sheet = grid;
  if (!sheet) {
    const response = await fetch(base);
    if (!response.ok) throw Error("Atlas HTTP " + response.status);
    sheet = await response.json();
    if (sheet.version !== 1 || !Array.isArray(sheet.cells) || !sheet.image)
      throw Error("Expected TsubuNova Atlas.json v1");
  }
  const src = new URL(image ?? (grid ? base : sheet.image), base);
  if (src.origin !== location.origin) throw Error("Use a local sprite sheet");
  let atlas;
  if (/\.ktx2$/i.test(src.pathname)) {
    const { createAssetLoader } = await import("./mesh-library.js");
    const loader = await createAssetLoader(renderer, { basisPath });
    try { atlas = await loader.loadKTX2(src.href); }
    finally { loader.dispose(); }
  } else {
    atlas = await new TextureLoader().loadAsync(src.href);
  }
  atlas.colorSpace = SRGBColorSpace;
  atlas.generateMipmaps = false;
  atlas.minFilter = LinearFilter;
  atlas.needsUpdate = true;
  try {
    const pool = await createFlipbook(renderer, atlas, sheet, options);
    return { ...pool, atlas, dispose() {
      if (!atlas) return;
      pool.dispose();
      atlas.dispose();
      atlas = null;
    } };
  } catch (error) {
    atlas.dispose();
    throw error;
  }
}
