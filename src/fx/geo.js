import { BoxGeometry, Euler, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardNodeMaterial,
  Quaternion, Vector3 } from "three/webgpu";
import { attribute, positionLocal, texture, varying, vec3 } from "three/tsl";
import { budget, controls, gradient, mount, randomStream, vector } from "./base.js";
import { field } from "./field.js";
import { updateInstancePrefix } from "../instance-updates.js";

export function createGeo(options = {}) {
  const { scene, source, mode = "grid", count = 180, grid = [12, 15, 1], spacing = [.26,.26,.26],
    radius = 1.6, increment = {}, jitter = {}, lookAt, seed, scale = 1, displacement = .24,
    scaleNoise = .45, scaleForce = .6, colors = [0x1d76ba, 0x79ffcd, 0xffb351] } = options;
  const level = budget(options.quality);
  const total = mode === "grid" ? Math.min(count, grid[0]*grid[1]*grid[2]) : count;
  const n = Math.max(1, Math.ceil(total*level.fraction));
  const step = typeof spacing === "number" ? new Vector3().setScalar(spacing) : vector(spacing);
  const random = randomStream(seed);
  const params = controls(options);
  const { noise, force } = field(options, params, level);
  const original = source?.material;
  const material = new MeshStandardNodeMaterial({
    map: original?.map ?? null, roughness: original?.roughness ?? .45,
    metalness: original?.metalness ?? .15, side: original?.side ?? 0
  });
  const geometry = (source?.geometry ?? source)?.clone() ?? new BoxGeometry(.16,.16,.16);
  const mesh = new InstancedMesh(geometry, material, n);
  const anchors = new InstancedBufferAttribute(new Float32Array(n*4), 4);
  geometry.setAttribute("geoCenter", anchors);
  const center = attribute("geoCenter", "vec4");
  const h = noise(center.xyz);
  const fieldOffset = force(center.xyz);
  const growth = h.mul(scaleNoise).add(fieldOffset.length().mul(scaleForce)).add(1).max(.025);
  material.positionNode = positionLocal.sub(center.xyz).mul(growth).add(center.xyz)
    .add(fieldOffset).add(vec3(0, 1, 0).mul(h).mul(displacement));
  const tint = gradient(colors, varying(center.w));
  material.colorNode = original?.map ? tint.mul(texture(original.map).rgb) : tint;
  material.emissiveNode = tint.mul(params.intensity).mul(.12);

  const pos = new Vector3(), mat = new Matrix4(), facing = new Quaternion(), up = new Vector3(0,1,0);
  const offset = vector(increment.position ?? [0,0,0]);
  const angles = vector(increment.rotation ?? [0,0,0]);
  const spread = vector(jitter.position ?? [0,0,0]);
  const rotations = [], scales = [];
  const signed = () => random()*2-1;
  const [nx,ny,nz] = grid;
  for (let i = 0; i < n; i++) {
    const u = i/Math.max(1,n-1);
    const j = Math.round(u*(total-1));
    const a = i*Math.PI*2/n;
    if (mode === "sphere") {
      const y = 1-2*(i+.5)/n, r = Math.sqrt(1-y*y), theta = i*2.399963229728653;
      pos.set(r*Math.cos(theta), y, r*Math.sin(theta)).multiplyScalar(radius);
    } else if (mode === "radial") pos.set(Math.cos(a), 0, Math.sin(a)).multiplyScalar(radius);
    else if (mode === "linear") pos.copy(step).multiplyScalar(j-(total-1)/2);
    else pos.set(j%nx-(nx-1)/2, Math.floor(j/nx)%ny-(ny-1)/2, Math.floor(j/(nx*ny))-(nz-1)/2).multiply(step);
    pos.addScaledVector(offset, j);
    pos.x += signed()*spread.x;
    pos.y += signed()*spread.y;
    pos.z += signed()*spread.z;
    anchors.setXYZW(i,pos.x,pos.y,pos.z,u);
    const scatter = jitter.rotation ?? 0;
    rotations.push(new Quaternion().setFromEuler(new Euler(angles.x*j+signed()*scatter,
      angles.y*j+signed()*scatter, angles.z*j+signed()*scatter)));
    scales.push(new Vector3().setScalar(Math.max(.001, scale + (increment.scale ?? 0)*j + signed()*(jitter.scale ?? 0))));
  }
  const target = new Vector3(), last = new Vector3(Infinity, Infinity, Infinity);
  function orient() {
    if (lookAt?.isObject3D) mesh.worldToLocal(lookAt.getWorldPosition(target));
    else if (lookAt?.isVector3) target.copy(lookAt);
    else if (lookAt) target.fromArray(lookAt);
    if (target.equals(last)) return;
    last.copy(target);
    for (let i = 0; i < n; i++) {
      pos.fromBufferAttribute(anchors, i);
      facing.identity();
      if (lookAt) facing.setFromRotationMatrix(mat.lookAt(target, pos, up));
      mesh.setMatrixAt(i, mat.compose(pos, facing.multiply(rotations[i]), scales[i]));
    }
    updateInstancePrefix(mesh.instanceMatrix, n);
  }
  const fx = mount(scene, mesh, params, lookAt ? orient : null);
  orient();
  return fx;
}
