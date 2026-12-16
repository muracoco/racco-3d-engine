import { createLightingTexture } from "./renderer.js";

// Only the filtered reflection needs this smaller copy of the original sky.
export function createReflection(THREE, renderer, texture) {
  const environmentSource = createLightingTexture(THREE, texture, 512, () => document.createElement("canvas"));
  environmentSource.mapping = THREE.EquirectangularReflectionMapping;
  environmentSource.needsUpdate = true;

  const generator = new (renderer.racco?.PMREMGenerator ?? THREE.PMREMGenerator)(renderer);
  try {
    if (!renderer.racco) generator.compileEquirectangularShader();
    return generator.fromEquirectangular(environmentSource);
  } finally {
    generator.dispose();
    environmentSource.dispose();
  }
}
