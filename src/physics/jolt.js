async function loadJolt() {
  const [{ default: init }, { default: url }] = await Promise.all([
    import("jolt-physics/wasm"),
    import("jolt-physics/jolt-physics.wasm.wasm?url")
  ]);
  return init({ locateFile: () => url });
}

function createInterface(J) {
  const settings = new J.JoltSettings();
  const pairs = new J.ObjectLayerPairFilterTable(1);
  pairs.EnableCollision(0, 0);
  const layers = new J.BroadPhaseLayerInterfaceTable(1, 1);
  const layer = new J.BroadPhaseLayer(0);
  layers.MapObjectToBroadPhaseLayer(0, layer);
  J.destroy(layer);
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = layers;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(layers, 1, pairs, 1);
  // JoltInterface takes ownership of the three collision tables.
  const world = new J.JoltInterface(settings);
  J.destroy(settings);
  return world;
}

let modulePromise;

export async function createJoltWorld({ gameplay = false } = {}) {
  const extension = gameplay && await import("./gameplay.js");
  const J = await (modulePromise ??= loadJolt().catch(error => {
    modulePromise = undefined;
    throw error;
  }));
  const world = createInterface(J);
  const system = world.GetPhysicsSystem();
  const bodies = system.GetBodyInterface();
  const entries = new Map();
  const ray = new J.RRayCast();
  const settings = new J.RayCastSettings();
  const collector = new J.CastRayClosestHitCollisionCollector();
  const filters = [new J.BroadPhaseLayerFilter(), new J.ObjectLayerFilter(),
    new J.BodyFilter(), new J.ShapeFilter()];
  let disposed = false;

  function add(mesh, { size, radius, fixed = false }, sensor = false) {
    if (disposed) throw Error("Physics world disposed");
    const p = mesh.position, q = mesh.quaternion;
    const dimensions = radius == null ? size : [radius];
    if (dimensions?.length !== (radius == null ? 3 : 1) ||
        !dimensions.every(n => Number.isFinite(n) && n > 0)) throw RangeError("Invalid shape size");
    let shape;
    if (radius == null) {
      const half = new J.Vec3(size[0]/2, size[1]/2, size[2]/2);
      shape = new J.BoxShape(half, Math.min(.05, ...size) / 4);
      J.destroy(half);
    } else {
      shape = new J.SphereShape(radius);
    }
    const position = new J.RVec3(p.x, p.y, p.z);
    const rotation = new J.Quat(q.x, q.y, q.z, q.w);
    const motion = fixed ? J.EMotionType_Static : J.EMotionType_Dynamic;
    const config = new J.BodyCreationSettings(shape, position, rotation, motion, 0);
    J.destroy(position);
    J.destroy(rotation);
    config.mRestitution = .35;
    config.mIsSensor = sensor;
    const body = bodies.CreateBody(config);
    J.destroy(config); // Shape references now belong to the body.
    if (!J.getPointer(body)) throw Error("Jolt body capacity exceeded");
    const id = body.GetID();
    const key = id.GetIndexAndSequenceNumber();
    bodies.AddBody(id, fixed ? J.EActivation_DontActivate : J.EActivation_Activate);
    const handle = {
      mesh,
      dispose() {
        if (entries.get(key)?.handle !== handle) return;
        features?.remove(handle);
        entries.delete(key);
        const current = body.GetID();
        bodies.RemoveBody(current);
        bodies.DestroyBody(current);
      }
    };
    entries.set(key, { handle, body, fixed });
    return handle;
  }

  const features = extension ? extension.installGameplay(J, world, system, filters, entries, add) : null;
  return {
    ...features?.api,
    add: (mesh, options) => add(mesh, options),
    step(dt) {
      if (disposed || !Number.isFinite(dt) || dt <= 0) return;
      features?.move(dt);
      world.Step(dt, 1);
      features?.notify();
    },
    sync() {
      if (disposed) return;
      for (const { handle, body, fixed } of entries.values()) {
        if (fixed) continue;
        const p = body.GetPosition();
        handle.mesh.position.set(p.GetX(), p.GetY(), p.GetZ());
        const q = body.GetRotation();
        handle.mesh.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
      }
    },
    // Jolt uses a finite displacement, not a normalized direction.
    raycast(origin, delta) {
      if (disposed) return null;
      ray.mOrigin.Set(origin.x, origin.y, origin.z);
      ray.mDirection.Set(delta.x, delta.y, delta.z);
      collector.Reset();
      system.GetNarrowPhaseQuery().CastRay(ray, settings, collector, ...filters);
      if (!collector.HadHit()) return null;
      const hit = collector.mHit;
      const entry = entries.get(hit.mBodyID.GetIndexAndSequenceNumber());
      return entry ? { handle: entry.handle, fraction: hit.mFraction } : null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const { handle } of entries.values()) handle.dispose();
      features?.dispose();
      for (const resource of [...filters, collector, settings, ray, world]) J.destroy(resource);
    }
  };
}
