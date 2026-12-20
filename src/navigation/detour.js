let ready;
async function loadNavigation() {
  const [core, three] = await Promise.all([
    import("@recast-navigation/core"), import("@recast-navigation/three")
  ]);
  await core.init(); // Official wasm-compat bundle includes the binary.
  return { core, three };
}

export async function createNavigation(meshes, { maxAgents = 32, radius = .25, height = 1 } = {}) {
  if (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > 4096 ||
      !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(height) || height <= 0)
    throw RangeError("Invalid crowd settings");
  const { core, three } = await (ready ??= loadNavigation().catch(error => {
    ready = undefined;
    throw error;
  }));
  const { Crowd, CrowdAgent, Raw, Detour } = core;
  const build = three.threeToSoloNavMesh(meshes, {
    cs: .1, ch: .1, walkableRadius: Math.ceil(radius / .1),
    walkableHeight: Math.max(3, Math.ceil(height / .1)), walkableClimb: 2
  });
  if (!build.success) throw Error(build.error);
  const { navMesh } = build;
  const crowd = new Crowd(navMesh, { maxAgents, maxAgentRadius: radius });
  const query = crowd.navMeshQuery;
  const agents = new Set();
  let disposed = false;

  // Detour copies these parameters into each agent. Keep one owned allocation
  // so it can be released explicitly, including after repeated agent resets.
  const params = new Raw.Module.dtCrowdAgentParams();
  Object.assign(params, {
    radius, height, maxAcceleration: 10, maxSpeed: 3, collisionQueryRange: radius * 12,
    pathOptimizationRange: radius * 30, separationWeight: 1.5,
    updateFlags: 31, obstacleAvoidanceType: 0, queryFilterType: 0, userData: 0
  });

  function project(p) {
    if (disposed || !p || ![p.x, p.y, p.z].every(v => Number.isFinite(Math.fround(v)))) return null;
    const result = query.findNearestPoly(p);
    if (!result.success || !result.nearestRef || !result.isOverPoly ||
        Math.abs(result.nearestPoint.y - p.y) > 1) return null;
    return result;
  }

  function path(start, end) {
    const a = project(start), b = project(end);
    if (!a || !b) return [];
    const { success, polys } = query.findPath(a.nearestRef, b.nearestRef, a.nearestPoint, b.nearestPoint);
    try {
      // A partial corridor can still have DT_SUCCESS.
      if (!success || !polys.size || polys.get(polys.size - 1) !== b.nearestRef) return [];
      const result = query.findStraightPath(a.nearestPoint, b.nearestPoint, polys);
      const { straightPath: points, straightPathFlags, straightPathRefs, straightPathCount: n } = result;
      try {
        if (!result.success || !n || (result.status & Detour.DT_BUFFER_TOO_SMALL)) return [];
        return Array.from({ length: n }, (_, i) => ({
          x: points.get(3*i), y: points.get(3*i+1), z: points.get(3*i+2)
        }));
      } finally {
        points.destroy();
        straightPathFlags.destroy();
        straightPathRefs.destroy();
      }
    } finally {
      polys.destroy();
    }
  }

  function addAgent(position) {
    if (agents.size >= maxAgents) return null;
    const start = project(position)?.nearestPoint;
    if (!start) return null;
    const index = crowd.raw.addAgent([start.x, start.y, start.z], params);
    if (index < 0) return null;
    const agent = new CrowdAgent(crowd, index);
    const handle = {
      position: () => agents.has(handle) ? agent.position() : null,
      moveTo(target) {
        if (!agents.has(handle)) return false;
        const route = path(agent.position(), target);
        return route.length > 0 && agent.requestMoveTarget(route.at(-1));
      },
      dispose() {
        if (agents.delete(handle)) crowd.removeAgent(index);
      }
    };
    agents.add(handle);
    return handle;
  }

  return {
    path, addAgent,
    step(dt) {
      if (!disposed && Number.isFinite(dt) && dt > 0) crowd.update(dt);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const agent of agents) agent.dispose();
      Raw.destroy(params);
      // The native dtNavMeshQuery belongs to dtCrowd. Only delete the
      // JS binding's separately allocated filter and C++ wrapper here.
      Raw.destroy(query.defaultFilter.raw);
      Raw.destroy(query.raw);
      crowd.destroy();
      navMesh.destroy();
    }
  };
}
