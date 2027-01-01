import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three/webgpu';
import * as N from 'three/tsl';
import { erodeTerrain } from 'racco-3d-engine/terrain/erosion';
import { createIndirectBatch } from 'racco-3d-engine/webgpu/indirect';
import { decodeSplats, createSplatView } from 'racco-3d-engine/webgpu/splats';
import { lensGather } from 'racco-3d-engine/webgpu/optics';

test('erosion retains mass, locked vertices and input ownership',()=>{
  const grid = [0,0,0,0,10,0,0,0,0];
  const result=erodeTerrain(grid,3,{locked:[0,1,0,0,0,0,0,0,0]});
  assert.equal(result.height[1],0);
  assert.ok(Math.abs(result.height.reduce((a,b)=>a+b,0)-10)<1e-6);
  assert.equal(grid[4],10);
  assert.ok(result.erosion[4]>0 && result.deposition[5]>0);
  assert.throws(()=>erodeTerrain(grid,2));
  assert.throws(()=>createIndirectBatch(null,-1,1),RangeError);
  assert.throws(()=>lensGather(N,{samples:0}),RangeError);
});
test('standard splats sort back to front, cull behind eye and reject invalid input',()=>{
  const bytes=new Uint8Array(96);
  for (const [i,z] of [-3,-6,3].entries()) {
    new Float32Array(bytes.buffer,32*i,6).set([0,0,z,.2,.1,.1]);
    bytes.set([255,128,0,255,255,128,128,128],32*i+24);
  }
  const view=createSplatView(T,N,bytes);
  const camera=new T.PerspectiveCamera(60,1,.1,20);
  camera.coordinateSystem=T.WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  assert.equal(view.update(camera,1920,1080),2);
  const factor=view.mesh.geometry.attributes.splatFactor;
  assert.ok(factor.getX(1)>factor.getX(0));
  assert.ok(factor.getX(0)>factor.getZ(0));
  view.dispose();view.dispose();
  assert.equal(view.mesh.parent,null);
  assert.throws(()=>view.update(camera,1920,1080));
  assert.throws(()=>decodeSplats(bytes,2));
  assert.throws(()=>decodeSplats(bytes.subarray(1)));
  new Float32Array(bytes.buffer)[0]=NaN;
  assert.throws(()=>decodeSplats(bytes));
});
