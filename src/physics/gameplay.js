// Loaded only for createJoltWorld({ gameplay: true }).
export function installGameplay(J, world, system, filters, entries, add) {
  const characters = new Map(), sensors = new Map(), joints = new Set();
  const update = new J.ExtendedUpdateSettings();
  const velocity = new J.Vec3(0, 0, 0);
  const scale = new J.Vec3(1, 1, 1), origin = new J.RVec3(0, 0, 0);
  const overlap = new J.CollideShapeSettings(), collector = new J.CollideShapeAllHitCollisionCollector();
  let disposed = false;

  function entry(handle) {
    for (const item of entries.values()) if (item.handle === handle) return item;
    throw Error("Expected a live body in this world");
  }

  function addCharacter(mesh, { radius = .3, height = 1.7 } = {}) {
    if (disposed) throw Error("Physics world disposed");
    if (!(Number.isFinite(height) && radius > 0 && height > 2*radius))
      throw RangeError("Invalid capsule size");
    const config = new J.CharacterVirtualSettings();
    config.mShape = new J.CapsuleShape(height/2 - radius, radius);
    // The inner kinematic body makes the character visible to native queries.
    config.mInnerBodyShape = config.mShape;
    config.mInnerBodyLayer = 0;
    const { x, y, z } = mesh.position;
    const start = new J.RVec3(x, y, z), rotation = new J.Quat(0, 0, 0, 1);
    const actor = new J.CharacterVirtual(config, start, rotation, system);
    actor.AddRef();
    J.destroy(start);
    J.destroy(rotation);
    J.destroy(config);
    const id = actor.GetInnerBodyID().GetIndexAndSequenceNumber();
    const state = { actor, x: 0, z: 0, jump: 0 };
    const handle = {
      mesh,
      get grounded() { return characters.has(id) && actor.IsSupported(); },
      move(x, z) {
        if (Number.isFinite(x) && Number.isFinite(z)) Object.assign(state, { x, z });
      },
      jump(speed = 5) {
        if (Number.isFinite(speed) && speed > 0 && handle.grounded) state.jump = speed;
      },
      dispose() {
        if (!characters.delete(id)) return;
        remove(handle);
        actor.Release();
      }
    };
    characters.set(id, { handle, state });
    return handle;
  }

  function move(dt) {
    const gravity = system.GetGravity();
    for (const { state, handle } of characters.values()) {
      const { actor, x, z, jump } = state;
      const vy = actor.GetLinearVelocity().GetY();
      velocity.Set(x, (jump || (actor.IsSupported() && vy < 0 ? 0 : vy)) + gravity.GetY()*dt, z);
      actor.SetLinearVelocity(velocity);
      state.jump = 0;
      actor.ExtendedUpdate(dt, gravity, update, ...filters, world.GetTempAllocator());
      const p = actor.GetPosition();
      handle.mesh.position.set(p.GetX(), p.GetY(), p.GetZ());
    }
  }

  function join(a, b, { type = "fixed", point, axis = { x: 0, y: 1, z: 0 } } = {}) {
    const left = entry(a), right = entry(b);
    if (a === b || (left.fixed && right.fixed)) throw Error("Joint needs two bodies and one dynamic body");
    let settings;
    if (type === "hinge") {
      const length = Math.hypot(axis.x, axis.y, axis.z);
      if (!point || ![point.x,point.y,point.z,length].every(Number.isFinite) || !length)
        throw RangeError("Invalid hinge point or axis");
      const x = axis.x/length, y = axis.y/length, z = axis.z/length;
      const normal = Math.abs(y) < .9 ? [-z,0,x] : [0,z,-y];
      const n = Math.hypot(...normal);
      settings = new J.HingeConstraintSettings();
      for (const i of [1, 2]) {
        settings["mPoint"+i].Set(point.x, point.y, point.z);
        settings["mHingeAxis"+i].Set(x, y, z);
        settings["mNormalAxis"+i].Set(normal[0]/n, normal[1]/n, normal[2]/n);
      }
    } else if (type === "fixed") {
      settings = new J.FixedConstraintSettings();
      settings.mAutoDetectPoint = true;
    } else throw Error("Unknown joint");
    settings.mSpace = J.EConstraintSpace_WorldSpace;
    const constraint = settings.Create(left.body, right.body);
    J.destroy(settings);
    system.AddConstraint(constraint);
    const joint = { a, b, dispose() {
      if (joints.delete(joint)) system.RemoveConstraint(constraint);
    } };
    joints.add(joint);
    return joint;
  }

  function addSensor(mesh, shape, callback) {
    if (typeof callback !== "function") throw TypeError("Expected a sensor handler");
    const handle = add(mesh, { ...shape, fixed: true }, true);
    sensors.set(handle, { body: entry(handle).body, callback, inside: new Set(), next: new Set() });
    return handle;
  }

  // Sample exact overlaps after Step. No JS callbacks while Jolt holds a lock.
  function notify() {
    if (!sensors.size) return;
    const events = [];
    for (const [sensor, state] of sensors) {
      const { body, inside, next } = state;
      collector.Reset();
      system.GetNarrowPhaseQuery().CollideShape(body.GetShape(), scale,
        body.GetCenterOfMassTransform(), overlap, origin, collector, ...filters);
      const hits = collector.mHits;
      for (let i=0; i<hits.size(); i++) {
        const id = hits.at(i).mBodyID2.GetIndexAndSequenceNumber();
        const other = characters.get(id)?.handle ?? entries.get(id)?.handle;
        if (other && !sensors.has(other)) next.add(other);
      }
      for (const other of next) if (!inside.has(other)) events.push({ sensor, other, type: "enter" });
      for (const other of inside) if (!next.has(other)) events.push({ sensor, other, type: "exit" });
      inside.clear();
      state.inside = next;
      state.next = inside;
    }
    for (const event of events) sensors.get(event.sensor)?.callback(event);
  }

  function remove(handle) {
    for (const joint of joints) if (joint.a === handle || joint.b === handle) joint.dispose();
    sensors.delete(handle);
    for (const state of sensors.values()) state.inside.delete(handle);
  }

  function dispose() {
    disposed = true;
    for (const { handle } of characters.values()) handle.dispose();
    for (const item of [collector, overlap, origin, scale, velocity, update]) J.destroy(item);
  }
  return { api: { addCharacter, join, addSensor }, move, notify, remove, dispose };
}
