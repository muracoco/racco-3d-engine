import { Group, Vector3 } from "three/webgpu";
import { positionView } from "three/tsl";
import { createParticular } from "./particular.js";
import { createStarglow } from "./starglow.js";
import { aquaticPresets } from "./recipes.js";
import { budget } from "./quality.js";

// Transient accents only. Water height, contacts and animal motion belong to the host.
export function createAquatic({scene, camera, quality = "high", reducedMotion = false}) {
  const object = new Group(), pools = new Map(), zero = new Vector3();
  const {fraction} = budget(quality);
  object.name = "Aquatic";
  object.userData.transparentVfx = true;
  scene.add(object);
  const intensity = {value: 1};
  let closed = false, glint, age = 1, peak = 0;
  function emit(name, {position, velocity = zero, strength = 1, count = 12}) {
    if (closed || reducedMotion || !(strength > 0) || !Number.isFinite(strength)) return 0;
    if (!Object.hasOwn(aquaticPresets, name)) throw RangeError("Unknown aquatic preset");
    const recipe = aquaticPresets[name];
    if (name === "waterGlint") {
      glint ??= createStarglow({...recipe,scene:object,quality:"low"});
      glint.object.position.copy(position);
      age = 0;
      peak = Math.min(1,strength);
      return 1;
    }
    let pool = pools.get(name);
    if (!pool) {
      const fx = createParticular({...recipe,scene:object,quality,rate:0,inherit:.35});
      fx.object.name = name;
      const mat = fx.object.material;
      mat.opacityNode = mat.opacityNode.mul(positionView.z.negate().smoothstep(.32,1.55));
      pool = {fx, gain:fx.intensity.value};
      pools.set(name,pool);
    }
    return pool.fx.emit(Math.ceil(count*fraction*Math.min(2,strength)), position, velocity);
  }
  function update(dt) {
    if (closed || !Number.isFinite(dt) || dt < 0) return;
    for (const {fx,gain} of pools.values()) {
      fx.intensity.value = gain * intensity.value;
      fx.update(dt);
      fx.object.visible = fx.object.geometry.instanceCount > 0;
    }
    if (glint) {
      age += dt;
      glint.object.visible = age < .32;
      if (glint.object.visible) {
        glint.object.quaternion.copy(camera.quaternion);
        glint.intensity.value = peak * intensity.value * Math.sin(Math.PI * age/.32)**2;
        glint.update(dt);
      }
    }
  }
  function reset() {
    if (closed) return;
    for (const {fx} of pools.values()) fx.dispose();
    pools.clear();
    glint?.dispose();
    glint = null;
  }
  return {object,intensity,emit,update,reset,dispose(){
    reset();
    closed = true;
    object.removeFromParent();
  }};
}
