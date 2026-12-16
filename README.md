# Racco 3D Engine

A small browser 3D starter for developers working with AI coding tools. It adds reusable runtime utilities to Three.js; it does not replace Three.js or provide a complete game engine.

The code comes from two scenes on the Racco Legends site: the Shell Cove on the home page and Playground, and the Racco Labyrinth Shooter. The standalone demo uses a generated cube and grid, not the original game's models, audio, or stage logic.

## Run the demo

Use Node.js 22 or newer.

```sh
npm ci
npm run dev
```

Open the address printed by Vite. The demo shows the chosen renderer and offers a forced WebGL2 mode for comparison. It tries native WebGPU first and falls back to WebGL2 if initialization fails. The cube also has a pause control and starts paused when reduced motion is preferred.

```sh
npm test       # module imports, clock, renderer selection and real WASM grid
npm run build  # static demo in dist/
```

## Reuse the parts you need

- `src/timing.js`: fixed-step updates and frame-time sampling.
- `src/spatial-hash.js`, `src/wasm-grid.js`: spatial candidates in JavaScript or WebAssembly.
- `src/readiness.js`, `src/scene-pool.js`: preload queues, resource reuse and cleanup.
- `src/renderer.js`, `src/webgpu/`: WebGPU setup, fallback, resource lifetime and optional rendering helpers.
- `native/`: C++ spatial kernels. `wasm/grid.wasm` contains only the grid kernel, not the Shooter engine.

### An example prompt for your coding assistant

> Use `demo.js` as the entry point for a small interactive scene. Put scene rules and input outside `src/`. Keep the fixed-step clock, the WebGL2 fallback, and the visible renderer status. Use procedural geometry, run the tests, and report which backend you actually verified.

## Limits

Three.js is pinned to 0.181.2. Some WebGPU helpers use its internal APIs; check compatibility before upgrading. Initialization fallback and the module boundary are covered by tests; native rendering and hardware performance depend on the browser, GPU, and scene. No real-device performance claim is made for this standalone version.

See [third-party notices](THIRD_PARTY_NOTICES.md) for reused code and attributions. Original project code is [MIT licensed](LICENSE).
