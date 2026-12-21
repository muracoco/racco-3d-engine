import * as THREE from "three";
import { loadCore, createCoreRenderPass } from "./src/core.js";
import { bindInstanceBatch } from "./src/instance-bridge.js";

export async function createOrbits(scene, camera) {
  const core = await loadCore();
  const prepare = createCoreRenderPass(core);
  scene.background = new THREE.Color(0x06091a);
  camera.position.set(0, 17, 26);
  camera.lookAt(0, 0, 0);
  const batches = [];
  const legend = document.querySelector("#legend");

  function ring(count, radius, width, speed, size, color) {
    const id = core.create_batch(count);
    if (id < 0) throw new RangeError("Batch capacity exceeded");
    for (let i = 0; i < count; i++) {
      const phase = i * 2.399963;
      const r = radius + width * Math.random();
      const a = phase + (i % 3) * 2.094;
      const y = Math.sin(a * 3 + r) * .55 + (Math.random() - .5) * .65;
      if (!core.spawn(id, r*Math.cos(a), y, r*Math.sin(a), size))
        throw new RangeError("Entity capacity exceeded");
    }
    const batch = bindInstanceBatch(core, id, new THREE.OctahedronGeometry(size),
      new THREE.MeshBasicMaterial({ color }));
    scene.add(batch.mesh);
    batches.push({ id, speed, batch });
    const label = document.createElement("span");
    label.style.color = color;
    label.textContent = "● " + count.toLocaleString("en-US");
    legend.append(label);
  }

  ring(2000, .8, 2.7, .9, .065, "#ffb566");
  ring(3500, 4.2, 3.1, -.48, .084, "#51eddb");
  ring(4500, 8, 3.8, .27, .105, "#aa97ff");
  const nearby = document.createElement("div");
  legend.before(nearby);
  return {
    step(dt) {
      core.world_step();
      for (const { id, speed } of batches) {
        const angle = speed * dt;
        const c = Math.cos(angle), s = Math.sin(angle);
        core.transform_positions(id, c,0,s,0, 0,1,0,0, -s,0,c,0);
      }
    },
    sync(alpha) {
      const hits = core.query_nearby(6, 0, 1, 16384);
      nearby.textContent = "Within 1 unit of (6, 0) on XZ: " + hits;
      prepare(alpha, camera);
      for (const { batch } of batches) batch.sync();
    }
  };
}
