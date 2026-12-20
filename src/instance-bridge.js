import { InstancedBufferAttribute, InstancedMesh, DynamicDrawUsage } from "three";
import { updateInstancePrefix } from "./instance-updates.js";

// ABI 1 owns the matrix storage for the lifetime of the Wasm instance.
export function bindInstanceBatch(core, batchId, geometry, material) {
  const capacity = core.render_capacity(batchId);
  if (!Number.isInteger(batchId) || batchId < 0 || batchId >= 64 || !capacity)
    throw new RangeError("Invalid batch ID");
  const view = new Float32Array(core.memory.buffer, core.render_matrices(batchId), capacity * 16);
  const mesh = new InstancedMesh(geometry, material, 0);
  mesh.instanceMatrix = new InstancedBufferAttribute(view, 16).setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  return {
    mesh,
    sync() {
      mesh.count = core.render_count(batchId);
      updateInstancePrefix(mesh.instanceMatrix, mesh.count);
    }
  };
}
