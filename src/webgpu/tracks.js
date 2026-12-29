// Two tracks in lateral / longitudinal coordinates. The history lives with
// the moving object. GPU bindings may come and go as quality changes.
// readEdges(point, out) writes four lateral limits: L0, L1, R0, R1.
export function createTrackHistory(T, {
  capacity = 512, samplesPerUnit = 8, maxStep = 3, minRadius = .048, spread = .58,
  readEdges = (point, out) => out.fromArray(point.edges)
} = {}) {
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 4096 ||
      (capacity & (capacity - 1)) || !(samplesPerUnit > 0 && Number.isFinite(samplesPerUnit)) ||
      !(maxStep > 0 && Number.isFinite(maxStep))) throw new RangeError("Invalid track history");
  const rows = Array.from({ length: capacity }, () => new T.Vector4(0, 0, 0, 0));
  const start = new T.Vector4(), finish = new T.Vector4();
  const mask = capacity - 1, empty = -1e6, end = { value: empty };
  function clear() {
    for (const row of rows) row.set(0, 0, 0, 0);
    end.value = empty;
  }
  function stamp(a, b) {
    const from = a.z * samplesPerUnit, to = b.z * samplesPerUnit;
    if (!Number.isSafeInteger(Math.floor(from)) || !Number.isSafeInteger(Math.floor(to)) ||
        to <= from || to - from > maxStep * samplesPerUnit) return;
    if (to < end.value || from - end.value > capacity) clear();
    // Erase old positions across an airborne gap, including on ring wrap.
    if (end.value !== empty) {
      for (let i = end.value + 1; i < Math.ceil(from); i++) rows[i & mask].set(0, 0, 0, 0);
    }
    readEdges(a, start);
    readEdges(b, finish);
    for (let i = Math.max(Math.ceil(from), Math.floor(to) - mask); i <= to; i++) {
      const t = (i - from) / (to - from), row = rows[i & mask];
      for (let k = 0; k <= 2; k += 2) {
        const p = start.getComponent(k), q = start.getComponent(k + 1);
        const x = p + (finish.getComponent(k) - p) * t;
        const y = q + (finish.getComponent(k + 1) - q) * t;
        row.setComponent(k, (x + y) * .5);
        row.setComponent(k + 1, Math.max(minRadius, Math.abs(y - x) * spread));
      }
    }
    end.value = Math.floor(to);
  }
  return { rows, end, samplesPerUnit, clear, stamp };
}

// Create only for a material that samples the track. Returns a TSL function
// mapping vec2(x,z) to compression, roughness delta, cross slope and edge bank.
export function createTrackProfile(N, { rows, end: latest, samplesPerUnit }) {
  const { vec2, vec4, mix } = N;
  const count = rows.length, field = N.uniformArray(rows, "vec4");
  const end = N.uniform(latest.value).onRenderUpdate(() => latest.value);
  return N.Fn(([st])=>{
    const row=st.y.mul(samplesPerUnit),i=row.floor(),result=vec4(0).toVar();
    // Filter before the ring lookup branch. Subpixel banks neutralise
    // the normal first, then lose compaction. Never move a terrain vertex.
    const footprint=N.fwidth(st).toVar();
    N.If(i.lessThan(end).and(i.greaterThan(end.sub(count))),()=>{
      const read=k=>field.element(k.toInt().bitAnd(count - 1));
      const a=read(i),b=read(i.add(1));
      // Never interpolate across the edge of an airborne gap.
      const path=mix(a,b,row.fract());
      const width=path.yw.max(.001),d=vec2(st.x).sub(path.xz).div(width);
      const inside=d.abs().smoothstep(.30,1.08).oneMinus();
      const berm=d.abs().sub(1.23).abs().smoothstep(.02,.62).oneMinus();
      const size=footprint.x.add(footprint.y.mul(b.xz.sub(a.xz).abs()).mul(samplesPerUnit)).div(width);
      const strength=a.yw.min(b.yw).smoothstep(.01,.10).mul(size.smoothstep(.58,1.65).oneMinus());
      const cut=inside.mul(strength),pile=berm.mul(strength);
      const compression=cut.x.add(cut.y).clamp();
      const bank=pile.x.add(pile.y);
      const roughness=bank.mul(.066).sub(compression.mul(.072));
      const slope=d.clamp(-1,1).mul(cut.sub(pile)).mul(size.smoothstep(.22,.88).oneMinus());
      // A local fourth component shares the filtered footprint, not another history.
      result.assign(vec4(compression,roughness,slope.x.add(slope.y),bank.clamp()));
    });
    return result;
  });
}
