import * as T from "three";
import { createTRSBatch } from "racco-3d-engine/trs";
import { createWorkerSimulation } from "racco-3d-engine/worker";

export async function createTransfer(scene, camera, renderer) {
  const count = 12;
  const source = new T.BoxGeometry();
  const batch = createTRSBatch(source, { color: 0x41c5be }, count);
  source.dispose();
  batch.mesh.castShadow = batch.mesh.receiveShadow = true;
  const floor = new T.Mesh(new T.PlaneGeometry(12,8), new T.MeshStandardMaterial({ color: 0x345075 }));
  floor.rotation.x = -Math.PI/2;
  floor.receiveShadow = true;
  const light = new T.DirectionalLight(0xffe9ce, 3);
  light.position.set(3,7,3);
  light.castShadow = renderer.shadowMap.enabled = true;
  light.shadow.mapSize.set(256,256);
  scene.add(batch.mesh, floor, light, new T.HemisphereLight(0xdef4ff, 0x807066, 1.2));
  camera.position.set(3,5,10);
  camera.lookAt(0,1.8,0);
  const label = document.createElement("span");
  document.querySelector("#legend").prepend(label);
  let frames = 0;
  const worker = new Worker(new URL("./examples/transfer.worker.js", import.meta.url), { type: "module" });
  const simulation = await createWorkerSimulation(worker, {
    bytes: count*32, initial: count,
    onFrame(buffer, visible) {
      batch.sync(visible, buffer);
      label.textContent = visible+" boxes · "+buffer.byteLength+" bytes · snapshot "+(++frames);
    },
    onError(error) { label.textContent = String(error); console.error(error); }
  });
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    simulation.dispose();
    batch.dispose();
    floor.geometry.dispose();
    floor.material.dispose();
    light.dispose();
  });
  return {
    step(dt) { simulation.advance(dt); },
    sync() {},
    setPaused(paused) { if (paused) simulation.pause(); else simulation.resume(); }
  };
}
