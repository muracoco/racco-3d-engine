import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createFixedStepClock } from "../src/timing.js";
import { selectRenderer } from "../src/renderer.js";
import { loadCore, createSpatialIndex } from "racco-3d-engine/core";
import { createRuntime } from "racco-3d-engine/runtime";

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
test("runtime scopes release spatial batches and late features", async () => {
  const app = createRuntime();
  const api = await loadCore({ fetcher: async url => new Response(await readFile(url)) });
  const index = app.own(createSpatialIndex({ capacity: 2, cellSize: 2 }));
  index.attach(api);
  const item = { previousPosition: { x: 100, z: 1 }, position: { x: 108, z: 1 }, radius: .1 };
  const far = { position: { x: 30, z: 30 } };
  assert.ok(index.rebuild([item, far]));
  assert.deepEqual(index.query({x:104,z:-2}, {x:104,z:3}), [item]);
  const child = app.scope();
  let released = 0;
  const late = app.enable(async () => ({ dispose() { released++; } }), child);
  app.dispose();
  await assert.rejects(late, { name: "AbortError" });
  assert.equal(released, 1);
  assert.equal(api.render_capacity(0), 0);
});
