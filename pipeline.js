import * as T from "three";
import { createRenderPipeline } from "./src/pipeline.js";

export async function createPipelineDemo(scene, camera, renderer, draw) {
  const light = new T.DirectionalLight(0xffe4c6, 3);
  light.position.set(4, 7, 3);
  light.shadow.mapSize.set(256, 256);
  light.shadow.normalBias = .025;
  const surface = new T.Mesh(new T.PlaneGeometry(24, 24),
    new T.MeshStandardMaterial({ color: 0x425d79, roughness: .65 }));
  surface.rotation.x = -Math.PI/2;
  surface.receiveShadow = true;
  const globe = new T.Mesh(new T.SphereGeometry(.7, 32, 16),
    new T.MeshStandardMaterial({ color: 0x54bce0, roughness: .26, metalness: .38 }));
  globe.castShadow = globe.receiveShadow = true;
  globe.position.y = .8;
  const hoop = new T.Mesh(new T.TorusGeometry(.95, .035, 8, 48),
    new T.MeshStandardMaterial({ emissive: 0xff733a, emissiveIntensity: 3 }));
  hoop.rotation.x = 1.2;
  globe.add(hoop);
  scene.add(surface, globe, light, light.target, new T.HemisphereLight(0xb1ddff, 0x492b30, .8));
  camera.position.set(0, 2.6, 5);
  camera.lookAt(0, .5, 0);
  const data = new Uint8Array(64 * 32 * 4);
  for (let i = 0; i < 64*32; i++) data.set(i < 1024 ? [32,44,61,255] : [190,217,255,255], i*4);
  const environment = new T.DataTexture(data, 64, 32);
  environment.colorSpace = T.SRGBColorSpace;
  const pipeline = createRenderPipeline(renderer, scene, camera,
    { environment, csm: { light, maxFar: 6, cascades: 2 } });
  const button = document.createElement("button");
  document.querySelector("#legend").prepend(button);
  let high = true, ready = false, t = 0;
  async function switchQuality() {
    ready = false;
    button.disabled = true;
    if (!await pipeline.prepare(high ? "ultra" : "standard")) return;
    ready = true;
    button.textContent = high ? "Ultra" : "Standard";
    button.disabled = false;
  }
  button.onclick = async () => {
    high = !high;
    await switchQuality();
    draw();
  };
  await switchQuality();
  addEventListener("pagehide", async event => {
    if (event.persisted) return;
    ready = false;
    await pipeline.dispose();
    for (const mesh of [surface, globe, hoop]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    light.dispose();
    environment.dispose();
  });
  return {
    step(dt) { t += dt; },
    sync() { globe.position.z = -1 + 2 * Math.sin(t * 1.6); },
    render() { if (ready) pipeline.render(); }
  };
}
