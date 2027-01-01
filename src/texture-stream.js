// KTX2 level index: largest image first, payloads smallest image first.
// Only split independent UASTC+Zstd 2D levels. Leave DFD/KVD in place so
// the preview itself is a valid KTX2 understood by the existing transcoder.
const magic = [171,75,84,88,32,50,48,187,13,10,26,10];
function header(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 104 || !magic.every((v,i) => bytes[i] === v))
    throw Error("Invalid KTX2 header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const get = offset => view.getUint32(offset, true);
  const levels = get(40), width = get(20), height = get(24);
  if (get(12) || get(28) || get(32) || get(36) !== 1 || get(44) !== 2 ||
      !width || !height || !levels || levels > 32 || get(48) < 80 + 24 * levels)
    throw Error("Unsupported KTX2 layout");
  return { view, levels, width, height };
}

export function splitMipChain(bytes, edge = 512) {
  const { view, levels, width, height } = header(bytes);
  if (!Number.isInteger(edge) || edge < 1) throw RangeError("Invalid preview edge");
  const skip = Math.min(levels - 1, Math.ceil(Math.log2(Math.max(width,height) / edge)));
  if (skip < 1) return null;
  let end = bytes.length, split;
  for (let i = 0; i < levels; i++) {
    const at = 80 + i * 24;
    const offset = Number(view.getBigUint64(at,true)), length = Number(view.getBigUint64(at+8,true));
    if (!length || offset < view.getUint32(48,true) + view.getUint32(52,true) || offset + length > end)
      throw Error("Invalid KTX2 level extent");
    if (i === skip - 1) split = offset;
    end = offset;
  }
  const prefix = 80 + levels * 24;
  const preview = new Uint8Array(bytes.subarray(0,split));
  preview.copyWithin(80, 80 + skip * 24, prefix);
  preview.fill(0, prefix - skip * 24, prefix);
  const small = new DataView(preview.buffer);
  small.setUint32(20, Math.max(1,width >>> skip), true);
  small.setUint32(24, Math.max(1,height >>> skip), true);
  small.setUint32(40, levels - skip, true);
  const detail = new Uint8Array(prefix + bytes.length - split);
  detail.set(bytes.subarray(0,prefix));
  detail.set(bytes.subarray(split),prefix);
  return {preview, detail, width, height, levels, skip};
}

export function joinMipChain(preview, detail) {
  const small = header(preview), full = header(detail);
  const skip = full.levels - small.levels;
  const prefix = 80 + full.levels * 24;
  if (skip <= 0 || prefix > preview.length || prefix >= detail.length ||
      small.width !== Math.max(1,full.width >>> skip) || small.height !== Math.max(1,full.height >>> skip) ||
      Number(full.view.getBigUint64(80 + (skip-1)*24,true)) !== preview.length ||
      !detail.subarray(80+skip*24,prefix).every((v,i) => preview[80+i] === v))
    throw Error("Mismatched KTX2 parts");
  const bytes = new Uint8Array(preview.length + detail.length - prefix);
  bytes.set(preview);
  bytes.set(detail.subarray(0,prefix));
  bytes.set(detail.subarray(prefix),preview.length);
  return bytes;
}

// One per transcode pool. Keep network, decode and the frame-boundary
// promotion in the same slot. Never keep more than one full chain waiting.
// The supplied decoder can transfer its input buffer to a worker.
export function createTextureStream({
  base, decode, current, fetcher = fetch, frame = requestAnimationFrame,
  cancelFrame = cancelAnimationFrame, budget, concurrency = 3, timeout = 15000
}) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw RangeError("Invalid texture concurrency");
  const controller = new AbortController(), {signal} = controller;
  const work = [], idle = [];
  let index, active = 0, refining = false;
  const stats = { previews:0, upgrades:0, failed:0, bytes:0 };
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Stale texture device", "AbortError");
  };
  function pump() {
    while (active < concurrency && work.length && (!refining || !work[0].high)) {
      const task = work.shift();
      active++;
      if (task.high) refining = true;
      Promise.resolve().then(check).then(task.run).then(task.resolve,task.reject).finally(() => {
        active--;
        if (task.high) refining = false;
        pump();
      });
    }
    if (!active && !work.length) for (const done of idle.splice(0)) done();
  }
  function schedule(run, priority, high) {
    return new Promise((resolve,reject) => {
      work.push({run,priority,high,resolve,reject});
      work.sort((a,b) => Number(a.high)-Number(b.high) || b.priority-a.priority);
      pump();
    });
  }
  async function read(name, length, priority) {
    check();
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener("abort",abort,{once:true});
    const timer = setTimeout(abort, timeout);
    try {
      const response = await fetcher(base + name,{signal:request.signal,priority});
      if (!response.ok) throw Error("Texture HTTP " + response.status);
      if (length === undefined) return await response.json();
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== length) throw Error("Truncated texture");
      stats.bytes += length;
      return bytes;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort",abort);
    }
  }
  async function parse(bytes) {
    check();
    const result = await decode(bytes.buffer);
    try { check(); return result; }
    catch (error) { result.dispose(); throw error; }
  }
  function promote(texture, full, remove, priority) {
    return new Promise((resolve,reject) => {
      const abort = () => { cancelFrame(id); reject(signal.reason); };
      const id = frame(() => {
        signal.removeEventListener("abort",abort);
        try {
          check();
          if (!remove() || full.format !== texture.format || full.type !== texture.type) return resolve();
          // The WebGPU backend cannot resize a sampled texture in place.
          // Retire its old allocation but keep identity, sampler, colour
          // space and every existing material/TSL reference.
          const previewEdge = Math.max(texture.image.width,texture.image.height);
          texture.dispose();
          texture.image = full.image;
          texture.mipmaps = full.mipmaps;
          texture.needsUpdate = true;
          if (budget) {
            budget.track(texture, priority, previewEdge);
            stats.residency = budget.commit();
          }
          stats.upgrades++;
          resolve();
        } catch (error) { reject(error); }
      });
      signal.addEventListener("abort",abort,{once:true});
    });
  }
  function load(key, priority = 0) {
    return schedule(async () => {
      index ??= read("levels.json",undefined,"high");
      let row;
      try { row = (await index)[key]; }
      catch (error) { index = undefined; throw error; }
      if (!row || !/^[\w.-]+$/.test(row.base) || !Number.isSafeInteger(row.low) || !Number.isSafeInteger(row.high)) throw Error("No texture levels");
      const low = await read(row.base+".low.ktx2", row.low, "high");
      const texture = await parse(low.slice());
      stats.previews++;
      let alive = true;
      const cancel = () => { alive = false; };
      texture.addEventListener("dispose",cancel);
      const remove = () => { texture.removeEventListener("dispose",cancel); return alive; };
      schedule(async () => {
        if (!alive) return;
        let high;
        try { high = await read(row.base+".high.bin",row.high,"low"); }
        catch (error) {
          if (!alive || signal.aborted) throw error;
          high = await read(row.base+".high.bin",row.high,"low");
        }
        if (!alive) return;
        const full = await parse(joinMipChain(low,high));
        try {
          if (alive) await promote(texture,full,remove,priority);
        } finally { full.dispose(); }
      },priority,true).catch(() => { if (!signal.aborted && alive) stats.failed++; }).finally(remove);
      return texture;
    },priority,false);
  }
  return {
    load, stats,
    drain() { return active || work.length ? new Promise(done => idle.push(done)) : Promise.resolve(); },
    dispose() {
      controller.abort();
      for (const job of work.splice(0)) job.reject(signal.reason);
    }
  };
}

// Budget only the decoded mip payload, not browser allocations or padding.
// Base levels remain available to all live materials. Keep full CPU chains
// for instant promotion on a later view; remove the entry on texture disposal.
export function createMipBudget(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw RangeError('Invalid mip budget');
  const entries = new Map();
  let tick = 0, closed = false;
  function track(texture, priority = 0, minimum = 1) {
    if (closed || entries.has(texture)) throw Error('Invalid texture lease');
    const levels = texture.mipmaps;
    if (!levels?.length || levels.some(m => !m.data?.byteLength || !m.width || !m.height))
      throw TypeError('Expected decoded mip data');
    const remove = () => {
      texture.removeEventListener('dispose', remove);
      entries.delete(texture);
    };
    const sizes = levels.map(m => m.data.byteLength);
    const floor = levels.findIndex(m => Math.max(m.width,m.height) <= minimum);
    entries.set(texture, { floor:floor < 0 ? levels.length-1 : floor, texture, levels, image:texture.image, sizes, remove,
      priority, last:++tick, pixels:Infinity, first:0 });
    texture.addEventListener('dispose', remove);
  }
  function touch(texture, pixels, priority = 0, ahead = 0) {
    const row = entries.get(texture);
    if (!row) return false;
    if (![pixels,priority,ahead].every(Number.isFinite)) throw RangeError('Invalid mip demand');
    row.last = ++tick;
    row.priority = priority;
    row.pixels = Math.max(1,pixels + Math.max(0,ahead));
    return true;
  }
  function commit() {
    const rows = [...entries.values()].sort((a,b) => b.priority-a.priority || b.last-a.last);
    let used = 0, changes = 0;
    for (const row of rows) {
      row.next = row.floor;
      for (let i = row.next; i < row.sizes.length; i++) used += row.sizes[i];
    }
    for (const row of rows) {
      while (row.next > 0) {
        const m = row.levels[row.next], cost = row.sizes[row.next - 1];
        if (Math.max(m.width,m.height) >= row.pixels || used + cost > bytes) break;
        used += cost;
        row.next--;
      }
    }
    // Retire larger allocations first, at a frame boundary only.
    for (const demoting of [true,false]) for (const row of rows) {
      const { texture, first, next, image, levels, remove } = row;
      if (next === first || (next > first) !== demoting) continue;
      texture.removeEventListener('dispose', remove);
      texture.dispose();
      texture.image = next ? { ...image, width:levels[next].width, height:levels[next].height } : image;
      texture.mipmaps = levels.slice(next);
      texture.needsUpdate = true;
      texture.addEventListener('dispose', remove);
      row.first = next;
      changes++;
    }
    return { used, changes, count:rows.length, overBudget:Math.max(0,used-bytes) };
  }
  return { track, touch, commit, dispose() {
    closed = true;
    for (const row of entries.values()) row.remove();
  } };
}
