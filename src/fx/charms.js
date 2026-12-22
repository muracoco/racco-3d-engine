import { DoubleSide, DynamicDrawUsage, InstancedMesh, MeshBasicMaterial, Object3D,
  PlaneGeometry, Quaternion } from "three/webgpu";
import { updateInstanceStreams } from "../instance-updates.js";
import { budget } from "./quality.js";

export const charmPatterns = Object.freeze([
  "crown","rise","mirror","orbit","flame","drift","shoal",
  "strike","bounce","notes","halo","leaves","wall",
]);

// Attach to the actor. The offset is in upright world axes, irrespective of
// the actor's facing. Only the instances face the camera. The map is borrowed.
export function createCharms({parent, camera, map, pattern = "orbit", scale = 1,
  offset = [0,0,0], quality = "ultra", reducedMotion = false, opacity = .84, order = 20}) {
  if (!charmPatterns.includes(pattern)) throw RangeError("Unknown charm pattern");
  const tier = budget(quality).index;
  const count = pattern === "crown" ? 3 : Math.min(pattern === "flame" ? 7 : 5, [2,3,5,7][tier]);
  const material = new MeshBasicMaterial({map, side: DoubleSide, transparent: true, opacity,
    depthWrite: false, toneMapped: false});
  material.forceSinglePass = true;
  material.userData.transparentVfx = true;
  const mesh = new InstancedMesh(new PlaneGeometry(), material, count);
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  parent.add(mesh);
  const pose = new Object3D(), orientation = new Quaternion(), intensity = {value: opacity};
  let age = 0, closed = false;
  function update(dt) {
    if (closed || !Number.isFinite(dt) || dt < 0) return;
    if (!reducedMotion) age += dt;
    material.opacity = Math.min(1, Math.max(0, intensity.value));
    parent.getWorldQuaternion(mesh.quaternion).invert();
    mesh.position.fromArray(offset).applyQuaternion(mesh.quaternion);
    mesh.quaternion.multiply(camera.getWorldQuaternion(orientation));
    mesh.scale.setScalar(scale);
    const t = age;
    for (let i=0; i<count; i++) {
      const angle = i*Math.PI*2/count, side = i%2 ? -1 : 1;
      const u = ((i+.5)/count+t*.21)%1, wave = Math.sin(t*1.6+angle);
      let x = side*(2.28+.34*Math.sin(angle)), y = 3+1.6*Math.cos(angle)+wave*.18;
      let z = .25*Math.sin(angle+t), roll = wave*.14, size = .76, flip = 1;
      switch (pattern) {
        case "crown": x=(i-1)*1.23; y=5.5+.14*wave-.22*Math.abs(x); roll=-x*.23; size=i===1?1.25:.7; break;
        case "rise": y=1.15+4.4*u; size=.82*Math.sin(Math.PI*u); break;
        case "mirror": roll=side*.25; z=.6*wave; break;
        case "orbit": x=2.6*Math.cos(angle+t*.6); y=3+2.26*Math.sin(angle+t*.6); roll=angle+t*.6; break;
        case "flame": y=.55+4.35*u; size=1.12*Math.sin(Math.PI*u); x+=.12*Math.sin(17*u); break;
        case "drift": y+=.32*Math.sin(t*.48+angle); roll=.32*wave; break;
        case "shoal": x=3*Math.cos(angle+t*.7); z=1.5*Math.sin(angle+t*.7); y=1.2+.38*wave; flip=z<0?-1:1; break;
        case "strike": roll=side*(.4+.6*Math.max(0,wave)**4); break;
        case "bounce": y+=.35*Math.abs(wave); size=.85; break;
        case "notes": y=1.25+4*u; x+=.32*Math.sin(8*u); size=.94*Math.sin(Math.PI*u); break;
        case "halo": x=2.65*Math.cos(angle+t*.28); y=3+2.34*Math.sin(angle+t*.28); roll=0; break;
        case "leaves": y=5.45-4.5*u; x+=.35*wave; roll=wave*.7; size=.9*Math.sin(Math.PI*u); break;
        case "wall": x=(i-(count-1)/2)*1.15; y=1+.15*Math.abs(x)+wave*.1; roll=0; break;
      }
      pose.position.set(x,y-3.05,z);
      pose.rotation.set(0,flip<0?Math.PI:0,roll);
      pose.scale.set(size,size,1);
      pose.updateMatrix();
      mesh.setMatrixAt(i,pose.matrix);
    }
    updateInstanceStreams(mesh);
  }
  update(0);
  return {object: mesh, update, intensity, dispose() {
    if (closed) return;
    closed = true;
    mesh.removeFromParent();
    mesh.dispose();
    mesh.geometry.dispose();
    material.dispose();
  }};
}
