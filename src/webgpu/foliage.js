import { updateInstancePrefix } from "../instance-updates.js";
import { hemispherePair } from "./landscape.js";

// Near geometry and shadow casters stay with the caller. One opaque atlas
// draw can cover both remote sectors and the far end of the moving view.
// The atlas pair is borrowed. Apply scene fog/atmosphere only once, downstream.
export function createFoliageBatch(T, N, {
  atlas, extent, capacity, parallax = 0, staticCapacity = 0, origin = new T.Vector3(), focalPixels,
  shade = ({ albedo }) => albedo, onSubmit
}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(staticCapacity) ||
      staticCapacity < 0 || staticCapacity > capacity || typeof focalPixels !== "function") {
    throw new RangeError("Expected a finite foliage capacity and a focal length provider");
  }
  const { vec2, vec3, vec4, varying, uniform } = N;
  const center = N.attribute("crownCenter", "vec4"), view = N.attribute("crownView", "vec4");
  const position = center.xyz.sub(uniform(origin));
  const toEye = N.cameraPosition.sub(position);
  const facing = vec3(toEye.x, toEye.y.max(0), toEye.z).normalize();
  const right = vec3(facing.z, 0, facing.x.negate()).normalize(), up = facing.cross(right);
  const vertex = position.add(right.mul(N.positionGeometry.x.mul(extent[0]).mul(center.w)))
    .add(up.mul(N.positionGeometry.y.mul(extent[1]).mul(center.w)));
  const sample = hemispherePair(N, atlas, {
    parallax, direction: facing, rotation: view.x, stack: view.y, uv: N.uv(),
    projectedHeight: center.w.mul(extent[1]).mul(uniform(1).onRenderUpdate(focalPixels)).div(toEye.length().max(1))
  });
  const noise = N.hash(N.screenCoordinate.xy.dot(vec2(17, 119)));
  const span = varying(view.zw);
  const axis = varying(vec2(view.x.cos(), view.x.sin())), n = sample.normal;
  const normal = vec3(axis.x.mul(n.x).add(axis.y.mul(n.z)), n.y, axis.x.mul(n.z).sub(axis.y.mul(n.x)));
  const color = shade({ albedo: sample.albedo, center: center.xyz, normal });
  const material = new T.MeshBasicNodeMaterial({ fog: false });
  material.vertexNode = N.cameraProjectionMatrix.mul(N.cameraViewMatrix.mul(vec4(vertex, 1)));
  material.maskNode = noise.greaterThanEqual(span.x).and(noise.lessThan(span.y)).and(sample.coverage.greaterThan(.16));
  material.colorNode = color;

  // Clip the empty corners without a second transparency pass.
  const geometry = new T.InstancedBufferGeometry();
  const hull = [-.37,-.5, .37,-.5, .5,-.31, .5,.27, .22,.5, -.22,.5, -.5,.27, -.5,-.31];
  const positions = [], uvs = [];
  for (let i = 0; i < hull.length; i += 2) {
    positions.push(hull[i], hull[i+1], 0);
    uvs.push(hull[i]+.5, hull[i+1]+.5);
  }
  geometry.setIndex([0,1,2,0,2,3,0,3,4,0,4,5,0,5,6,0,6,7]);
  geometry.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new T.Float32BufferAttribute(uvs, 2));
  geometry.instanceCount = 0;
  function stream(name) {
    const a = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  }
  const centers = stream("crownCenter"), views = stream("crownView");
  const mesh = new T.Mesh(geometry, material);
  mesh.frustumCulled = mesh.visible = false;
  const ids = new Uint32Array(staticCapacity);
  let base = 0, cursor = 0, moved = false, changed = false, closed = false;

  // Optional nonzero IDs refer to immutable transforms in the static prefix.
  // A live suffix can overwrite an old static row. Invalidate that ID too.
  function append(tree, layer, lo = 0, hi = 1, id = 0) {
    if (closed || cursor >= capacity) return false;
    const i = cursor++, k = i * 4, p = centers.array, v = views.array;
    const fixed = id !== 0 && i < ids.length;
    const same = fixed && ids[i] === id;
    if (i < ids.length) ids[i] = id;
    if (!same && (fixed || p[k] !== tree.x || p[k+1] !== tree.y || p[k+2] !== tree.z || p[k+3] !== tree.h)) {
      centers.setXYZW(i, tree.x, tree.y, tree.z, tree.h);
      moved = true;
    }
    lo = Math.fround(lo);
    hi = Math.fround(hi);
    if ((!same && (fixed || v[k] !== tree.rot || v[k+1] !== layer)) || v[k+2] !== lo || v[k+3] !== hi) {
      views.setXYZW(i, tree.rot, layer, lo, hi);
      changed = true;
    }
    return true;
  }
  return {
    mesh, instanceBytes: centers.array.byteLength + views.array.byteLength,
    reset() { cursor = base = 0; },
    keepPrefix() { base = cursor; },
    begin() { cursor = base; },
    append,
    submit() {
      if (closed) return;
      const grew = cursor > geometry.instanceCount;
      geometry.instanceCount = cursor;
      mesh.visible = cursor > 0;
      if (moved || grew) updateInstancePrefix(centers, cursor);
      if (changed || grew) updateInstancePrefix(views, cursor);
      moved = changed = false;
      onSubmit?.(cursor - base);
    },
    dispose() {
      if (closed) return;
      closed = true;
      mesh.removeFromParent();
      material.dispose();
      geometry.dispose();
    }
  };
}
