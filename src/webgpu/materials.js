import { installDirectOutput, directOutput } from "./output.js";
import { installPasses } from "./passes.js";

// WebGPU has one-pixel hardware points. Keep the original particle attributes
// (including dynamic writes and draw ranges) as instance data for two triangles.
function createBillboard(THREE, source) {
  const geometry = new THREE.InstancedBufferGeometry();
  const plane = new THREE.PlaneGeometry(2, 2);
  geometry.setIndex(plane.index);
  geometry.setAttribute("position", plane.attributes.position);
  geometry.setAttribute("uv", plane.attributes.uv);
  const streams = [];
  for (const [key, a] of Object.entries(source.attributes)) {
    const stream = new THREE.InstancedBufferAttribute(a.array, a.itemSize, a.normalized);
    stream.setUsage(a.usage);
    streams.push([a, stream]);
    geometry.setAttribute(key === "position" ? "raccoCenter" : key, stream);
  }
  const mesh = new THREE.Mesh(geometry, null);
  mesh.matrixAutoUpdate = false;
  return { mesh, sync(object, material) {
    for (const [a, stream] of streams) stream.version = a.version;
    geometry.instanceCount = Math.min(source.drawRange.count, source.attributes.position.count);
    mesh.matrixWorld.copy(object.matrixWorld);
    mesh.material = material;
  } };
}

function createShader(THREE, buildGraph, source, fallback, points) {
  const material = new THREE.NodeMaterial();
  const defines = source.vertexShader.includes("instanceMatrix") ? { ...source.defines, USE_INSTANCING: 1 } : source.defines;
  const { graph, sync, rebind } = buildGraph({ uniforms: source.uniforms, fallback, defines, points });
  material.vertexNode = graph(source.vertexShader, true);
  material.fragmentNode = graph(source.fragmentShader, false);
  for (const key of ["name", "transparent", "depthTest", "depthWrite", "depthFunc", "colorWrite", "side", "blending",
    "blendSrc", "blendDst", "blendEquation", "blendEquationAlpha", "blendSrcAlpha", "blendDstAlpha", "forceSinglePass",
    "polygonOffset", "polygonOffsetFactor", "polygonOffsetUnits", "premultipliedAlpha", "toneMapped", "fog"])
    material[key] = source[key];
  return { version: source.version, material, sync, rebind };
}

// r181's shared shadow state saves the render callback until the next
// shadow pass. Leave it an inert function when the owning device retires.
function detachableDraw(draw) {
  return {
    render(object, scene, camera, geometry, source, group, lights, clipping, passId) {
      return draw?.(object, scene, camera, geometry, source, group, lights, clipping, passId);
    },
    release() { draw = null; }
  };
}

// Shared ShaderMaterial and instancing support. Supply surface hooks for
// material modifications made through onBeforeCompile in the owning game.
export function installMaterials(THREE, T, renderer, {
  buildGraph, createSurface, normalOutput, displayEnabled = () => true, stats = {}
}) {
  stats.draws ??= 0;
  const linear = new WeakMap(), direct = new WeakMap(), pointDepth = new WeakMap(), billboards = new WeakMap();
  installDirectOutput(THREE, renderer);
  // The WebGL PCF pass renders back faces by default. The WebGPU shadow
  // override otherwise inherits front-side culling from the colour pass.
  const draw = renderer.renderObject.bind(renderer);
  renderer.renderObject = function(object, scene, camera, geometry, material, ...args) {
    if (!scene.overrideMaterial?.isShadowPassMaterial || material.shadowSide !== null || material.side === THREE.DoubleSide)
      return draw(object, scene, camera, geometry, material, ...args);
    material.shadowSide = material.side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide;
    try { return draw(object, scene, camera, geometry, material, ...args); }
    finally { material.shadowSide = null; }
  };
  const fallback = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  fallback.magFilter = fallback.minFilter = THREE.LinearFilter;
  fallback.needsUpdate = true;
  const owners = new Set();
  installPasses(renderer, fallback, stats, owners, { PostProcessing: THREE.PostProcessing, buildGraph, displayEnabled });
  const hook = detachableDraw((object, scene, camera, geometry, source, group, lights, clipping, passId) => {
    let material = source;
    const tone = renderer.getRenderTarget() ? null : renderer.racco.direct;
    const hooked = source.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile;
    if (!source.isNodeMaterial) {
      const pointPrepass = object.isPoints && !geometry.attributes.normal &&
        (source.isMeshDepthMaterial || source.isMeshNormalMaterial);
      const cache = pointPrepass ? pointDepth : tone != null ? direct : linear;
      let entry = cache.get(source);
      if (entry?.version !== source.version || entry.hook !== source.onBeforeCompile || entry.rebind?.()) {
        if (entry) entry.material.dispose();
        else {
          const dispose = () => {
            owners.delete(dispose);
            source.removeEventListener("dispose", dispose);
            const current = cache.get(source);
            cache.delete(source);
            current?.material.dispose();
          };
          owners.add(dispose);
          source.addEventListener("dispose", dispose);
        }
        if (pointPrepass) {
          // The GL depth prepass renders one pixel per point without a
          // surface normal. Do not fabricate a normal attribute stream.
          const depth = new THREE.NodeMaterial();
          depth.colorWrite = source.colorWrite;
          depth.vertexNode = T.cameraProjectionMatrix.mul(T.modelViewMatrix).mul(T.vec4(T.positionGeometry,1));
          depth.fragmentNode = T.vec4(.5,.5,1,1);
          entry = { material:depth, version:source.version };
        }
        else if (source.isShaderMaterial) entry = createShader(THREE, buildGraph, source, fallback, object.isPoints);
        else if (source.isMeshDepthMaterial) {
          const depth = new THREE.MeshBasicNodeMaterial({ side: source.side, colorWrite: false, fog: false });
          entry = { material: depth, version: source.version };
        }
        else if (hooked) {
          if (!createSurface) throw Error("Custom onBeforeCompile requires a surface adapter");
          entry = createSurface(renderer, source, fallback);
        }
        else {
          const natural = renderer.library.fromMaterial(source);
          delete natural._listeners;
          if (source.isMeshNormalMaterial) normalOutput?.(natural);
          entry = { material: natural, version: source.version };
        }
        entry.hook = source.onBeforeCompile;
        if (tone != null) directOutput(THREE, T, entry.material, source, tone);
        cache.set(source, entry);
      }
      entry.sync?.();
      material = entry.material;
      if (!source.isShaderMaterial) {
        for (const key of ["opacity", "emissiveIntensity", "roughness", "metalness", "envMapIntensity", "alphaTest", "rotation", "map", "alphaMap"])
          if (key in source) material[key] = source[key];
      }
      if (object.isPoints && source.isShaderMaterial) {
        let quad = billboards.get(geometry);
        if (!quad) {
          quad = createBillboard(THREE, geometry);
          billboards.set(geometry, quad);
          const original = geometry;
          const dispose = () => {
            owners.delete(dispose);
            quad.mesh.geometry.dispose();
            billboards.delete(original);
            original.removeEventListener("dispose", dispose);
          };
          owners.add(dispose);
          original.addEventListener("dispose", dispose);
        }
        quad.sync(object, material);
        object = quad.mesh;
        geometry = object.geometry;
      }
    }
    renderer.renderObject(object, scene, camera, geometry, material, group, lights, clipping, passId);
    ++stats.draws;
  });
  renderer.setRenderObjectFunction(hook.render);
  renderer.racco.dispose = () => {
    hook.release();
    for (const dispose of owners) dispose();
    fallback.dispose();
  };
}
