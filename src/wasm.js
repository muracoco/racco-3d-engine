// Buffering also supports octet-stream static hosts. The host supplies URLs,
// imports, version policy and any application-specific self-test.
export async function instantiateWasm(url, { fetcher = fetch, imports = {}, abi } = {}) {
  const response = await fetcher(url);
  if (!response.ok) throw Error("HTTP " + response.status);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  const api = instance.exports;
  if (abi != null && api.abi?.() !== abi) throw Error("engine ABI mismatch");
  return api;
}

export function createWasmStats() {
  return { backend: "js", status: "idle", calls: {}, fallbacks: {}, checks: 0, mismatches: 0 };
}

// One bridge per fixed-memory module. A trap disables only this instance.
// null means no result was committed. Recompute from the caller's input.
export function createWasmBridge(api, { stats = createWasmStats(), compare = false, tolerance = 1e-6 } = {}) {
  const counters = stats;
  const keys = new WeakMap();
  let serial = 0;
  const view = (address, size) => new Float64Array(api.memory.buffer, address(), size);
  counters.backend = "wasm";
  counters.status = "ready";
  // Stable per instance. The caller can pair this ID with a pool generation.
  function key(obj) {
    let id=keys.get(obj);
    if (!id) { id=++serial; keys.set(obj,id); }
    return id;
  }
  function fallback(reason) {
    const total=counters.fallbacks;
    total[reason]=(total[reason]??0)+1;
    return null;
  }
  function call(name,...args) {
    if (counters.backend!=="wasm") return null;
    try {
      const result=api[name](...args);
      counters.calls[name]=(counters.calls[name]??0)+1;
      return result ?? true;
    } catch (e) {
      // The arena is a draft. Commits, audiovisual effects, and save writes
      // are outside this catch; never replay a partially delivered command.
      counters.backend="js";
      counters.status=name+" "+e.message;
      return fallback(counters.status);
    }
  }
  function verify(label,native,reference) {
    if (compare) {
      counters.checks++;
      if (native!==reference && !(typeof native==="number" && Math.abs(native-reference)<=tolerance)) {
        counters.mismatches++;
        counters.firstMismatch??={label,native,reference};
        return reference;
      }
    }
    return native;
  }
  return { api, stats, call, key, view, fallback, verify };
}
