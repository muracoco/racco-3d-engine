import { presentFrame } from "./presentation.js";

// PostProcessing uses a full-screen triangle and a top-left UV origin.
export function installPasses(renderer, fallback, stats, owners, { PostProcessing, buildGraph, displayEnabled }) {
  const passes = new WeakMap();
  stats.passes = 0;
  renderer.racco.fullscreen = (source, target, frame) => {
    const display = !target && source.fragmentShader.includes("<colorspace_fragment>")
      && displayEnabled(source);
    let entry = passes.get(source);
    if (!entry || entry.version !== source.version || entry.display !== display || entry.graph.rebind()) {
      entry?.dispose();
      const graph = buildGraph({ uniforms: source.uniforms, defines: source.defines, fallback, fullscreen: true });
      const effect = new PostProcessing(renderer, graph.graph(source.fragmentShader, false));
      // Preserve additive passes and their alpha channel.
      const quad = effect._quadMesh.material;
      for (const key of ["transparent", "depthTest", "depthWrite", "blending", "blendSrc", "blendDst", "blendEquation"])
        quad[key] = source[key];
      effect.outputColorTransform = display;
      const dispose = () => {
        owners.delete(dispose);
        source.removeEventListener("dispose", dispose);
        passes.delete(source);
        effect.dispose();
        // The global model node can keep this last quad alive. Its fragment
        // context points back to the post pass and the retired renderer.
        quad.fragmentNode = null;
      };
      owners.add(dispose);
      source.addEventListener("dispose", dispose);
      entry = { version: source.version, display, graph, effect, dispose, draw: () => effect.render() };
      passes.set(source, entry);
    }
    entry.graph.sync();
    if ((!target || frame?.photo) && !frame?.probe) {
      presentFrame(renderer, {
        color: entry.effect.outputNode, transfer: display ? "renderer" : "material",
        depth: frame?.depth, depthSpace: "webgpu", motion: frame?.motion, reactive: frame?.reactive
      }, target, entry.draw, frame?.cut);
    } else entry.effect.render();
    ++stats.passes;
  };
}
