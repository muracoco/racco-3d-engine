// Optional, for small sets of finite, world-space lights. The caller supplies
// a bounded candidate list, strongest first (stable ID breaks ties). Use an
// XZ grid only when it wins over the short uniform loop. No texture bindings.
export function createLocalLights(T, N, { tileSize = 32, compact = 10 } = {}) {
  const side = 8, limit = 64, perCell = 32, stride = 9;
  const vectors = n => Array.from({length:n}, () => new T.Vector4(0,0,0,0));
  const position = vectors(limit), color = vectors(limit), indices = vectors(side*side*stride);
  const positions = N.uniformArray(position, 'vec4'), colors = N.uniformArray(color, 'vec4');
  const tiles = N.uniformArray(indices, 'vec4'), origin = N.uniform(new T.Vector2());
  const count = N.uniform(0, 'int');
  const size = new Uint8Array(side*side);
  const stats = {count:0, tiled:false, dropped:0, overflow:0};
  const tile = x => Math.floor(x / tileSize);
  function update(eye, candidates) {
    const n = count.value = stats.count = Math.min(limit, candidates.length);
    stats.tiled = n > compact;
    stats.dropped = candidates.length - n;
    stats.overflow = 0;
    if (stats.tiled) {
      size.fill(0);
      origin.value.set((tile(eye.x)-side/2)*tileSize,(tile(eye.z)-side/2)*tileSize);
    }
    for (let i=0; i<n; i++) {
      const {position:p, radius:r, color:c, intensity:k, kind} = candidates[i];
      position[i].set(p.x,p.y,p.z,r);
      color[i].set(c.r*k,c.g*k,c.b*k,kind);
      if (!stats.tiled) continue;
      const x = p.x-origin.value.x, z = p.z-origin.value.y;
      const right = Math.min(side-1,tile(x+r)), last = Math.min(side-1,tile(z+r));
      for (let v=Math.max(0,tile(z-r)); v<=last; v++) {
        for (let u=Math.max(0,tile(x-r)); u<=right; u++) {
          const j = v*side+u, slot = size[j];
          if (slot===perCell) { stats.overflow++; continue; }
          indices[j*stride+1+(slot>>2)].setComponent(slot&3,i);
          size[j]++;
        }
      }
    }
    if (stats.tiled) for (let j=0; j<size.length; j++) indices[j*stride].x=size[j];
  }

  // The same function feeds forward shading and phase-free volume lighting.
  // Use explicit levels or gradients inside the non-uniform callback.
  function at(world, response) {
    return N.Fn(() => {
      const sum=N.vec3(0).toVar();
      N.If(count.greaterThan(0), () => {
        const length=count.toVar(), base=N.int(-1).toVar();
        N.If(count.greaterThan(compact), () => {
          const q=N.ivec2(world.xz.sub(origin).div(tileSize).floor());
          length.assign(0);
          N.If(q.x.min(q.y).greaterThanEqual(0).and(q.x.max(q.y).lessThan(side)), () => {
            base.assign(q.y.mul(side).add(q.x).mul(stride));
            length.assign(N.int(tiles.element(base).x));
          });
        });
        N.Loop({ start:N.int(0),end:length,type:'int',condition:'<' }, ({i}) => {
          const index=N.int(i).toVar();
          N.If(base.greaterThanEqual(0), () => {
            const row=tiles.element(base.add(1).add(i.div(N.int(4))));
            index.assign(N.int(row.element(i.mod(N.int(4)))));
          });
          const a=positions.element(index);
          const delta=a.xyz.sub(world), d2=delta.dot(delta);
          N.If(d2.lessThan(a.w.mul(a.w)), () => {
            const d=d2.max(.0004).sqrt(), c=colors.element(index);
            const falloff=d.smoothstep(a.w.mul(.55),a.w).oneMinus().div(d2.mul(.028).add(1));
            sum.addAssign(response(c.rgb.mul(falloff),delta.div(d),c.w));
          });
        });
      });
      return sum;
    })();
  }
  return {update, at, stats};
}
