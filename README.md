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

## Orbital currents

Choose **10,000 instances** in the starter or open `/?demo=orbits`.
The demo uses `racco-3d-engine/core` (ABI 2). `await loadCore()` fetches only
the supported binary (SIMD128 or scalar, 4 MiB fixed memory). Use
`loadCore({ simd: false })` to force scalar. Both support 64 batches and
16,384 slots. See `orbits.js` for batch movement and Three.js binding.

1. Reserve a contiguous range with `create_batch(capacity)` (-1 on failure).
   Call `spawn(batch, x, y, z, radius)` with an origin-centered local sphere.
   Store the generation ID (0 on failure). Use `destroy(id)` to remove it.
2. Begin each fixed tick with `world_step()`, then call
   `set_transform(id,x,y,z,qx,qy,qz,qw,sx,sy,sz,teleport)`. Pass true to
   reset interpolation. For bulk movement `transform_positions(batch, ...affine)`
   takes three rows of four numbers. Unchanged entities need no writes.
3. Create `const prepare = createCoreRenderPass(core)` once. Call
   `prepare(alpha, camera)` before binding sync each frame. Omit the camera
   for unculled drawing. Use identity mesh transforms. The first
   `render_count(batch)` uint32s at `render_ids(batch)` map visible rows
   to IDs. XZ queries include hidden entities and use current simulation state.
4. Detach the mesh and discard bindings before `release_batch(batch)`.
   The batch number and memory range may be reused. Old entity IDs stay invalid.

Add `&renderer=webgl2` to force WebGL2. The original grid remains independent.

### Legacy core.wasm (ABI 1)

Core ABI 1 reserves 3 MiB with no growth. One instance holds up to 64 batches
and 16,384 total slots. Call `create_batch(capacity)` once per batch (-1 on
failure). Use `spawn(batchId, x, y, z, vx, vy, vz, angularY)` with units per
second and orbital radians per second around the Y axis. Keep the returned
opaque ID (0 on failure) for `destroy(id)`. Draw indices can change on removal.
Batch reservations last until the Wasm instance is discarded.

Bind each batch with `bindInstanceBatch(core, batchId, geometry, material)`.
Run `world_step(dt)` on fixed ticks, then `world_prepare_render()` once per
frame and `sync()` on each binding before rendering. The latest translation
matrices are read directly from Wasm memory. GPU uploads still occur.
Frustum culling is disabled for these meshes.

Call `query_nearby(x, z, radius, limit)` for the number of live points inside
an inclusive XZ circle across all batches. The grid rebuilds on the first
query after a step, spawn or removal. Read the first returned count entries of
`new Uint32Array(core.memory.buffer, core.neighbor_ids(), 16384)` as generation
IDs before the next query or world change. Results stop at the smaller of
the unsigned limit and 16,384, in grid order.

The binary is included. To rebuild it, install Clang and wasm-ld (tested with
LLVM 19) on PATH and run `node native/build-core.mjs`. Set CXX to select a
versioned compiler such as `clang++-19`.

## Reuse the parts you need

- `src/timing.js`: fixed-step updates and frame-time sampling.
- `src/spatial-hash.js`, `src/wasm-grid.js`: spatial candidates in JavaScript or WebAssembly.
- `src/readiness.js`, `src/scene-pool.js`: preload queues, resource reuse and cleanup.
- `src/renderer.js`, `src/webgpu/`: WebGPU setup, fallback, resource lifetime and optional rendering helpers.
- `native/`: C++ spatial kernels. `wasm/grid.wasm` contains only the grid kernel, not the Shooter engine.

### An example prompt for your coding assistant

> Use `demo.js` as the entry point for a small interactive scene. Put scene rules and input outside `src/`. Keep the fixed-step clock, the WebGL2 fallback, and the visible renderer status. Use procedural geometry, run the tests, and report which backend you actually verified.

## Limits

Three.js is pinned to 0.187.0. Some WebGPU helpers use its internal APIs; check compatibility before upgrading. Initialization fallback and the module boundary are covered by tests; native rendering and hardware performance depend on the browser, GPU, and scene. No real-device performance claim is made for this standalone version.

See [third-party notices](THIRD_PARTY_NOTICES.md) for reused code and attributions. Original project code is [MIT licensed](LICENSE).

## Compressed terrain and static raycasts

Open `/?demo=terrain` to trace the height of a generated meshopt-compressed
GLB with an embedded KTX2 grid texture. Vite serves and copies the Basis
transcoder from `public/basis/`. Keep that directory beside the deployed
index page or pass a local `basisPath` ending in a slash.

```js
import { createAssetLoader } from "./src/mesh-library.js";
import { attachStaticBVH } from "./src/bvh.js";

const loader = await createAssetLoader(renderer);
const gltf = await loader.loadGLTF(url).finally(() => loader.dispose());
const mesh = gltf.scene.getObjectByName("Terrain");
gltf.scene.updateMatrixWorld(true);
const bvh = await attachStaticBVH(mesh);
raycaster.firstHitOnly = true;
const [hit] = raycaster.intersectObject(mesh, false);
bvh.dispose();
```

Use `loader.loadKTX2(url)` for standalone textures or pass `loader.parse`
to `createMeshLibrary` for self-contained geometry templates before disposal.
Attach one BVH per static geometry. Dispose it before modifying the geometry.
The caller owns the loaded geometry, materials and textures.

## Optional Jolt physics

Open `/?demo=physics` and use **Drop again** to replace the moving bodies.
The official single-thread Jolt module and local Wasm load on first use.
The simulation is independent of `core.wasm`.

```js
import { createJoltWorld } from "./src/physics/jolt.js";
import { createFixedStepClock } from "./src/timing.js";

const world = await createJoltWorld();
const clock = createFixedStepClock({ step: 1/120, maxCatchUp: .05 });
world.add(floor, { size: [12, .4, 12], fixed: true });
const ball = world.add(sphere, { radius: .46 });
world.add(box, { size: [1, 1, 1] });

function update(elapsedSeconds) {
  clock.advance(elapsedSeconds, world.step);
  world.sync();
  return world.raycast({ x: 0, y: 10, z: 0 }, { x: 0, y: -12, z: 0 });
}
```

Use world-space mesh transforms and full box dimensions. The second ray
argument is the displacement to the endpoint. A hit returns the nearest
`{ handle, fraction }` or null on a miss. Reset the clock and frame timestamp
on visibility changes. Call `ball.dispose()` to remove one body and
`world.dispose()` to release the remaining simulation. The caller owns the
Three.js meshes and materials.

## Optional Recast navigation

Open `/?demo=crowd` to switch destinations or reset ten agents. The gold line
shows one agent's planned path. The official wasm-compat bundle includes the
Wasm binary and loads locally on the first navigation request.

```js
import { createNavigation } from "./src/navigation/detour.js";

const nav = await createNavigation([floor, ...walls]);
const route = nav.path(start, goal);
const agent = nav.addAgent(start);
if (agent) agent.moveTo(goal);

// In the existing fixed-step loop
clock.advance(elapsedSeconds, nav.step);
const position = agent?.position();
```

Supply static Three.js meshes with XYZ position attributes and world-space
points such as `{ x: 1, y: 0, z: 2 }`. Defaults are 32 agents, radius 0.25,
height 1 and a 0.1-unit grid. Points must be over a polygon within one unit
vertically. Missing or incomplete paths return an empty array. Invalid starts
and full crowds return null. Rejected moves return false and keep the previous
target. Use `agent.dispose()` for individual removal and `nav.dispose()` to
release all agents, the crowd and its query, and the navmesh. Source meshes
remain owned by the caller.

## Large scenes (optional imports)

- `racco-3d-engine/batches` exports `createDetailBatch({ material, maxInstances,
  maxVertices, maxIndices, nearRadius, pixelError, hysteresis })`. Add its
  `mesh` to the scene. Call `add(geometry, matrix, { reduced, error })` for an
  instance ID, then `setMatrix(id, matrix)`, `update(camera, cssHeight)` per
  frame and `remove(id)` when done. Use compatible Three BatchedMesh layouts
  and budget both shapes. LOD uses the same object-space error and thresholds
  as createRangeDetail. Batch disposal leaves source assets with the caller.
- `racco-3d-engine/assets` exports `createAssetCache({ budget, onPressure })`.
  Call `acquire(key, create, estimate?)` with a synchronous factory for a ready
  texture or geometry. Use one stable key per shared resource. Each lease
  exposes `asset` and `release()`. The cache owns disposal. Its `bytes` counts
  estimated buffer and texture bytes, excluding driver overhead. Supply a
  custom size function for other layouts. Pressure reports `{ bytes, budget }`
  after idle eviction. Cache disposal defers active assets until last release.
- `racco-3d-engine/chunks` exports `createChunkStream({ root, size, loadRadius,
  unloadRadius, load, onError })`. Call `update(worldX, worldZ)` as the viewer
  moves. Radii are integer cell counts with unloadRadius greater than loadRadius.
  Async `load(cellX, cellZ, signal)` returns `{ object, dispose }` in cell-local
  coordinates. Forward the signal to fetch and release leases in dispose.
  Call `stream.dispose()` on exit.
- `await attachStaticBVH(mesh, { worker: true, signal })` builds off-thread
  from copied buffers. Keep the geometry stable until completion. Abort or
  dispose the geometry to discard a pending result. Call the returned handle's
  `dispose()` to detach. Omit options for the original main-thread path.
