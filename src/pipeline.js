import * as THREE from "three/webgpu";
import { Fn, If, vec4, normalWorld, positionView, pass, mrt, output, emissive, renderOutput } from "three/tsl";
import { CSMShadowNode } from "three/addons/csm/CSMShadowNode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { createLightingTexture } from "./renderer.js";
import { resolveQualityProfile } from "./quality.js";
import { precompileScene } from "./precompile.js";

export { precompileScene };

// r187 uses the normal for shadow bias inside conditional cascade branches.
// Material lighting also needs it for fragments outside every cascade.
class OutdoorShadow extends CSMShadowNode {
  setup(builder) {
    const shadow = super.setup(builder);
    return Fn(() => {
      normalWorld.toVar();
      const factor = vec4(1).toVar();
      If(positionView.z.negate().lessThanEqual(this.maxFar), () => { factor.assign(shadow); });
      return factor;
    })();
  }
}

function effects(renderer, scene, camera, useBloom, useFXAA) {
  if (!useBloom && !useFXAA) return null;
  const scenePass = pass(scene, camera, { samples: 0 });
  if (useBloom) scenePass.setMRT(mrt({ output, emissive }));
  let color = scenePass.getTextureNode("output");
  const glow = useBloom && bloom(scenePass.getTextureNode("emissive"), .55, .35, .1);
  if (glow) color = color.add(glow);
  // FXAA samples display-space values. Convert once, before its input RTT.
  const aa = useFXAA && fxaa(renderOutput(color, renderer.toneMapping, renderer.outputColorSpace));
  const pipeline = new THREE.RenderPipeline(renderer, aa || color);
  pipeline.outputColorTransform = !aa;
  return {
    scenePass,
    render() { pipeline.render(); },
    dispose() {
      pipeline.dispose();
      if (aa) {
        aa.textureNode.dispose();
        aa.dispose();
      }
      if (glow) glow.dispose();
      scenePass.dispose();
    }
  };
}

// One owner per renderer/scene. Set up shadows before compiling the first draw.
export function createRenderPipeline(renderer, scene, camera, options = {}) {
  const { environment, csm } = options;
  const nodes = renderer.isWebGPURenderer;
  const gl = renderer.backend?.isWebGLBackend && renderer.getContext();
  const hdr = nodes && (!gl || !!gl.getExtension("EXT_color_buffer_float"));
  const tone = renderer.toneMapping, previous = scene.environment;
  const shadows = renderer.shadowMap.enabled;
  const light = csm?.light, original = light?.shadow.shadowNode, cast = light?.castShadow;
  let cascades, sky, graph, active, closing;
  let tail = Promise.resolve();
  const projection = new THREE.Matrix4();
  if (light) {
    renderer.shadowMap.enabled = light.castShadow = true;
    if (nodes) {
      cascades = new OutdoorShadow(light, csm);
      cascades.fade = false;
      light.shadow.shadowNode = cascades;
    }
  }

  function prepare(quality = "ultra") {
    if (closing) throw Error("Pipeline disposed");
    active?.abort();
    active = new AbortController();
    const { signal } = active;
    const task = tail.then(async () => {
      if (signal.aborted) return false;
      graph?.dispose();
      graph = null;
      const { enhanced } = resolveQualityProfile(quality);
      renderer.toneMapping = (options.agx ?? enhanced) ? THREE.AgXToneMapping : tone;
      if (environment && (options.ibl ?? enhanced)) {
        if (!sky) {
          sky = createLightingTexture(THREE, environment, 512, () => document.createElement("canvas"));
          sky.mapping = THREE.EquirectangularReflectionMapping;
          sky.needsUpdate = true;
        }
        scene.environment = sky;
      } else scene.environment = previous;
      graph = effects(renderer, scene, camera, hdr && (options.bloom ?? enhanced),
        hdr && (options.fxaa ?? enhanced));
      try {
        await precompileScene(renderer, scene, camera, { signal, scenePass: graph?.scenePass });
        return true;
      } catch (error) {
        if (signal.aborted && error === signal.reason) return false;
        throw error;
      }
    });
    tail = task.catch(() => {});
    return task;
  }

  function render() {
    if (closing) return;
    if (cascades?.camera && !projection.equals(camera.projectionMatrix)) {
      cascades.updateFrustums();
      projection.copy(camera.projectionMatrix);
    }
    if (graph) graph.render();
    else renderer.render(scene, camera);
  }

  function dispose() {
    if (closing) return closing;
    active?.abort();
    return closing = tail.then(() => {
      graph?.dispose();
      renderer.toneMapping = tone;
      scene.environment = previous;
      sky?.dispose();
      if (light) {
        renderer.shadowMap.enabled = shadows;
        light.castShadow = cast;
        light.shadow.shadowNode = original;
        cascades?.dispose();
      }
    });
  }
  return { prepare, render, dispose };
}
