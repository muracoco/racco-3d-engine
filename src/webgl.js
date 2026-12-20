// Each host supplies its own compatible Three namespace and canvas options.
export function createWebGLRenderer(THREE, canvas, options) {
  return new THREE.WebGLRenderer({ ...options, canvas });
}
