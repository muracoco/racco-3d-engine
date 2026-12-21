import { InstancedBufferGeometry, InstancedBufferAttribute, Mesh, OctahedronGeometry } from "three/webgpu";
import { attribute, cos, sin, normalView, positionGeometry, positionViewDirection, texture,
  uniform, varying, vec3 } from "three/tsl";
import { budget, controls, glow, gradient, mount, randomStream, vector } from "./base.js";
import { field } from "./field.js";

export function createForm(options = {}) {
  const { scene, shape = "box", dimensions = [4, 2, 2], density = [40, 20, 4],
    size = .026, disperse = 0, twist = 0, displacement = .5, sizeNoise = .6,
    opacityNoise = .45, colors = [0x1954ec, 0x46ffdf, 0xffdf91], edge = .55,
    image, imageStrength = 1, audio = 0, seed, blend } = options;
  const level = budget(options.quality);
  const random = randomStream(seed);
  const [nx, ny, nz] = density.map(n => Math.max(1, Math.round(n * Math.cbrt(level.fraction))));
  const count = nx*ny*nz, dims = vector(dimensions);
  const geometry = new InstancedBufferGeometry().copy(new OctahedronGeometry(1));
  const points = new InstancedBufferAttribute(new Float32Array(count*3), 3);
  const coords = new InstancedBufferAttribute(new Float32Array(count*3), 3);
  const axis = (i, n) => n === 1 ? .5 : i/(n-1);
  for (let i = 0; i < count; i++) {
    const x = i%nx, y = Math.floor(i/nx)%ny, z = Math.floor(i/(nx*ny));
    const u = shape === "sphere" ? x/nx : axis(x, nx), v = axis(y, ny), w = axis(z, nz);
    let a = u-.5, b = v-.5, c = w-.5;
    if (shape === "hex") a += (y%2 - .5) * .5 / nx;
    if (shape === "sphere") {
      const h = (v-.5)*Math.PI, theta = u * Math.PI*2;
      const radius = nz === 1 ? .5 : .35+w*.15;
      a = radius*Math.cos(h)*Math.sin(theta);
      b = radius*Math.sin(h);
      c = radius*Math.cos(h)*Math.cos(theta);
    }
    points.setXYZ(i, a*dims.x, b*dims.y, c*dims.z);
    coords.setXYZ(i, u, v, random());
  }
  geometry.setAttribute("basePoint", points);
  geometry.setAttribute("fieldUv", coords);
  geometry.instanceCount = count;
  const params = controls(options);
  params.audio = uniform(audio);
  params.twist = uniform(twist);
  params.disperse = uniform(disperse);
  const { noise, force } = field(options, params, level);
  const p = attribute("basePoint", "vec3"), coord = attribute("fieldUv", "vec3");
  const theta = params.twist.mul(p.y);
  const scattered = sin(vec3(93, 211, 43).mul(coord.z)).mul(params.disperse);
  const base = vec3(p.x.mul(cos(theta)).sub(p.z.mul(sin(theta))), p.y,
    p.x.mul(sin(theta)).add(p.z.mul(cos(theta)))).add(scattered);
  const n = noise(base);
  let height = n.mul(displacement).mul(params.audio.add(1));
  if (image) height = height.add(texture(image, coord.xy).level(0).r.sub(.5).mul(imageStrength));
  const direction = shape === "sphere" ? base.normalize() : vec3(0, 0, 1);
  const center = base.add(direction.mul(height)).add(force(base));
  const radius = n.mul(sizeNoise).add(1).max(.05).mul(size).mul(params.audio.add(1));
  const rim = normalView.dot(positionViewDirection).abs().oneMinus().pow(2).mul(edge);
  const phase = varying(coord.y.mul(.75).add(n.mul(.5)).add(.125));
  const tint = gradient(colors, phase).mul(params.intensity).mul(rim.add(1));
  const material = glow(tint, varying(n.mul(opacityNoise).add(.8).clamp()), blend);
  material.positionNode = center.add(positionGeometry.mul(radius));
  return mount(scene, new Mesh(geometry, material), params);
}
