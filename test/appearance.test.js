import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDetailChain } from 'racco-3d-engine/mesh-detail';
import { selectDetailLevel } from 'racco-3d-engine/detail';
import { createEffectPool } from 'racco-3d-engine/fx/recipes';
import { createFlowField } from 'racco-3d-engine/fx/flow-field';
import { PlaneGeometry } from 'three';

test('multi-level meshes retain the source and honour projected error hysteresis',async()=>{
  const geometry = new PlaneGeometry(1,1,24,24);
  const {position,uv} = geometry.attributes;
  const input = {index:geometry.index.array,positions:position.array,attributes:uv.array,weights:[1,1]};
  const levels = await buildDetailChain(input,[{fraction:.6,tolerance:.005},{fraction:.28,tolerance:.02}]);
  assert.equal(levels.length,3);
  assert.equal(levels[0].index,input.index);
  assert.ok(levels[1].index.length>levels[2].index.length);
  await assert.rejects(buildDetailChain(input,[{fraction:1,tolerance:1}]),RangeError);
  const lod = [0,.01,.04].map(error=>({error}));
  assert.equal(selectDetailLevel(lod,0,10,1000),0);
  assert.equal(selectDetailLevel(lod,1,10,1000),1);
  assert.equal(selectDetailLevel(lod,0,50,1000),2);
  geometry.dispose();
});
test('pool respects capacity, lifetime, fade and stale handles',()=>{
  const calls=[];
  const pool=createEffectPool({capacity:1,create:()=>({
    start:name=>calls.push(name),update:(dt,t,value)=>calls.push(value),
    stop:()=>calls.push('stop'),dispose:()=>calls.push('dispose')
  })});
  const release=pool.play('a',1,[0,1,0]);
  assert.equal(pool.play('b',1),null);
  pool.update(.25);pool.update(.75);
  pool.play('c',2);release();pool.update(1);
  pool.dispose();pool.dispose();
  assert.deepEqual(calls,['a',.5,'stop','c',.5,'stop','dispose']);
  assert.throws(()=>createFlowField(null,{size:8192}),RangeError);
});
