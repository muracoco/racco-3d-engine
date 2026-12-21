# Racco 3D Engine 2.0

- Keep game rules, input, UI, saves and artwork outside src/. Examples must run with local public files and no credentials. Preserve licenses and third-party notices.
- Maintain the root exports, src/* compatibility imports and native/*, wasm/*, vendor/* and public/basis/* distribution paths. Keep optional runtime modules out of the root graph. Add explicit subpaths in package.json. Avoid top-level fetches and worker startup.
- Keep Three.js pinned. During rendering work check npm view three version. Adapt dependent apps and verify WebGPU and WebGL2 before publishing any version change.
- Keep the legacy grid, spatial hash, reference decoder and ABI 1 available. Most rendering uses core ABI 2 matrices. Packed TRS is a separate 32-byte output selected by loadCore({ packed: true }). Build all variants with node native/build-core.mjs and Clang/wasm-ld. Preserve fixed memory, generation checks and draw-row IDs.
- Use /timing for fixed updates, /core for state, /trs for TSL reconstruction and /worker for dedicated workers. Transfer only the two output buffers. Pause and drain owners before replacing resources. Release borrowed views before batch reuse.
- /pipeline and /precompile own preparation and quality changes. /batches, /assets, /chunks, /loaders and /bvh own separate scene concerns. Release leases instead of deleting shared assets.
- /physics, /navigation, /animation and /vfx are optional. Keep /navigation/bake on the authoring side for prebuilt meshes. See README.md for initialization, update and disposal contracts.
- Run npm test and npm run build for engine edits. Smoke the affected example and check the cube does not request unused modules. Report real GPU, software WebGPU, WebGL2 fallback and offscreen results separately. For distribution changes verify npm pack with an independent consumer.
