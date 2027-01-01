// Static ESM projection contract. Build tools walk the imports of these
// public roots. This file is never imported by the application runtime.
// Retain old entry paths for previously cached games and worker modules.
export const browser = {
  format: 1,
  entries: [
    'assets', 'chunks', 'core-loader', 'core-spatial', 'detail', 'display',
    'environment', 'geometry', 'immutable-blob', 'instance-updates', 'lifecycle',
    'mesh-library', 'mesh-query', 'occlusion', 'pixel-texture', 'precompile',
    'quality', 'readiness', 'renderer', 'resources', 'runtime', 'scene-pool',
    'static-route', 'static-view', 'still-capture', 'temporal', 'terrain', 'texture-stream',
    'timing', 'vfx', 'viewport', 'wasm', 'water', 'webgl', 'worker'
  ].map(name => 'src/' + name + '.js'),
  directories: ['src/fx', 'src/webgpu'],
  authoring: ['src/erosion.js', 'src/mesh-detail.js', 'src/webgpu/bake.js'],
  // Bare imports resolve inside this package, never from the host's Three.
  packages: { three: 'three', meshoptimizer: 'meshoptimizer' },
  imports: {
    'three': 'three/build/three.module.js',
    'three/webgpu': 'three/build/three.webgpu.js',
    'three/tsl': 'three/build/three.tsl.js',
    'three/addons/': 'three/examples/jsm/',
    'meshoptimizer/decoder': 'meshoptimizer/meshopt_decoder.mjs'
  },
  aliases: {
    'src/decoder.js': 'meshoptimizer/meshopt_decoder.mjs',
    'three/examples/jsm/libs/basis/basis_transcoder.js': 'public/basis/basis_transcoder.js',
    'three/examples/jsm/libs/basis/basis_transcoder.wasm': 'public/basis/basis_transcoder.wasm'
  },
  overrides: { 'src/precompile.js': { three: 'three/build/three.core.js' } },
  // Public vendor URLs stay flat even for transitively referenced add-ons.
  addons: ['loaders/GLTFLoader.js', 'loaders/HDRLoader.js', 'loaders/KTX2Loader.js',
    'utils/SkeletonUtils.js', 'tsl/WebGLNodesHandler.js'],
  vendor: { 'meshoptimizer/meshopt_decoder.mjs': 'meshopt_decoder.module.js' },
  three: ['core', 'module', 'nodes', 'webgpu', 'tsl'].map(name => 'three.' + name + '.js'),
  minify: ['three.core.js', 'three.module.js', 'three.nodes.js', 'three.webgpu.js'],
  files: {
    'LICENSE': 'vendor/RACCO-LICENSE.txt',
    'THIRD_PARTY_NOTICES.md': 'vendor/THIRD_PARTY_NOTICES.txt',
    'licenses/NAGI-LICENSE.txt': 'vendor/NAGI-LICENSE.txt',
    'licenses/NAGI-THIRD_PARTY_NOTICES.txt': 'vendor/NAGI-THIRD_PARTY_NOTICES.txt',
    'three/LICENSE': 'vendor/THREE-LICENSE.txt',
    'vendor/meshoptimizer-LICENSE.md': 'vendor/meshoptimizer-LICENSE.txt',
    'public/basis/LICENSE.txt': 'vendor/basis/LICENSE.txt',
    'public/basis/basis_transcoder.wasm': 'vendor/basis/basis_transcoder.wasm',
    'public/basis/basis_transcoder.js': 'vendor/basis/basis_transcoder.js'
  }
};
