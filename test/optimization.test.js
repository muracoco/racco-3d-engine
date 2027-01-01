import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three/webgpu';
import { createStaticBundle, trial } from 'racco-3d-engine/webgpu/optimization';
import { createMipBudget } from 'racco-3d-engine/texture-stream';
import { createBurstBudget } from 'racco-3d-engine/fx/particular';
import { createLightPass, createPassPlan } from 'racco-3d-engine/webgpu/pass-plan';

test('only record stable opaque groups and invalidate on visibility, resize and disposal',()=>{
  assert.equal(trial('?racco24=bundle,fx','fx'),true);
  assert.equal(trial('?racco24=other','fx'),false);
  const root=new T.Group(), mesh=new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  root.add(mesh);
  const camera=new T.PerspectiveCamera(60,1,.1,20);
  camera.position.z=4;
  const renderer={backend:{},getRenderTarget:()=>null,domElement:{width:1920,height:1080}};
  assert.equal(createStaticBundle(T,renderer,root,camera),null);
  renderer.backend={isWebGPUBackend:true,beginBundle(){}};
  const b=createStaticBundle(T,renderer,root,camera);
  const draw=()=>b.render(()=>b.group.version);
  const first=draw();
  assert.equal(draw(),first);
  camera.position.x=10;
  assert.ok(draw()>first);
  renderer.domElement.width++;
  assert.equal(draw(),first+2);
  assert.throws(()=>b.render(()=>{throw Error('draw');}));
  assert.equal(b.group.isBundleGroup,false);
  b.dispose();b.dispose();
  assert.equal(root.children[0],mesh);
});
test('fused additive overlays keep the luminance channel and cache the pipeline',()=>{
  let builds=0, value;
  const base={rgb:{add:n=>1+n},a:.22}, layer={rgb:2,a:1};
  const p=createLightPass({vec4:(rgb,a)=>({rgb,a})},base,color=>{builds++;return ()=>{value=color;};});
  p.draw(null,layer);p.draw(null,layer);
  assert.deepEqual(value,{rgb:3,a:.22});
  p.draw(null,null);
  assert.equal(value,base);
  assert.equal(builds,2);
  const plan=createPassPlan({out:{format:'rgba16float',size:[1920,1080],alpha:'guide',usage:'render'}},
    [{name:'present',writes:['out'],run(){}}]);
  assert.equal(plan.describe().passes[0].writeBytes,1920*1080*8);
});
test('mip residency honours demand, minimum and retirement without replacing textures',()=>{
  const texture=()=>new T.CompressedTexture([8,4,2].map(n=>({width:n,height:n,data:new Uint8Array(n*n)})),8,8);
  const a=texture(),b=texture(),budget=createMipBudget(104);
  budget.track(a,2,4);budget.track(b,1,4);
  assert.equal(budget.commit().used,104);
  assert.equal(b.image.width,4);
  budget.touch(b,7,3,1);
  assert.equal(budget.commit().changes,2);
  assert.equal(b.image.width,8);
  assert.equal(a.image.width,4);
  b.dispose();assert.equal(budget.commit().count,1);
  budget.dispose();assert.equal(budget.touch(a,8),false);
});
test('decorative screen budget never hides priority cues',()=>{
  const b=createBurstBudget({area:1,particles:4});
  assert.equal(b.claim(3,0,1,.1,4),0);
  assert.equal(b.claim(0,0,1,.1,8),.5);
  assert.equal(b.claim(0,0,1,.1,8),0);
  assert.equal(b.claim(0,0,1,.1,8,true),1);
  b.reset();assert.equal(b.claim(0,0,1,.1,4),1);
});
test('only fuse private intermediates that the consumer can inline',()=>{
  const image={size:[8,8],format:'rgba16float',usage:'render',alpha:'guide'};
  const log=[];
  const passes=[{name:'shade',writes:['tmp'],run:()=>log.push('shade')},
    {name:'display',reads:['tmp'],writes:['screen'],run:()=>log.push('display'),
      fuse:prev=>prev.name==='shade'?()=>log.push('both'):null}];
  const plan=createPassPlan({tmp:{...image,lifetime:'scratch'},screen:image},passes,{outputs:['screen']});
  plan.run();
  assert.deepEqual(log,['both']);
  assert.equal(plan.describe().fused,1);
  assert.equal(plan.describe().scratch,0);
  const separate=createPassPlan({tmp:{...image,lifetime:'scratch'},screen:image},
    [...passes,{name:'readback',retain:true,reads:['tmp'],run(){}}],{outputs:['screen'],allocate:()=>({dispose(){}})});
  assert.equal(separate.describe().fused,0);
  separate.dispose();
});

test('record just the main camera selection while leaving shadow casters intact', () => {
  const root = new T.Group(), rocks = new T.Group();
  const mesh = () => new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  const left = mesh(), right = mesh();
  right.position.x = 10;
  rocks.add(left, right);
  root.add(rocks);
  const main = { width: 1920, height: 1080 };
  let target = main;
  const camera = new T.PerspectiveCamera(60, 16/9, .1, 20);
  camera.position.z = 4;
  const bundle = createStaticBundle(T, {
    backend: { isWebGPUBackend: true, beginBundle() {} }, getRenderTarget: () => target
  }, root, camera);
  const { group } = bundle;
  const draw = expected => bundle.render(() => {
    assert.equal(group.isBundleGroup, true);
    assert.equal(group.children.length, 1);
    assert.equal(group.children[0], expected);
    target = {};
    assert.equal(group.isBundleGroup, false);
    assert.equal(group.children[0], rocks);
    assert.equal(rocks.children.length, 2);
    target = main;
    return group.version;
  });
  const first = draw(left);
  assert.equal(draw(left), first);
  camera.position.x = 10;
  assert.ok(draw(right) > first);
  rocks.visible = false;
  bundle.render(() => assert.equal(group.isBundleGroup, false));
  bundle.dispose();
  assert.equal(root.children[0], rocks);
});
