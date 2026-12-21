import { DynamicDrawUsage, InstancedBufferGeometry, InstancedInterleavedBuffer,
  InterleavedBufferAttribute, Mesh, MeshStandardNodeMaterial } from "three/webgpu";
import { Fn, attribute, cross, normalLocal, positionLocal, uintBitsToFloat,
  unpackSnorm2x16, vec4 } from "three/tsl";

// Use uint attributes so the packed quaternion bits never pass through a
// floating-point vertex conversion. The shadow pass reuses positionNode.
const transform = Fn(() => {
  const a = attribute("trsA", "uvec4"), b = attribute("trsB", "uvec4");
  const position = uintBitsToFloat(a.xyz);
  const q = vec4(unpackSnorm2x16(a.w), unpackSnorm2x16(b.x)).normalize().toVar();
  const scale = uintBitsToFloat(b.yzw).toVar();
  const rotate = v => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
  const inverse = scale.sign().div(scale.abs().max(1e-8));
  normalLocal.assign(rotate(normalLocal.mul(inverse)).normalize());
  return position.add(rotate(positionLocal.mul(scale)));
});

export function trsView(core, batch) {
  const count = core.render_capacity(batch);
  if (!core.render_trs || !count) throw TypeError("Expected a live packed batch");
  return new Uint32Array(core.memory.buffer, core.render_trs(batch), count * 8);
}

// Supply a fixed view into Wasm or use a capacity for Worker snapshots.
export function createTRSBatch(source, materialOptions, storage) {
  const words = storage instanceof Uint32Array ? storage : new Uint32Array(storage * 8);
  if (!words.length || words.length % 8) throw RangeError("Expected 32 bytes per instance");
  const stream = new InstancedInterleavedBuffer(words, 8).setUsage(DynamicDrawUsage);
  const geometry = new InstancedBufferGeometry().copy(source);
  geometry.setAttribute("trsA", new InterleavedBufferAttribute(stream, 4, 0));
  geometry.setAttribute("trsB", new InterleavedBufferAttribute(stream, 4, 4));
  geometry.instanceCount = 0;
  const material = new MeshStandardNodeMaterial(materialOptions);
  material.positionNode = transform();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  let disposed = false;
  return {
    mesh,
    sync(count, snapshot) {
      if (disposed) return;
      if (!Number.isInteger(count) || count < 0 || count > stream.count ||
          (snapshot && snapshot.byteLength < count*32)) throw RangeError("Invalid snapshot length");
      if (snapshot) words.set(new Uint32Array(snapshot, 0, count*8));
      geometry.instanceCount = count;
      if (count) {
        stream.clearUpdateRanges();
        stream.addUpdateRange(0, count*8);
        stream.needsUpdate = true;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    }
  };
}
