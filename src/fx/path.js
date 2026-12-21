import { CatmullRomCurve3, DataTexture, DoubleSide, Euler, FloatType, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, PlaneGeometry, Quaternion, RGBAFormat, SphereGeometry, Vector3 } from "three/webgpu";
import { attribute, cameraPosition, cos, cross, float, int, ivec2, mix, modelWorldMatrixInverse,
  mx_fractal_noise_float, positionGeometry, sin, texture, uniform, uv, varying, vec2, vec4 } from "three/tsl";
import { budget, controls, curve, glow, gradient, mount, vector } from "./base.js";

// Only the centreline and transported frame change when a live trail moves.
// Fetch texels explicitly: float linear filtering is optional in WebGL2.
function pathTable(initial, divisions, loop) {
  const width = divisions+1;
  const data = new Float32Array(width*3*4);
  const table = new DataTexture(data, width, 3, RGBAFormat, FloatType);
  const sampler = texture(table);
  const path = new CatmullRomCurve3([], loop);
  const p = new Vector3();
  function fill() {
    path.updateArcLengths();
    const { tangents, normals } = path.computeFrenetFrames(divisions, loop);
    for (let i = 0; i <= divisions; i++) {
      path.getPointAt(i/divisions, p).toArray(data, i*4);
      tangents[i].toArray(data, (i + width)*4);
      normals[i].toArray(data, (i + 2*width)*4);
    }
    table.needsUpdate = true;
  }
  function setPath(points) {
    if (points.length < (loop ? 3 : 2)) throw RangeError("Not enough path points");
    path.points = points.map(vector);
    fill();
  }
  function pushPoint(point) {
    const next = vector(point);
    if (next.distanceToSquared(path.points.at(-1)) < 1e-10) return;
    path.points.shift();
    path.points.push(next);
    fill();
  }
  function sample(u, row) {
    const x = u.mul(divisions);
    const a = int(x.floor().min(divisions-1));
    const get = i => sampler.load(ivec2(i, row)).xyz;
    return mix(get(a), get(a.add(1)), x.sub(float(a)));
  }
  setPath(initial);
  return { sample, setPath, pushPoint, dispose: () => table.dispose() };
}

const tau = 2*Math.PI;
export function createPath(options, stroke) {
  const { scene, points, loop = false, segments = 128, section = "tube", sides = 12,
    repeat = {}, start = 0, end = 1, offset = 0, speed = 0, thickness = .06,
    taper = [0, .9, 1, .9, 0], feather = .55, colors = [0x208dff, 0x75fff5, 0xffdfbe],
    displacement = 0, frequency = 2, flow = 1, uvSpeed = 0, map, fresnel = .75, blend } = options;
  const { count = 1, rotation = [0,0,0], position = [0,0,0], scale = 1,
    timeOffset = 0, decay = .82 } = repeat;
  const level = budget(options.quality);
  const divisions = Math.max(8, Math.round(segments * Math.sqrt(level.fraction)));
  const table = pathTable(points, divisions, loop);
  const copies = Math.max(1, Math.ceil(count*level.fraction));
  const ribbon = stroke || section === "ribbon";
  const beads = !stroke && section === "spheres";
  const resolution = section === "polygon" ? sides : Math.round(sides*Math.sqrt(level.fraction));
  const base = beads ? new SphereGeometry(1, 8+level.index*2, 6+level.index)
    : new PlaneGeometry(1, 1, divisions, ribbon ? 1 : Math.max(3, resolution));
  const geometry = new InstancedBufferGeometry().copy(base);
  const rows = beads ? divisions + (loop ? 0 : 1) : 1;
  const instances = rows*copies;
  geometry.instanceCount = instances;
  const shift = new InstancedBufferAttribute(new Float32Array(instances*4), 4);
  const quat = new InstancedBufferAttribute(new Float32Array(instances*4), 4);
  const info = new InstancedBufferAttribute(new Float32Array(instances*3), 3);
  const rot = vector(rotation), move = vector(position), q = new Quaternion(), euler = new Euler();
  for (let i = 0; i < instances; i++) {
    const j = Math.floor(i/rows);
    q.setFromEuler(euler.set(rot.x*j, rot.y*j, rot.z*j));
    quat.setXYZW(i, q.x,q.y,q.z,q.w);
    shift.setXYZW(i, move.x*j, move.y*j, move.z*j, scale**j);
    info.setXYZ(i, j*timeOffset, decay**j, (i%rows)/divisions);
  }
  geometry.setAttribute("pathShift", shift);
  geometry.setAttribute("pathRotation", quat);
  geometry.setAttribute("pathStyle", info);
  const transform = attribute("pathShift", "vec4"), rotationQ = attribute("pathRotation", "vec4");
  const style = attribute("pathStyle", "vec3");
  const rotate = p => p.add(cross(rotationQ.xyz, cross(rotationQ.xyz, p).add(p.mul(rotationQ.w))).mul(2));
  const params = controls(options);
  params.start = uniform(start);
  params.end = uniform(end);
  params.offset = uniform(offset);
  params.thickness = uniform(thickness);
  const clock = params.time.add(style.x);
  const u = beads ? style.z : uv().x;
  const sample = mix(params.start, params.end, u).add(params.offset).add(clock.mul(speed));
  const along = loop ? sample.fract() : sample.clamp();
  const center = rotate(table.sample(along, 0)).mul(transform.w).add(transform.xyz);
  const tangent = rotate(table.sample(along, 1)).normalize();
  const normal = rotate(table.sample(along, 2)).normalize();
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.sub(center).normalize();
  let sectionVector, rim;
  if (ribbon) {
    const side = cross(eye, tangent);
    const frame = stroke ? side.length().lessThan(.0001).select(normal, side.normalize()) : normal;
    sectionVector = frame.mul(uv().y.mul(2).sub(1));
    rim = cross(frame, tangent).dot(eye).abs().oneMinus();
  } else {
    const a = uv().y.mul(tau);
    sectionVector = beads ? positionGeometry
      : normal.mul(cos(a)).add(cross(tangent, normal).mul(sin(a)));
    rim = sectionVector.dot(eye).abs().oneMinus();
  }
  let point = center;
  if (displacement) {
    const n = mx_fractal_noise_float(center.mul(frequency).add(clock.mul(flow)), level.index+1);
    point = point.add(normal.mul(n).mul(displacement));
  }
  const radius = curve(taper, u).mul(params.thickness).mul(transform.w);
  const phase = varying(u), scroll = phase.sub(params.time.add(style.x).mul(uvSpeed));
  const profile = stroke ? uv().y.mul(2).sub(1).abs().smoothstep(1-Math.max(.001, feather), 1).oneMinus() : float(1);
  let rgb = gradient(colors, phase).mul(params.intensity);
  if (map) rgb = rgb.mul(texture(map, vec2(scroll, uv().y)).rgb);
  else if (uvSpeed) rgb = rgb.mul(scroll.mul(tau*4).cos().mul(.28).add(.72));
  if (!stroke) rgb = rgb.mul(varying(rim.pow(3)).mul(fresnel).add(.55));
  const material = glow(rgb, profile.mul(style.y), blend);
  material.positionNode = point.add(sectionVector.mul(radius));
  material.side = DoubleSide;
  material.forceSinglePass = true;
  const fx = mount(scene, new Mesh(geometry, material), params, null, table.dispose);
  fx.setPath = points => { if (!fx.disposed) table.setPath(points); };
  fx.pushPoint = point => { if (!fx.disposed) table.pushPoint(point); };
  return fx;
}
