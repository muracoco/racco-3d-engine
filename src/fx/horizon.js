import { BackSide, Mesh, MeshBasicNodeMaterial, SphereGeometry } from "three/webgpu";
import { cameraProjectionMatrix, cameraViewMatrix, color, cos, equirectUV, luminance,
  mix, positionGeometry, sin, texture, uniform, vec3, vec4 } from "three/tsl";
import { budget, controls, mount, vector } from "./base.js";

// A perspective sky at infinity: w=0 removes camera translation and the
// clip-space z is fixed inside the frustum, independent of near/far planes.
export function createHorizon(options = {}) {
  const { scene, zenith = 0x0a3c96, horizon = 0xf9be86, ground = 0x2b2245,
    height = 0, softness = .22, sunDirection = [.22,.1,-1], sunSize = .025,
    sunColor = 0xffebbf, halo = .45, panorama, dusk, blend = 0, azimuth = 0,
    exposure = 1, saturation = 1 } = options;
  const segments = [16, 24, 32, 48][budget(options.quality).index];
  const params = { ...controls(options), sunDirection: uniform(vector(sunDirection)),
    blend: uniform(blend), azimuth: uniform(azimuth), exposure: uniform(exposure),
    saturation: uniform(saturation) };
  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false, depthTest: false, fog: false });
  const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(positionGeometry, 0)));
  material.vertexNode = vec4(clip.xy, clip.w.mul(.5), clip.w);
  const d = positionGeometry.normalize();
  const c = cos(params.azimuth), s = sin(params.azimuth);
  const dir = vec3(d.x.mul(c).sub(d.z.mul(s)), d.y, d.x.mul(s).add(d.z.mul(c)));
  const y = dir.y.sub(height);
  const fade = Math.max(.001, softness);
  function sky(style) {
    if (style.panorama) return texture(style.panorama, equirectUV(dir)).rgb;
    const rim = color(style.horizon ?? horizon);
    const lower = mix(color(style.ground ?? ground), rim, y.smoothstep(-fade, 0));
    return mix(lower, color(style.zenith ?? zenith), y.smoothstep(0, fade*2.5));
  }
  let rgb = sky({ panorama });
  if (dusk) rgb = mix(rgb, sky(dusk), params.blend.clamp());
  if (sunSize > 0) {
    const distance = dir.sub(params.sunDirection.normalize()).length();
    const disk = distance.smoothstep(sunSize*.94, sunSize*1.06).oneMinus();
    const glow = distance.div(sunSize*3).negate().exp().mul(halo);
    rgb = rgb.add(color(sunColor).mul(disk.mul(3).add(glow)).mul(params.intensity));
  }
  material.colorNode = mix(vec3(luminance(rgb)), rgb, params.saturation).max(0).mul(params.exposure);
  const dome = new Mesh(new SphereGeometry(1, segments, segments/2), material);
  dome.renderOrder = -10000;
  return mount(scene, dome, params);
}
