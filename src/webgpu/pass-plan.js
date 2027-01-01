// One immutable execution order per owner/generation. External attachments
// (including ping-pong histories) always stay with their original owner.
// Scratch images are allocated here. A transient is a fully overwritten
// image supplied by a caller that also manages resizing and disposal.
export function createPassPlan(resources, passes, { allocate, outputs } = {}) {
  const table = new Map(), pool = [], bindings = Object.create(null);
  for (const [name, resource] of Object.entries(resources)) {
    const { format, size, usage, alpha, lifetime = 'external' } = resource;
    if (!format || !size || !usage || !alpha || !['external','history','scratch','transient'].includes(lifetime))
      throw new TypeError('Incomplete attachment: ' + name);
    table.set(name, { resource, lifetime, first: Infinity, last: -1, written: false });
    bindings[name] = resource.target;
  }
  // With no declared sinks preserve legacy execution, including callbacks
  // with implicit side effects. Validate even dead branches before pruning.
  for (const [i, pass] of passes.entries()) {
    if (!pass.name || typeof pass.run !== 'function') throw new TypeError('Invalid pass at ' + i);
    const { reads = [], writes = [] } = pass;
    for (const key of [...reads, ...writes]) {
      if (!table.has(key)) throw Error(pass.name + ': unknown ' + key);
      if (reads.includes(key) && writes.includes(key)) throw Error(pass.name + ': feedback on ' + key);
    }
  }
  const needed = new Set(outputs);
  for (const key of needed) if (!table.has(key)) throw Error('Unknown output: ' + key);
  const live = [];
  for (let i = passes.length - 1; i >= 0; i--) {
    const pass = passes[i], { reads = [], writes = [] } = pass;
    if (outputs && !pass.retain && !writes.some(key =>
        needed.has(key) || table.get(key).lifetime === 'history')) continue;
    for (const key of writes) needed.delete(key);
    for (const key of reads) needed.add(key);
    live.push(pass);
  }
  for (const key of needed) if (['transient','scratch'].includes(table.get(key).lifetime))
    throw Error('uninitialized output: ' + key);
  const commands = live.reverse().map(({ name, reads = [], writes = [], run }, index) => {
    for (const key of [...reads, ...writes]) {
      const entry = table.get(key);
      if (reads.includes(key) && (entry.lifetime === 'scratch' || entry.lifetime === 'transient') && !entry.written)
        throw new Error(name + ': uninitialized ' + key);
      entry.first = Math.min(entry.first, index);
      entry.last = index;
      if (writes.includes(key)) entry.written = true;
    }
    return { name, reads: [...reads], writes: [...writes], run };
  });
  // Validate borrowed transient aliases even when an external binding
  // appears after its temporary sibling. Alpha semantics may change at a
  // full overwrite. Sample count, usage, mips and layout may not.
  const uses = new Map();
  for (const [name, entry] of table) {
    const { target, alpha, lifetime, ...descriptor } = entry.resource;
    if (entry.lifetime === 'transient' && !target) throw new Error('Missing transient: ' + name);
    if (!target) continue;
    const key = JSON.stringify(descriptor);
    const other = uses.get(target) ?? [];
    for (const prior of other) {
      if (entry.lifetime !== 'transient' && prior.lifetime !== 'transient') continue;
      if (entry.lifetime !== prior.lifetime || key !== prior.key ||
          (entry.first <= prior.last && prior.first <= entry.last))
        throw new Error('Unsafe alias: ' + prior.name + ' / ' + name);
    }
    other.push({ name, key, lifetime: entry.lifetime, first: entry.first, last: entry.last });
    uses.set(target, other);
  }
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
      const used = [...table].filter(([name, e]) => e.last >= 0 && bindings[name]);
      const targets = new Set(used.map(([name]) => bindings[name]));
      return { skipped: passes.length - commands.length, logicalTargets: used.length,
        plannedTargets: targets.size, passes: commands.map(({ name, reads, writes }) => ({ name, reads, writes })),
        attachments, scratch: pool.length };
    },
    dispose
  };
}
