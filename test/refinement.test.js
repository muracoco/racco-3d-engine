import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import { createParticular, createParticularBatch } from "racco-3d-engine/fx/particular";
import { preparePrograms } from "racco-3d-engine/precompile";
import { createPassPlan } from "racco-3d-engine/webgpu/pass-plan";
import { createLocalLights } from "racco-3d-engine/webgpu/local-lights";
import { depthPyramid } from "racco-3d-engine/webgpu/depth-pyramid";
import { compactDetail } from "racco-3d-engine/mesh-detail";
import { createTextureStream, splitMipChain, joinMipChain } from "racco-3d-engine/texture-stream";
import { presentationRatio } from "racco-3d-engine/display";
import { createEffectBudget } from "../src/quality.js";
import { captureStill } from "../src/still-capture.js";

test("prune overwritten outputs, preserve history, metering and explicit readback", () => {
  const names=[];
  const image={format:"r8",size:[8,8],usage:"sample",alpha:"opaque"};
  const pass=(name,reads,writes,retain=false)=>({name,reads,writes,retain,run:()=>names.push(name)});
  const plan=createPassPlan({a:{...image,lifetime:"scratch"},b:image,h:{...image,lifetime:"history"}},[
    pass("unused",[],["a"]),pass("old",[],["b"]),pass("final",[],["b"]),
    pass("meter",["b"],["h"]),pass("readback",["h"],[],true)
  ],{outputs:["b"]});
  plan.run();
  assert.deepEqual(names,["final","meter","readback"]);
  assert.equal(plan.describe().skipped,2);
  assert.equal(plan.describe().scratch,0);
});

test("program preparation respects first use, generations, cancellation and failed prerequisites",async()=>{
  const r={backend:{device:{}}}, g={}, ran=[];
  const item=(name,phase)=>({name,phase,run:()=>ran.push(name)});
  const entries=[item("photo","optional"),item("burst","near"),item("eye","visible")];
  await Promise.all([preparePrograms(r,g,1,entries),preparePrograms(r,g,1,entries)]);
  assert.deepEqual(ran,["eye","burst"]);
  await preparePrograms(r,g,1,entries,{demand:["photo"]});
  assert.equal(ran.at(-1),"photo");
  const pending=preparePrograms(r,g,2,entries);
  r.backend.device={};
  await assert.rejects(pending,{name:"AbortError"});
  await assert.rejects(preparePrograms(r,g,3,[{name:"broken",run(){throw Error("no target");}},item("invalid")]),/no target/);
  assert.ok(!ran.includes("invalid"));
  await preparePrograms(r,g,3,[item("broken")]);
  assert.equal(ran.at(-1),"broken");
});

test("display ratio, persistent pressure, freeze and slow recovery are independent of quality",()=>{
  const options={width:800,height:600,dpr:2,touch:true};
  assert.equal(presentationRatio(.9,options),1.8);
  assert.equal(presentationRatio(.9,{...options,enabled:false}),.9);
  assert.equal(presentationRatio(1,{...options,edgeLimit:800}),1);
  const c=createEffectBudget();
  let t=0;
  const advance=(frames,dt)=>{for(let i=0;i<frames;i++) c.update(true,t+=dt);};
  advance(60,32);
  assert.equal(c.level,0);
  advance(48,32);
  assert.equal(c.level,1);
  assert.equal(c.update(false,t),0);
  advance(200,16);
  assert.equal(c.level,1);
  advance(500,16);
  assert.equal(c.level,0);
});

function fixture() {
  const bytes=new Uint8Array(192);
  bytes.set([171,75,84,88,32,50,48,187,13,10,26,10]);
  const v=new DataView(bytes.buffer);
  for (const [i,n] of [[20,1024],[24,1024],[36,1],[40,2],[44,2],[48,128],[52,12],
    [80,160],[88,32],[96,32],[104,144],[112,16],[120,16]]) v.setUint32(i,n,true);
  for (let i=128;i<bytes.length;i++) bytes[i]=i;
  return bytes;
}
test("KTX2 has disjoint payloads, surviving transfer, retry, frame promotion and cancellation",async()=>{
  const bytes=fixture(), {preview,detail}=splitMipChain(bytes);
  assert.deepEqual(joinMipChain(preview,detail),bytes);
  assert.throws(()=>joinMipChain(preview.subarray(0,154),detail));
  for (const cancel of [false,true]) {
    let frames, resolveFrame, attempts=0, lows=0;
    const waiting=new Promise(resolve=>{resolveFrame=resolve;});
    const stream=createTextureStream({base:"",current:()=>true,
      fetcher:async name=>{
        if(name==="levels.json") return Response.json({map:{base:"a",low:preview.length,high:detail.length}});
        if(name.endsWith(".ktx2")){lows++;return new Response(preview);}
        if(!attempts++)throw Error("retry");
        return new Response(detail);
      },
      decode:async buffer=>{
        const moved=structuredClone(buffer,{transfer:[buffer]});
        const t=new T.Texture();
        t.image={width:new DataView(moved).getUint32(20,true)};
        return t;
      },
      frame:fn=>{frames=fn;resolveFrame();return 1;},cancelFrame:()=>{}
    });
    const map=await stream.load("map");
    await waiting;
    assert.equal(map.image.width,512);
    if(cancel)stream.dispose();else frames();
    await stream.drain();
    assert.equal(map.image.width,cancel?512:1024);
    assert.equal(lows,1);
    assert.equal(attempts,2);
    stream.dispose(); map.dispose();
  }
});

test("identical packed rows merge but seams and skinned source data are untouched",()=>{
  const data=Uint8Array.of(2,4,2,3,2,4);
  const out=compactDetail(data,2,[0,2,1]);
  assert.deepEqual([...out.index],[0,0,1]);
  assert.deepEqual([...data],[2,4,2,3,2,4]);
});

test("an opening, equal depth, near-plane clipping or viewport edge cannot hide a box",()=>{
  const m=new T.Matrix4();
  const box=new T.Box3(new T.Vector3(-.1,-.1,.6),new T.Vector3(.1,.1,.7));
  const tiles=new Float32Array(64).fill(.3);
  assert.equal(depthPyramid(64,64,tiles)(box,m),true);
  tiles[27]=1;
  assert.equal(depthPyramid(64,64,tiles)(box,m),false);
  const z=depthPyramid(64,64,tiles.fill(.6));
  assert.equal(z(box,m),false);
  box.min.z=-.1;
  assert.equal(z(box,m),false);
  box.min.set(-1,-.1,.65);
  assert.equal(z(box,m),false);
});

test("clustered light lists keep overflow visible and share the small-list route",()=>{
  const bank=createLocalLights(T,N,{clustered:true});
  const camera=new T.PerspectiveCamera(60,1,.1,100);
  const light={position:new T.Vector3(0,0,-8),color:new T.Color(),kind:1,radius:2,intensity:1};
  bank.update(camera.position,[light],camera);
  assert.equal(bank.stats.tiled,false);
  bank.update(camera.position,Array(50).fill(light),camera);
  assert.equal(bank.stats.clustered,true);
  assert.ok(bank.stats.overflow>0 && bank.stats.references>=50);
});

test("additive layers preserve emitter time, transform and single-emitter draw",()=>{
  const scene=new T.Scene(), camera=new T.PerspectiveCamera();
  const source=[0,1].map(i=>{
    const fx=createParticular({scene,rate:0,batchable:true});
    fx.object.position.x=i;
    fx.emit(2); fx.update(.1*i);
    return fx;
  });
  const batch=createParticularBatch({scene,camera,renderOrder:0});
  assert.equal(batch.flush([source[0]],camera),0);
  assert.equal(batch.object,undefined);
  assert.equal(batch.flush(source,camera),1);
  assert.equal(batch.object.geometry.instanceCount,4);
  assert.equal(batch.object.geometry.attributes.fxX.getW(2),1);
  assert.equal(batch.object.geometry.attributes.fxClock.getX(2),Math.fround(.1));
  assert.equal(source[0].object.visible,false);
  source[1].object.material.depthWrite=true;
  assert.equal(batch.flush(source,camera),0);
  assert.ok(source.every(fx=>fx.object.visible));
  batch.dispose();
  for (const fx of source) fx.dispose();
  assert.equal(scene.children.length,0);
});

test("still capture keeps 32 samples, row order, alpha and cancellation after readback",async()=>{
  const oldWindow=globalThis.window, oldDocument=globalThis.document;
  globalThis.window=new EventTarget();
  const camera=new T.PerspectiveCamera(), projection=camera.projectionMatrix.clone();
  try {
    for (const mode of ["upright","legacy","lost"]) {
      let samples=0, restored, output;
      globalThis.document={createElement:()=>({getContext:()=>({
        createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),
        putImageData:data=>{output=data.data;}
      })})};
      const native={beginFrame(){}};
      const renderer={racco:native,backend:{device:{queue:{onSubmittedWorkDone:async()=>{}}}},
        capabilities:{maxTextureSize:8192},getRenderTarget(){return null;},getClearColor:v=>v,getClearAlpha:()=>1,
        getViewport:v=>v,getScissor:v=>v,getScissorTest:()=>false,setRenderTarget(){},setClearColor(){},
        clear(){},setViewport(){},setScissor(){},setScissorTest(){}};
      if(mode==="legacy")native.readPixels=(t,x,y,w,h,d)=>d.set([9,8,7,6],4*w);
      else native.readTopDown=(t,d)=>{d.set([9,8,7,6]);native.lost=mode==="lost";};
      const run=captureStill({THREE:T,renderer,camera,width:3840,height:2,
        prepare(){},sample(){samples++;},draw(){},present(){},restore({lost}){restored=lost;}});
      if(mode==="lost")await assert.rejects(run,{name:"AbortError"});
      else {await run;assert.deepEqual([...output.subarray(0,4)],[9,8,7,6]);}
      assert.equal(samples,32);
      assert.equal(restored,mode==="lost");
      assert.ok(camera.projectionMatrix.equals(projection));
    }
  } finally { globalThis.window=oldWindow;globalThis.document=oldDocument; }
});
