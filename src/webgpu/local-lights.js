// Optional, for small sets of finite, world-space lights. The caller supplies
// a bounded candidate list, strongest first (stable ID breaks ties). Use an
// XZ grid only when it wins over the short uniform loop. No texture bindings.
export function createLocalLights(T, N, { tileSize = 32, compact = 10, clustered = false } = {}) {
  const side = 8, limit = 64, perCell = 32, stride = 9;
  const vectors = n => Array.from({length:n}, () => new T.Vector4(0,0,0,0));
  const position = vectors(limit), color = vectors(limit), indices = vectors(side*side*stride);
  const positions = N.uniformArray(position, 'vec4'), colors = N.uniformArray(color, 'vec4');
  const tiles = N.uniformArray(indices, 'vec4'), origin = N.uniform(new T.Vector2());
  const count = N.uniform(0, 'int');
  const size = new Uint8Array(side*side);
  const stats = {count:0, tiled:false, dropped:0, overflow:0};
  // The optional frustum layout reuses all 64 tile rows. Each of four
  // logarithmic depth ranges has a 4x4 projected grid. Use the caller's
  // eye rather than camera translation to support floating world origins.
  const axes = clustered && N.uniform(new T.Matrix3());
  const lens = clustered && N.uniform(new T.Vector4());
  const anchor = clustered && N.uniform(new T.Vector3());
  const point = clustered && new T.Vector3();
  const far = Math.max(2, tileSize*4), depthScale = 4/Math.log2(far);
  const slice = z => Math.min(3, Math.floor(Math.log2(Math.max(1,z))*depthScale));
  function append(j,i) {
    const slot = size[j];
    if (slot >= perCell) {
      stats.overflow++;
      size[j] = perCell+1;
      return;
    }
    indices[j*stride+1+(slot>>2)].setComponent(slot&3,i);
    size[j]++;
  }
  function project(p,r,i) {
    point.copy(p).sub(anchor.value).applyMatrix3(axes.value);
    const depth = -point.z;
    r += .001; // conservative against f32 rounding on cluster boundaries
    if (depth+r <= 0 || depth-r >= far) return;
    const lo = Math.max(.0001,depth-r), hi = depth+r, f = lens.value;
    const edge = (x,k,b,lower) =>
      Math.floor(2*(1-b+k*x/((x<0) === lower ? lo : hi)));
    const x0 = Math.max(0,edge(point.x-r,f.x,f.z,true));
    const x1 = Math.min(3,edge(point.x+r,f.x,f.z,false));
    const y0 = Math.max(0,edge(point.y-r,f.y,f.w,true));
    const y1 = Math.min(3,edge(point.y+r,f.y,f.w,false));
    for (let z=slice(lo); z<=slice(hi); z++)
      for (let y=y0; y<=y1; y++)
        for (let x=x0; x<=x1; x++) append(16*z+4*y+x,i);
  }
  const tile = x => Math.floor(x / tileSize);
  function update(eye, candidates, camera) {
    const n = count.value = stats.count = Math.min(limit, candidates.length);
    stats.tiled = n > compact;
    stats.clustered = stats.tiled && clustered;
    stats.references = 0;
    if (stats.clustered) {
      if (!camera?.isPerspectiveCamera) throw Error("Perspective camera required for clustered lights");
      axes.value.setFromMatrix4(camera.matrixWorldInverse);
      const p = camera.projectionMatrix.elements;
      lens.value.set(p[0],p[5],p[8],p[9]);
      anchor.value.copy(eye);
    }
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
      if (clustered) { project(p,r,i); continue; }
      const x = p.x-origin.value.x, z = p.z-origin.value.y;
      const right = Math.min(side-1,tile(x+r)), last = Math.min(side-1,tile(z+r));
      for (let v=Math.max(0,tile(z-r)); v<=last; v++) {
        for (let u=Math.max(0,tile(x-r)); u<=right; u++) {
          append(v*side+u,i);
        }
      }
    }
    if (stats.tiled) for (let j=0; j<size.length; j++) {
      // Overflow falls back to testing all lights, never truncation.
      indices[j*stride].x = size[j] > perCell ? -1 : size[j];
      stats.references += size[j] > perCell ? n : size[j];
    }
  }

  // The same function feeds forward shading and phase-free volume lighting.
  // Use explicit levels or gradients inside the non-uniform callback.
  function at(world, response) {
    return N.Fn(() => {
      const sum=N.vec3(0).toVar();
      N.If(count.greaterThan(0), () => {
        const length=count.toVar(), base=N.int(-1).toVar();
        N.If(count.greaterThan(compact), () => {
          function select(cell) {
            const start = cell.mul(stride);
            const n = N.int(tiles.element(start).x);
            N.If(n.greaterThanEqual(0), () => {
              base.assign(start);
              length.assign(n);
            });
          }
          if (clustered) {
            const v = axes.mul(world.sub(anchor));
            const z = v.z.negate();
            const q = N.ivec2(v.xy.mul(lens.xy).div(z.max(.0001)).sub(lens.zw).add(1).mul(2).floor());
            // Transparent and volumetric callers may also evaluate points
            // off screen. Keep the full loop outside the projection.
            N.If(z.greaterThan(.0001).and(z.lessThan(far)).and(q.x.min(q.y).greaterThanEqual(0))
              .and(q.x.max(q.y).lessThan(4)), () => {
              const layer = N.int(z.max(1).log2().mul(depthScale).floor().min(3));
              select(layer.mul(16).add(q.y.mul(4)).add(q.x));
            });
          } else {
            const q=N.ivec2(world.xz.sub(origin).div(tileSize).floor());
            N.If(q.x.min(q.y).greaterThanEqual(0).and(q.x.max(q.y).lessThan(side)), () => {
              select(q.y.mul(side).add(q.x));
            });
          }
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
