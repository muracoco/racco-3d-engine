import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createFixedStepClock } from "../src/timing.js";
import { selectRenderer } from "../src/renderer.js";
import { instantiateWasm } from "../src/wasm.js";
import { createSweptGrid } from "../src/wasm-grid.js";

test("every engine module imports outside the homepage", async () => {
  const root=new URL("../src/", import.meta.url);
  const paths=(await readdir(root,{recursive:true})).filter(p=>p.endsWith(".js"));
  assert.ok(paths.length>20);
  for(const path of paths) await import(new URL(path,root));
});
test("fixed-step update caps catch-up",()=>{
  const clock=createFixedStepClock({step:.01,maxCatchUp:.03});
  const steps=[];
  assert.ok(clock.advance(.005,x=>steps.push(x))>0);
  clock.advance(10,x=>steps.push(x));
  assert.deepEqual(steps,[.01,.01,.01]);
  clock.reset();
  assert.equal(clock.advance(0,()=>assert.fail("unexpected tick")),0);
});
test("WebGL keeps its canvas when the adapter is unavailable",async()=>{
  const canvas={cloneNode:()=>assert.fail("unexpected clone")};
  const result=await selectRenderer(canvas,{gpu:null,createWebGPU:()=>assert.fail(),createWebGL:(node,reason)=>({ node,reason })});
  assert.equal(result.node,canvas); assert.equal(result.reason,"unavailable");
});
test("WebGPU swaps canvas only after its resources are ready",async()=>{
  const next={}, hits=[];
  const canvas={cloneNode:()=>next,replaceWith:x=>hits.push(["swap",x])};
  const backend={isWebGPUBackend:true};
  const result=await selectRenderer(canvas,{
    gpu:{requestAdapter:async()=>({})},
    createWebGPU:async x=>{assert.equal(x,next); return {backend};},
    prepare:async()=>hits.push(["prepare"]),
    createWebGL:()=>assert.fail("unexpected fallback")
  });
  assert.equal(result.backend,backend);
  assert.deepEqual(hits,[["prepare"],["swap",next]]);
});
test("browser-independent WASM grid returns nearby records",async()=>{
  const bytes=await readFile(new URL("../wasm/grid.wasm",import.meta.url));
  const api=await instantiateWasm("grid.wasm",{fetcher:async()=>new Response(bytes)});
  const grid=createSweptGrid(api,{cellSize:2});
  const item={position:{x:1,z:1},radius:.1};
  const far={position:{x:30,z:30},radius:.1};
  assert.equal(grid.prepare([item,far],[{position:{x:1,z:1},radius:.1}]),true);
  assert.deepEqual(grid.query(0),[item]);
});
