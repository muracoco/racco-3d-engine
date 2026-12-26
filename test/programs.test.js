import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/tsl";
import * as THREE from "three/webgpu";
import { emitProgramLibrary } from "../src/webgpu/bake.js";
import { createProgramLibrary, createProgramLookup, programKey } from "../src/webgpu/programs.js";

test("prebuilt TSL factories keep their own variant and uniform binding", async () => {
  const source = `uniform float k;
    float soften(float x){ if(x<0.)return 0.;return x*k;}
    void main(){float v=0.;{float v=v+1.;v+=1.;}
    #ifdef LIGHT
    for(int i=0;i<2;i++){v+=soften(float(i));}
    #endif
    gl_FragColor=vec4(v);}`;
  const defines={LIGHT:1};
  const code = emitProgramLibrary([{source},{source,defines}]);
  const {programs} = await import("data:text/javascript,"+encodeURIComponent(code));
  assert.equal(Object.keys(programs).length,2);
  assert.equal(programKey(source,{x:1,y:2}),programKey(source,{y:2,x:1}));
  const create = createProgramLibrary(THREE,T,programs);
  const graph = create({defines,uniforms:{k:{value:1}}});
  const renderer = new THREE.WebGPURenderer({canvas:{width:1,height:1,style:{}}});
  renderer.hasFeature = () => false;
  renderer._bindings = undefined; // A headless builder has no shared GPU binding cache.
  const material = new THREE.NodeMaterial();
  material.fragmentNode = graph.graph(source,false);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material);
  const builder = new THREE.WGSLNodeBuilder(mesh, renderer);
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = new THREE.Scene();
  builder.build();
  assert.match(builder.fragmentShader,/raccoLoop/);
  assert.match(builder.fragmentShader,/raccoScope/);
  mesh.geometry.dispose();
  material.dispose();
  assert.throws(()=>graph.graph(source+" ",false), /Unregistered/);
  assert.throws(()=>emitProgramLibrary([{source:'void main(){while(true){}}'}]));
});

test("pre-split material roles resolve once per signature and reject absent variants", () => {
  const source = "surface";
  const key = programKey(source, { sky:1, map:1 });
  const roles = { output: "foam", deform: "swell" };
  const missing = [];
  const table = { [key]:roles };
  const lookup = createProgramLookup(table, id => missing.push(id));
  assert.equal(lookup(source, { map:1, sky:1 }), roles);
  assert.equal(lookup(source, { sky:1, map:1 }), roles);
  assert.throws(() => lookup(source, { sky:1 }), /Unregistered WebGPU program/);
  assert.deepEqual(missing, [programKey(source, { sky:1 })]);
});
