// One immutable execution order per owner/generation. External attachments
// (including ping-pong histories) always stay with their original owner.
// Only scratch images with an identical complete descriptor may alias.
export function createPassPlan(resources, passes, { allocate } = {}) {
  const table = new Map(), pool = [], bindings = Object.create(null);
  for (const [name, resource] of Object.entries(resources)) {
    const { format, size, usage, alpha, lifetime = 'external' } = resource;
    if (!format || !size || !usage || !alpha || !['external','history','scratch'].includes(lifetime))
      throw new TypeError('Incomplete attachment: ' + name);
    table.set(name, { resource, lifetime, first: Infinity, last: -1, written: false });
    bindings[name] = resource.target;
  }
  const commands = passes.map(({ name, reads = [], writes = [], run }, index) => {
    if (!name || typeof run !== 'function') throw new TypeError('Invalid pass at ' + index);
    for (const key of [...reads, ...writes]) {
      const entry = table.get(key);
      if (!entry) throw new Error(name + ': unknown ' + key);
      if (reads.includes(key) && writes.includes(key)) throw new Error(name + ': feedback on ' + key);
      if (reads.includes(key) && entry.lifetime === 'scratch' && !entry.written)
        throw new Error(name + ': uninitialized ' + key);
      entry.first = Math.min(entry.first, index);
      entry.last = index;
      if (writes.includes(key)) entry.written = true;
    }
    return { name, reads: [...reads], writes: [...writes], run };
  });
  let closed = false;
  function dispose() {
    if (closed) return;
    closed = true;
    for (const { target } of pool) target.dispose();
    pool.length = 0;
  }
  try {
    const scratch = [...table].filter(([, v]) => v.lifetime === 'scratch' && v.last >= 0);
    for (const [name, { resource, first, last }] of scratch.sort((a,b) => a[1].first - b[1].first)) {
      if (!allocate || resource.target || !Array.isArray(resource.size) ||
          !resource.size.every(n => Number.isInteger(n) && n > 0)) throw new Error('Invalid scratch: ' + name);
      // Exact match, including sample count, mips, view formats and any
      // application-specific constraints. Pool is local to this plan.
      const key = JSON.stringify(resource);
      let slot = pool.find(s => s.key === key && s.last < first);
      if (!slot) {
        slot = { key, target: allocate(resource) };
        pool.push(slot);
      }
      slot.last = last;
      bindings[name] = slot.target;
    }
  } catch (error) { dispose(); throw error; }
  return {
    run(trace) {
      if (closed) throw new Error('Disposed pass plan');
      for (let i = 0; i < commands.length; i++) {
        const pass = commands[i];
        trace?.pass(pass.name);
        pass.run(bindings);
      }
    },
    describe() {
      const attachments = {};
      for (const [key, { resource, lifetime, first, last }] of table) {
        const { target, ...spec } = resource;
        attachments[key] = { ...spec, lifetime, first, last };
      }
      return { passes: commands.map(({ name, reads, writes }) => ({ name, reads, writes })),
        attachments, scratch: pool.length };
    },
    dispose
  };
}
