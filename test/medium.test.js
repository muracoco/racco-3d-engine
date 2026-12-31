import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import { createHomogeneousMedium } from "racco-3d-engine/webgpu/atmosphere";
import { createLocalAir, supportsLocalAir } from "racco-3d-engine/webgpu/local-air";

test("a spectral medium prepares both incident histories and a matching WebGPU depth resolve", async t => {
  const medium = createHomogeneousMedium(N, {
    eye: N.uniform(new T.Vector3()), irradiance: N.vec3(1), ambient: N.vec3(.1),
    extinction: N.vec3(.04,.02,.01), scatter: N.vec3(.005),
    verticalDensity: { bottom: -3, top: 7, lower: 1.1, upper: .65 },
    phase: ray => ray.y.mul(.2).add(.3)
  });
  const options = {
    width: 16, height: 8, depth: 12,
    sample: p => ({
      density: p.y.abs().mul(.001), sun: N.float(1), sunRGB: N.vec3(.5,.6,.8),
      openness: N.float(.9), albedo: N.vec3(1), ambient: N.vec3(.1)
    })
  };
  const interval = t.mock.method(medium.clear, "columnBetween");
  const grid = createLocalAir(T, N, medium, options);
  // Generate WGSL with the pinned Three builder without a GPU or a canvas.
  const compiler = new T.WebGPURenderer({ canvas: { width: 1, height: 1, style: {} } });
  compiler.hasFeature = () => false;
  const allocations = [], dispatched = [], scopes = [];
  const renderer = {
    backend: { device: {
      limits: { maxTextureDimension3D: 256, maxStorageTexturesPerShaderStage: 2 },
      pushErrorScope: name => scopes.push(name), popErrorScope: () => { scopes.pop(); return null; }
    } },
    initTexture: t => allocations.push(t),
    compute: kernel => dispatched.push(kernel)
  };
  assert.ok(supportsLocalAir(renderer, { width: 16, height: 8, depth: 12 }));
  assert.equal(supportsLocalAir(renderer, { depth: 512 }), false);
  assert.equal(supportsLocalAir(null), false);
  assert.ok(await grid.allocate(renderer));
  assert.equal(scopes.length, 0);
  assert.deepEqual(allocations, [grid.integral, ...grid.incident]);
  assert.equal(grid.integral.isArrayTexture, true);
  assert.ok(grid.incident.every(t => t.is3DTexture));
  assert.equal(grid.bytes, 16 * 8 * 12 * 8 * 3);
  grid.warm(renderer);
  assert.equal(dispatched.length, 2);
  const { S, T: transmission } = grid.fromDepth(N.float(.5), N.vec2(.5), 40);
  assert.equal(interval.mock.callCount(), 1, "one clipped density integral per sample");
  const analytic = medium.airAt(N.vec3(0,0,-10));
  const target = new T.StorageTexture(1,1);
  const resolve = N.Fn(() => {
    N.textureStore(target, N.ivec2(0), N.vec4(S.add(transmission.mul(analytic.S)),1));
  })().compute(1);
  for (const kernel of [...dispatched, resolve]) {
    const builder = new T.WGSLNodeBuilder(null, compiler);
    builder.compute = kernel;
    builder.build();
    assert.match(builder.computeShader, /textureStore/);
    assert.match(builder.computeShader, /textureSampleLevel/);
    if (kernel === resolve) {
      assert.equal(builder.computeShader.match(/textureSampleLevel/g).length, 2);
      assert.equal(builder.computeShader.match(/texture_2d_array/g).length, 1);
    } else {
      assert.match(builder.computeShader, /texture_storage_2d_array/);
      assert.match(builder.computeShader, /texture_storage_3d/);
    }
  }
  // Additive effects only attenuate their own light. The two exponentials
  // here are clear and local transmittance, with no scattering weight.
  const additive = new T.WGSLNodeBuilder(null, compiler);
  additive.compute = N.Fn(() => {
    N.textureStore(target, N.ivec2(0), N.vec4(transmission, 1));
  })().compute(1);
  additive.build();
  assert.equal(additive.computeShader.match(/textureSampleLevel/g).length, 2);
  assert.equal(additive.computeShader.match(/\bexp\(/g).length, 2);
  // The alternate path must still use one filtered lookup without either
  // of the optional reprojection volumes, even when sampling both S and T.
  const thin = createLocalAir(T, N, medium, { ...options, history: false, optical: false });
  const builder = new T.WGSLNodeBuilder(null, compiler);
  builder.compute = N.Fn(() => {
    const segment = thin.fromDepth(N.float(.5), N.vec2(.5), 40);
    N.textureStore(target, N.ivec2(0), N.vec4(segment.S, segment.T.r));
  })().compute(1);
  builder.build();
  assert.equal(builder.computeShader.match(/textureSampleLevel/g).length, 1);
  assert.equal(interval.mock.callCount(), 1, "thin media skip the density interval");
  assert.equal(thin.incident.length, 0);
  assert.equal(thin.integral.is3DTexture, true);
  thin.dispose();
  for (const volume of [{ layered: false }, { depth: 257 }]) {
    const fallback = createLocalAir(T, N, medium, { ...options, ...volume, history: false });
    assert.equal(fallback.integral.is3DTexture, true);
    fallback.dispose();
  }
  const camera = new T.PerspectiveCamera();
  for (let frame = 0; frame < 2; frame++) {
    grid.begin(camera, camera.projectionMatrix, true, new T.Vector3());
    grid.draw(renderer);
    assert.equal(dispatched[frame + 2], dispatched[frame]);
    grid.commit(camera, camera.projectionMatrix, camera.position, true);
  }
  grid.reset();
  const still = revision => grid.begin(camera, camera.projectionMatrix, false, new T.Vector3(), revision);
  assert.equal(still(1),true);
  grid.draw(renderer);
  grid.commit(camera, camera.projectionMatrix, camera.position, false);
  assert.equal(still(1),false);
  camera.matrixWorld.elements[12] = 5;
  assert.equal(still(1),true);
  grid.draw(renderer);
  camera.projectionMatrix.elements[8] += .01;
  assert.equal(still(1),true);
  grid.draw(renderer);
  assert.equal(still(2),true);
  grid.draw(renderer);
  assert.equal(still(2),false);
  grid.reset();
  assert.equal(still(2),true);
  grid.draw(renderer);
  assert.equal(still(undefined),true);
  let released = 0;
  for (const texture of allocations) texture.addEventListener("dispose", () => released++);
  grid.dispose();
  assert.equal(released, 3);
  target.dispose();
});

test("all objects in a view share one L2 irradiance binding", async () => {
  const { createIrradianceKeys } = await import("racco-3d-engine/webgpu/irradiance");
  const field = createIrradianceKeys(T,N,[0,1].map(at => ({
    at, radiance: (dir,out) => out.set(1-at,.5,dir.y*.25+.75)
  })));
  const renderer = new T.WebGPURenderer({canvas:{width:1,height:1,style:{}}});
  renderer.hasFeature = () => false;
  renderer._bindings = undefined;
  const material = new T.NodeMaterial();
  material.fragmentNode = field.at(N.normalWorld);
  const mesh = new T.Mesh(new T.PlaneGeometry(),material);
  const builder = new T.WGSLNodeBuilder(mesh,renderer);
  builder.scene = new T.Scene();
  builder.camera = new T.PerspectiveCamera();
  builder.build();
  const probes = builder.getBindings().flatMap(group => group.bindings)
    .filter(binding => binding.buffer?.length === 9*4);
  assert.equal(probes.length,1);
  assert.equal(probes[0].groupNode,N.renderGroup);
  assert.equal(probes[0].groupNode.shared,true);
  field.update(.7);
  mesh.geometry.dispose();
  material.dispose();
});
