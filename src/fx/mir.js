import { CylinderGeometry, DoubleSide, Mesh, MeshStandardNodeMaterial, PlaneGeometry,
  Points, PointsNodeMaterial, SphereGeometry } from "three/webgpu";
import { Fn, cross, normalGeometry, normalLocal, normalView, positionGeometry, positionViewDirection,
  uniform, varying, vec3 } from "three/tsl";
import { budget, controls, gradient, mount } from "./base.js";
import { field } from "./field.js";

export function createMir(options = {}) {
  const { scene, shape = "plane", width = 5, height = 3, radius = 1.5,
    segments = [100, 64], amplitude = .42, mode = "fill", flat = false, pointSize = 2,
    colors = [0x092437, 0x239aab, 0xd2fffc], fresnel = .38, reflection = .28,
    roughness = .36, environment, fog = true } = options;
  const level = budget(options.quality);
  const [x, y] = segments.map(n => Math.max(3, Math.round(n*Math.sqrt(level.fraction))));
  const geometry = shape === "sphere" ? new SphereGeometry(radius, x, y)
    : shape === "cylinder" ? new CylinderGeometry(radius, radius, height, x, y, true)
    : new PlaneGeometry(width, height, x, y);
  const params = controls(options);
  params.amplitude = uniform(amplitude);
  const { noise } = field(options, params, level);
  const points = mode === "points";
  const material = points ? new PointsNodeMaterial({ size: pointSize, sizeAttenuation: false, fog })
    : new MeshStandardNodeMaterial({ flatShading: flat, wireframe: mode === "wireframe",
        side: DoubleSide, metalness: reflection, roughness, envMap: environment ?? null, fog });
  const p = positionGeometry, n = normalGeometry;
  const displacement = noise(p);
  material.positionNode = Fn(() => {
    // Central surface + two tangent samples, in local space, including the
    // radial normal change on spheres and cylinders. No CPU re-tessellation.
    const surface = (q, normal, h) => q.add(normal.mul(params.amplitude).mul(h));
    const center = surface(p, n, displacement).toVar();
    if (!points && !flat) {
      const ref = n.y.abs().greaterThan(.95).select(vec3(1, 0, 0), vec3(0, 1, 0));
      const tangent = cross(n, ref).normalize();
      const slope = dir => {
        const sample = p.add(dir.mul(.008));
        const normal = shape === "sphere" ? sample.normalize()
          : shape === "cylinder" ? vec3(sample.x, 0, sample.z).normalize() : n;
        return surface(sample, normal, noise(sample)).sub(center);
      };
      normalLocal.assign(cross(slope(tangent), slope(cross(n, tangent))).normalize());
    }
    return center;
  })();
  const pigment = gradient(colors, varying(displacement.mul(.58).add(.5)));
  material.colorNode = pigment;
  if (!points) {
    const rim = normalView.dot(positionViewDirection).abs().oneMinus().pow(3);
    material.emissiveNode = pigment.mul(rim.mul(fresnel).add(.065)).mul(params.intensity);
  } else material.colorNode = pigment.mul(params.intensity);
  return mount(scene, points ? new Points(geometry, material) : new Mesh(geometry, material), params);
}
