import { createLightingTexture } from "./renderer.js";

// Only the filtered reflection needs this smaller copy of the original sky.
export function createReflection(THREE, renderer, texture) {
  const environmentSource = createLightingTexture(THREE, texture, 512, () => document.createElement("canvas"));
  environmentSource.mapping = THREE.EquirectangularReflectionMapping;
  environmentSource.needsUpdate = true;

  const generator = new (renderer.racco?.PMREMGenerator ?? THREE.PMREMGenerator)(renderer);
  try {
    // r181's explicit precompile uses the screen output space. The very
    // next call renders to a linear target and needs a different program.
    return generator.fromEquirectangular(environmentSource);
  } finally {
    generator.dispose();
    environmentSource.dispose();
  }
}
