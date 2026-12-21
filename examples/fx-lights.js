import * as T from "three/webgpu";

// Objects in the scene actually emit and occlude the sampled light.
export function fixture({ scene, owner, camera }, name) {
  const stage = new T.Group();
  scene.add(stage);
  owner.defer(() => stage.removeFromParent());
  function place(geometry, color, energy = 0) {
    const material = energy ? new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(energy) })
      : new T.MeshStandardMaterial({ color, metalness: .55, roughness: .32 });
    const mesh = new T.Mesh(owner.own(geometry), owner.own(material));
    stage.add(mesh);
    return mesh;
  }
  if (name === "lux") {
    const floor = place(new T.BoxGeometry(12, .2, 10), 0x102239);
    floor.position.y = -1.35;
    for (let i = -3; i <= 3; i++) {
      const crystal = place(new T.IcosahedronGeometry(.45, 0), 0x346481);
      crystal.position.set(i*.68, -1, .6*Math.cos(i));
      crystal.scale.y = 1+Math.cos(2*i)*.65;
    }
    const lamp = place(new T.SphereGeometry(.09, 24, 12), 0x8dfaff, 4);
    const light = owner.own(new T.SpotLight(0x64edff, 22, 4.5, .48, .44));
    light.position.set(-.7, 1.65, 0);
    lamp.position.copy(light.position);
    stage.add(light, light.target);
    return { light, move(t) { light.target.position.set(Math.sin(t)*1.6, -1.25, 0); } };
  }
  camera.position.set(0, 0, 6.4);
  camera.lookAt(0, 0, 0);
  if (name === "shine") {
    const sun = place(new T.SphereGeometry(.935, 48, 24), 0xffcb7c, 3.4);
    sun.position.z = -2;
    for (let i = 0; i < 16; i++) {
      const blade = place(new T.BoxGeometry(.15, 1.8, .3), 0x173043);
      const a = i*Math.PI/8;
      blade.position.set(Math.cos(a)*1.14, Math.sin(a)*1.14, 0);
      blade.rotation.z = a+1.23;
    }
    place(new T.SphereGeometry(.45, 40, 24), 0x172031).position.z = .45;
    return { sun, move(t) { stage.rotation.z = t*.12; sun.position.x = Math.cos(t*.8)*.4; } };
  }
  const jewels = [0x56deff, 0xff9753, 0xd089ff];
  for (let i = 0; i < 3; i++) {
    const hoop = place(new T.TorusGeometry(1.8, .024, 10, 120), 0xae9c85);
    hoop.rotation.set(1.06, .35, i*Math.PI/3);
    hoop.rotateOnWorldAxis(new T.Vector3(0,0,1), i*Math.PI/3);
    const gem = place(new T.IcosahedronGeometry(.085, 2), jewels[i], 6);
    gem.position.set(1.8, 0, 0).applyQuaternion(hoop.quaternion);
  }
  return { stage, move(t) { stage.rotation.set(.25, .38*Math.sin(t), t*.26); } };
}
