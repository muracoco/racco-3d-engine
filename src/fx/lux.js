import { Color, Matrix4, Vector3 } from "three/webgpu";
import { Fn, If, Loop, dot, float, mix, sin, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { budget, controls } from "./base.js";
import { optical } from "./optics.js";

// Integrate only the segment of the light volume in front of the first
// opaque surface. The light, target and depth attachment are never copied.
export function createLux(options = {}) {
  const { light, reach, falloff = 2, feather = .36, noise = .21, depthFade = .2,
    frequency = 4.5, speed = .75 } = options;
  if (!(light?.isSpotLight || light?.isPointLight)) throw TypeError("Lux needs a spot or point light");
  const steps = [8, 14, 22, 32][budget(options.quality).index];
  const params = { ...controls(options), reach: uniform(reach ?? (light.distance || 5)),
    noise: uniform(noise), falloff: uniform(falloff), feather: uniform(feather) };
  const origin = uniform(new Vector3()), axis = uniform(new Vector3()), tint = uniform(new Color());
  const cutoff = uniform(0);
  const projection = uniform(new Matrix4());
  function track(camera) {
    camera.updateWorldMatrix(true, false);
    projection.value.copy(camera.projectionMatrixInverse);
    light.getWorldPosition(origin.value).applyMatrix4(camera.matrixWorldInverse);
    tint.value.copy(light.color).multiplyScalar(light.visible ? light.intensity : 0);
    if (reach == null) params.reach.value = light.distance || 5;
    if (light.isSpotLight) {
      light.target.getWorldPosition(axis.value).applyMatrix4(camera.matrixWorldInverse).sub(origin.value).normalize();
      cutoff.value = Math.cos(light.angle);
    }
  }
  return optical(options, params, (_, capture) => {
    const depth = capture.getViewZNode().negate();
    const ortho = capture.camera.isOrthographicCamera;
    return Fn(() => {
      const ndc = uv().mul(vec2(2, -2)).add(vec2(-1, 1));
      const far = projection.mul(vec4(ndc, 1, 1));
      const eye = ortho ? vec3(far.xy, 0) : vec3(0);
      const ray = ortho ? vec3(0,0,-1) : far.xyz.normalize();
      const wall = depth.div(ray.z.negate()).toVar();
      const center = origin.sub(eye);
      const mid = dot(center, ray);
      const radius = params.reach.max(.001);
      const chord = radius.mul(radius).sub(dot(center, center)).add(mid.mul(mid)).max(0).sqrt();
      let entry = mid.sub(chord).max(0);
      let exit = mid.add(chord).min(wall);
      if (light.isSpotLight) {
        // Clip the sphere interval to the cone for side views. Even near
        // the apex the ray now has a full set of integration samples.
        const u = dot(ray, axis), v = dot(center, axis), k = cutoff.mul(cutoff);
        const a = k.sub(u.mul(u)), b = k.mul(mid).sub(u.mul(v));
        const c = k.mul(dot(center, center)).sub(v.mul(v));
        const root = b.mul(b).sub(a.mul(c)).max(0).sqrt();
        const side = a.greaterThan(.00001);
        entry = side.select(entry.max(b.sub(root).div(a.max(.00001))), entry);
        exit = side.select(exit.min(b.add(root).div(a.max(.00001))), exit);
      }
      const stride = exit.sub(entry).max(0).div(steps).toVar();
      const scatter = float(0).toVar();
      // Depth and derivatives are resolved above the branch. Only march
      // rays with a nonempty lit segment in front of opaque geometry.
      If(stride.greaterThan(0).and(dot(tint, tint).greaterThan(0)).and(params.intensity.notEqual(0)), () => {
        Loop(steps, ({ i }) => {
          const z = entry.add(stride.mul(float(i).add(.5)));
          const offset = ray.mul(z).sub(center);
          const d = offset.length().max(.0001);
          const radial = d.div(radius).clamp();
          const extinction = radial.oneMinus().pow(params.falloff);
          const edge = params.feather.clamp(.001, 1);
          const facing = dot(offset.div(d), ray).abs().max(.001).pow(edge);
          let density = extinction.mul(mix(facing, 1, .65));
          if (light.isSpotLight) {
            const alignment = dot(offset.div(d), axis);
            density = density.mul(alignment.smoothstep(cutoff, cutoff.add(cutoff.oneMinus().mul(edge))));
          } else density = density.mul(radial.smoothstep(edge.oneMinus(), 1).oneMinus());
          const p = offset.mul(frequency);
          const phase = params.time.mul(speed);
          const fog = sin(p.x.add(sin(p.y.add(phase)))).mul(sin(p.z.sub(phase))).mul(params.noise).add(1);
          const fade = wall.sub(z).smoothstep(0, Math.max(.001, depthFade));
          scatter.addAssign(density.mul(fog.max(0)).mul(fade));
        });
      });
      return scatter.mul(stride).div(radius).mul(tint).mul(params.intensity);
    })();
  }, track);
}
