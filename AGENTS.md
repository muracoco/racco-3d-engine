# Racco 3D Engine 2.5

- Use **one common racco-3d-engine runtime per mounted app**. Initialize with createRuntime() from /runtime. Let that owner manage optional fixed timing, renderer scopes, activation and disposal. Reset on pause, dispose on permanent exit and release device-specific scopes on replacement. Do not assemble independent engine lifecycles or copy engine code into apps.
- Activate features through the same owner. Use runtime.enable with dynamic imports for optional modules and runtime.own for synchronous disposables. Unused features must add zero requests. Static browser builds may project modules from the single pinned dependency.
- Keep game rules, input, UI, saves and artwork outside src/. Examples must run with local public files and no credentials. Preserve licenses and third-party notices.
- Maintain the public entry points and native/*, wasm/*, vendor/* and public/basis/* distribution paths. Keep optional runtime modules out of the root graph. Add explicit subpaths in package.json. Avoid top-level fetches and worker startup.
- Keep Three.js pinned. During rendering work check npm view three version. Adapt dependent apps and verify WebGPU and WebGL2 before publishing any version change.
- Use only the ABI 2 spatial hash via /core and the packaged Meshopt decoder via /decoder. Keep application-specific Wasm separate from the core. Do not restore independent indexes or backup decoders. Most rendering uses core ABI 2 matrices. Packed TRS is a separate 32-byte output selected by loadCore({ packed: true }). Build all variants with node native/build-core.mjs and Clang/wasm-ld. Preserve fixed memory, generation checks and draw-row IDs.
- Use /timing for fixed updates, /core for state, /trs for TSL reconstruction and /worker for dedicated workers. Transfer only the two output buffers. Pause and drain owners before replacing resources. Release borrowed views before batch reuse.
- /pipeline and /precompile own preparation and quality changes. /batches, /assets, /chunks, /loaders and /bvh own separate scene concerns. Release leases instead of deleting shared assets.
- /physics, /navigation, /animation and /vfx are optional. Keep /navigation/bake on the authoring side for prebuilt meshes. See README.md for initialization, update and disposal contracts.
- Run npm test and npm run build for engine edits. Smoke the affected example and check the cube does not request unused modules. Report real GPU, software WebGPU, WebGL2 fallback and offscreen results separately. For distribution changes verify npm pack with an independent consumer.

- Keep adapter selection independent of quality and resolution. Use /display and /renderer at mount. Choose terrainBudgets or waterBudgets for sampling costs. Keep art, scene lights and save migration with the caller.
- Use /webgpu/foliage for the common far atlas, /webgpu/tracks for contact history and /webgpu/water-light for projected sunlight. These owners borrow atlases, wave fields and shadow maps. Scope them to the renderer. Keep track history with the run.
- Use /fx/soft-depth for the unbound 1×1 sentinel. Only sample depth when bound. Use the goldBubble preset or goldFilm packet flag instead of mutating the material of the fluid batch.

## Procedural FX

- Each real-time effect has one explicit `racco-3d-engine/fx/<name>` entry. Import it inside the existing runtime's `enable` factory. Keep demos, DOM, audio playback and artwork out of the plugin modules. Do not re-export the library from the root. The separate `/vfx` atlas player remains available for authored flipbooks.
- Use TSL and `WebGPURenderer` for both native WebGPU and the WebGL2 backend (`forceWebGL: true`). Use the application's clock, update FX once per presentation with elapsed seconds, and keep simulation deterministic. Do not start a second renderer or animation loop.
- Select the quality at construction. Replace the feature scope when changing quality or renderer. Dispose owned GPU resources, history, audio taps and passes, never the caller's light, textures, scene pass, source meshes or AudioContext. Use a single final render per frame.
- For FX changes run the affected study in `/?demo=fx&effect=<name>`, including the TSL WebGL2 route. Verify the cube loads no FX chunks. See README for case-sensitive subpaths, parameter units and integration examples.

## Combat FX 2.1

- Start with the factories documented under Combat FX in README. Reuse the same renderer and runtime scope. Keep entity IDs, attack timing, contacts, and game-specific color selection in the consumer.
- Use the batch interface for simulated rounds. Never advance the same shot in both a game loop and a cosmetic volley. Apply shotReveal only to rendering. Keep the lightweight projectile math free of rendering imports.
- Keep each study independently selectable in FX Studio. Verify feature disposal and a packed consumer when moving rendering code across repositories.

- For reusable attacks and ambient FX, check the README preset table and /fx/recipes before adding a new renderer. Keep timing, damage, art, audio and story state in the application. Bind chargedBeam to borrowed endpoints or feed existing simulated rays to drawBeam. Never run both for the same attack. Keep sky trails cosmetic, restore camera displacement after rendering, and retain caller ownership of charm textures.
