import * as GL from "three";
import { selectRenderer } from "./src/renderer.js";
import { createWebGPURenderer } from "./src/webgpu/device.js";
import { createFixedStepClock } from "./src/timing.js";

const status = document.querySelector("#status");
const pause = document.querySelector("#pause");
const initial = document.querySelector("canvas");
const forceGL = new URLSearchParams(location.search).get("renderer") === "webgl2";
const clock = createFixedStepClock({ step: 1/120, maxCatchUp: .05 });
const scene = new GL.Scene();
const camera = new GL.PerspectiveCamera(40, 16/9, .1, 100);
camera.position.set(3, 2.5, 4.5);
camera.lookAt(0, .5, 0);
scene.background = new GL.Color(0x10283b);
const cube = new GL.Mesh(new GL.BoxGeometry(.85,.85,.85), new GL.MeshStandardMaterial({color:0xf49c4d, roughness:.48}));
cube.position.y = .8;
scene.add(cube, new GL.GridHelper(6, 12, 0x4f778d, 0x355b70), new GL.HemisphereLight(0xe5f7ff, 0x5c514a, 2));
const light = new GL.DirectionalLight(0xffead9, 2.7);
light.position.set(4, 6, 5); scene.add(light);
let renderer, last, raf, paused = matchMedia("(prefers-reduced-motion: reduce)").matches, angle = .35;
function webgl(canvas, reason) {
  const result = new GL.WebGLRenderer({ canvas, antialias: true });
  status.textContent = reason ? "WebGL2 (" + reason + ")" : "WebGL2";
  return result;
}
function resize() {
  if (!renderer) return;
  const {width,height} = renderer.domElement.getBoundingClientRect();
  if (!(width && height)) return;
  camera.aspect=width/height; camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setSize(width,height,false);
  if (paused) draw();
}
function draw() {
  cube.rotation.set(.18, angle, .08);
  renderer.racco?.beginFrame();
  renderer.render(scene, camera);
}
function fail(error) {
  if (raf) cancelAnimationFrame(raf);
  pause.disabled=true;
  status.textContent="This browser could not start the demo: "+error.message;
}
function frame(now) {
  try {
    if (!paused && last !== undefined) clock.advance((now-last)/1000, dt=>{angle+=dt*.85;});
    last=now; draw();
    if (!paused) raf=requestAnimationFrame(frame);
  } catch (error) { fail(error); }
}
function restoreGL() {
  if (!renderer?.backend?.isWebGPUBackend) return;
  const old=renderer, next=old.domElement.cloneNode(false);
  try {
    renderer=webgl(next,"WebGPU device lost");
    old.domElement.replaceWith(next);
    old.dispose();
    resize();
  } catch(error) { fail(error); }
}
function setPause(value) {
  paused=value;
  if (raf) cancelAnimationFrame(raf);
  clock.reset(); last=undefined;
  pause.textContent=paused?"Resume":"Pause";
  if (paused) draw();
  else raf=requestAnimationFrame(frame);
}
async function start() {
  try {
    renderer = await selectRenderer(initial, {
      createWebGL:webgl, disabledReason:"forced",
      createWebGPU:forceGL?undefined:async (canvas, adapter) => {
        const THREE=await import("three/webgpu");
        return createWebGPURenderer(THREE, canvas, adapter, {onFailure:restoreGL});
      }
    });
    if (renderer.backend?.isWebGPUBackend) status.textContent="WebGPU";
    pause.disabled=false;
    pause.onclick=()=>setPause(!paused);
    addEventListener("resize",resize);
    resize();
    setPause(paused);
  } catch (error) { fail(error); }
}
void start();
