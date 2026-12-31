import * as GL from "three";
import { selectRenderer } from "./src/renderer.js";
import { createWebGPURenderer } from "./src/webgpu/device.js";
import { createRuntime } from "./src/runtime.js";

const status = document.querySelector("#status");
const pause = document.querySelector("#pause");
const initial = document.querySelector("canvas");
const forceGL = new URLSearchParams(location.search).get("renderer") === "webgl2";
const demo = new URLSearchParams(location.search).get("demo");
const pipeline = demo === "pipeline";
const gameplay = demo === "gameplay";
const vfx = demo === "vfx";
const transfer = demo === "transfer";
const fx = demo === "fx";
const nodeDemo = fx || pipeline || gameplay || transfer;
const orbits = new URLSearchParams(location.search).get("demo") === "orbits";
const terrain = new URLSearchParams(location.search).get("demo") === "terrain";
const physics = new URLSearchParams(location.search).get("demo") === "physics";
const crowd = new URLSearchParams(location.search).get("demo") === "crowd";
const fps = document.querySelector("#fps");
let alpha = 1, simulation, frames = 0, since;
const runtime = createRuntime({ timing: { step: 1/120, maxCatchUp: .05 } });
const { clock } = runtime;
const scene = new GL.Scene();
const camera = new GL.PerspectiveCamera(40, 16/9, .1, 100);
camera.position.set(3, 2.5, 4.5);
camera.lookAt(0, .5, 0);
scene.background = new GL.Color(0x10283b);
function createCube() {
  const cube = new GL.Mesh(new GL.BoxGeometry(.85,.85,.85), new GL.MeshStandardMaterial({color:0xf49c4d, roughness:.48}));
  cube.position.y = .8;
  scene.add(cube, new GL.GridHelper(6, 12, 0x4f778d, 0x355b70), new GL.HemisphereLight(0xe5f7ff, 0x5c514a, 2));
  const light = new GL.DirectionalLight(0xffead9, 2.7);
  light.position.set(4, 6, 5); scene.add(light);
  return {
    step(dt) { angle += dt * .85; },
    sync() { cube.rotation.set(.18, angle, .08); }
  };
}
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
  simulation.sync(alpha);
  renderer.racco?.beginFrame();
  const probe = renderer.racco?.diagnostics;
  probe?.begin(renderer);
  try {
    if (simulation.render) simulation.render();
    else renderer.render(scene, camera);
  } finally { probe?.end(); }
}
function fail(error) {
  if (raf) cancelAnimationFrame(raf);
  pause.disabled=true;
  status.textContent="This browser could not start the demo: "+error.message;
}
function frame(now) {
  try {
    if (!paused && last !== undefined) alpha = clock.advance((now-last)/1000, simulation.step);
    last=now; draw();
    if (orbits) {
      since ??= now;
      if (now - since >= 500) {
        fps.textContent = Math.round(frames * 1000 / (now - since)) + " FPS";
        frames = 0;
        since = now;
      }
      frames++;
    }
    if (!paused) raf=requestAnimationFrame(frame);
  } catch (error) { fail(error); }
}
function restoreGL() {
  if (!renderer?.backend?.isWebGPUBackend) return;
  if (nodeDemo || vfx) {
    const url = new URL(location.href);
    url.searchParams.set("renderer", "webgl2");
    location.replace(url);
    return;
  }
  const old=renderer, next=old.domElement.cloneNode(false);
  try {
    renderer=runtime.own(webgl(next,"WebGPU device lost"));
    old.domElement.replaceWith(next);
    runtime.release(old);
    resize();
  } catch(error) { fail(error); }
}
function setPause(value) {
  paused=value;
  simulation.setPaused?.(paused);
  if (raf) cancelAnimationFrame(raf);
  since = undefined;
  frames = 0;
  if (orbits) fps.textContent = paused ? "Paused" : "… FPS";
  clock.reset(); last=undefined;
  pause.textContent=paused?"Resume":"Pause";
  if (paused) draw();
  else raf=requestAnimationFrame(frame);
}
async function start() {
  try {
    if (nodeDemo || vfx) {
      document.title = document.querySelector("h1").textContent = transfer ? "Falling blocks" : vfx ? "Arc bloom" : gameplay ? "Crossing paths" : "Horizon light";
      document.querySelector("p").textContent = transfer ? "Jolt in a worker · 32-byte TRS · Two transferable buffers" : vfx ? "Atlas.json bursts · Grid loops" : gameplay ? "Jolt gates · Baked Detour tiles · Two animation clips" : "Switch quality · Emissive bloom · Two shadow cascades";
      const links = document.querySelectorAll("nav a");
      links[0].href = "?demo="+demo+"&renderer=webgl2";
      links[1].href = "?demo="+demo;
    } else if (orbits) {
      document.title = document.querySelector("h1").textContent = "Orbital currents";
      document.querySelector("p").textContent = "10,000 instances · 3 batches · C++ / Wasm";
      initial.setAttribute("aria-label", "Three orbiting bands of orange, turquoise and violet particles");
      const links = document.querySelectorAll("nav a");
      links[0].href = "?demo=orbits&renderer=webgl2";
      links[1].href = "?demo=orbits";
      links[2].href = "./";
      links[2].textContent = "Cube demo";
      simulation = await (await import("./orbits.js")).createOrbits(scene, camera);
    } else if (terrain) {
      document.title = document.querySelector("h1").textContent = "Terrain probe";
      document.querySelector("p").textContent = "Meshopt geometry · KTX2 texture · BVH raycast";
      initial.setAttribute("aria-label", "A golden probe tracing the height of a rolling teal landscape");
      const links = document.querySelectorAll("nav a");
      links[0].href = "?demo=terrain&renderer=webgl2";
      links[1].href = "?demo=terrain";
      links[3].href = "./";
      links[3].textContent = "Cube demo";
    } else if (physics) {
      document.title = document.querySelector("h1").textContent = "Jolt drop test";
      document.querySelector("p").textContent = "12 rigid bodies · Fixed step 1/120 s · Jolt Physics";
      initial.setAttribute("aria-label", "Orange boxes and turquoise balls falling onto a grid");
      const links = document.querySelectorAll("nav a");
      links[0].href = "?demo=physics&renderer=webgl2";
      links[1].href = "?demo=physics";
      links[4].href = "./";
      links[4].textContent = "Cube demo";
      simulation = await (await import("./physics.js")).createPhysics(scene, camera, draw);
      document.addEventListener("visibilitychange", () => {
        clock.reset();
        last = undefined;
      });
    } else if (crowd) {
      document.title = document.querySelector("h1").textContent = "Detour crowd";
      document.querySelector("p").textContent = "Ten agents · Static obstacles · Gold line shows one planned route";
      initial.setAttribute("aria-label", "Teal agents navigating around orange walls to gold rings");
      const links = document.querySelectorAll("nav a");
      links[0].href = "?demo=crowd&renderer=webgl2";
      links[1].href = "?demo=crowd";
      links[5].href = "./";
      links[5].textContent = "Cube demo";
      simulation = await (await import("./crowd.js")).createCrowd(scene, camera, draw);
    } else {
      simulation = createCube();
    }
    renderer = await runtime.enable(() => selectRenderer(initial, {
      allowSoftware: fx && new URLSearchParams(location.search).get("renderer") === "webgpu",
      createWebGL: nodeDemo ? async canvas => {
        const { WebGPURenderer } = await import("three/webgpu");
        const gl = new WebGPURenderer({ canvas, forceWebGL: true });
        await gl.init();
        status.textContent = "WebGL2 (TSL)";
        return gl;
      } : webgl, disabledReason:"forced",
      createWebGPU:forceGL?undefined:async (canvas, adapter, diagnostics) => {
        const THREE=await import("three/webgpu");
        return createWebGPURenderer(THREE, canvas, adapter, {diagnostics,onFailure:restoreGL});
      }
    }));
    if (renderer.backend?.isWebGPUBackend) status.textContent="WebGPU";
    if (fx) {
      simulation = await runtime.enable(async () =>
        (await import("./fx.js")).createShowcase({ scene, camera, renderer, runtime, draw }));
    } else if (transfer) {
      simulation = await (await import("./transfer.js")).createTransfer(scene, camera, renderer);
    } else if (vfx) {
      simulation = await (await import("./vfx.js")).createVFX(scene, camera, renderer);
    } else if (gameplay) {
      simulation = await (await import("./gameplay.js")).createGameplay(scene, camera, renderer, draw);
    } else if (pipeline) {
      simulation = await (await import("./pipeline.js")).createPipelineDemo(scene, camera, renderer, draw);
    } else if (terrain) {
      simulation = await (await import("./terrain.js")).createTerrain(scene, camera, renderer);
    }
    addEventListener("pagehide", event => {
      if (event.persisted) return;
      cancelAnimationFrame(raf);
      removeEventListener("resize", resize);
      runtime.dispose();
    });
    pause.disabled=false;
    pause.onclick=()=>setPause(!paused);
    addEventListener("resize",resize);
    resize();
    setPause(paused);
  } catch (error) { fail(error); }
}
void start();
