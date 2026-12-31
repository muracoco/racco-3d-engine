// Optional WebGPU feature. The app supplies its existing renderer, TSL,
// absolute eye (metres), light direction, linear radiance and weather.
// A course owns the tables. No readback, renderer, timer or animation loop.
import { createResourceScope } from "../resources.js";

function table(T, N, owner, width, height, color) {
  const target = owner.own(new T.RenderTarget(width, height, {
    type: T.HalfFloatType, depthBuffer: false, generateMipmaps: false,
    minFilter: T.LinearFilter, magFilter: T.LinearFilter,
  }));
  const material = owner.own(new T.NodeMaterial());
  material.depthWrite = material.depthTest = material.toneMapped = false;
  material.fragmentNode = N.vec4(color, 1);
  const quad = new T.QuadMesh(material);
  return { target, material, draw(renderer) {
    renderer.setRenderTarget(target);
    quad.render(renderer);
  } };
}

// Earth-like defaults in inverse metres. Straight rays through a spherical
// shell keep grazing angles finite. Integrate only on a medium change.
export function createAtmosphere(T, N, state, {
  rayleigh = [5.80e-6, 13.56e-6, 33.10e-6], mie = 2.1e-5,
  gridCamera, gridFar,
  ozone = [0.65e-6, 1.88e-6, 0.085e-6],
} = {}) {
  const { vec2, vec3, mix, texture, screenUV: uv } = N;
  const { sun, eye, irradiance, horizon, zenith, dark } = state;
  const owner = createResourceScope();
  const molecular = vec3(...rayleigh), absorption = vec3(...ozone);
  const aerosol = N.float(mie);
  const opticalDepth = N.wgslFn(`
    fn opticalDepth(uv:vec2f, ray:vec3f, mie:f32, ozone:vec3f)->vec3f {
      let radius = 6371000.;
      let r = radius + uv.y * uv.y * 100000.;
      let mu = uv.x * uv.x;
      let exit = sqrt((radius + 100000. - r)*(radius + 100000. + r) + r*r*mu*mu) - r*mu;
      var tau = vec3f(0.);
      for (var i=0; i<32; i++) {
        let f = (f32(i)+.5)/32.;
        let s = f*f*exit;
        let h = max(0.,sqrt(r*r+s*(2.*r*mu+s))-radius);
        let extinction = ray*exp(-h/8000.)+mie*exp(-h/1200.)+ozone*max(0.,1.-abs(h-25000.)/15000.);
        tau += extinction * (2.*f*exit/32.);
      }
      return exp(-tau);
    }`);
  const trans = table(T, N, owner, 256, 64, opticalDepth(uv, molecular, aerosol, absorption));
  const read = (t, q) => texture(t.target.texture, q).level(0).rgb;
  const height = eye.y.div(100000).clamp().sqrt();
  const solar = vec2(sun.y.max(0).sqrt(), height);
  // Isotropic higher orders as a geometric series. Four cosine strata
  // estimate the probability of another collision, without sun in the key.
  let escape = vec3(0);
  for (let i = 0; i < 4; i++) {
    escape = escape.add(read(trans, vec2(Math.sqrt((i + .5) / 4), uv.y)));
  }
  const again = escape.mul(.25).oneMinus().mul(.46);
  const multi = table(T, N, owner, 32, 32,
    read(trans, uv).mul(again).div(again.oneMinus()).mul(1 / Math.PI));
  const beam = read(trans, solar);
  const diffuse = read(multi, solar);
  // Symmetric coordinates about the sun meridian. Concentrate rows at
  // the horizon and keep the solar disc out of the low-resolution table.
  const y = uv.y.mul(uv.y);
  const mu = y.mul(sun.y).add(uv.x.mul(2).sub(1)
    .mul(y.mul(y).oneMinus().max(0).sqrt()).mul(sun.y.mul(sun.y).oneMinus().max(0).sqrt()));
  const transView = read(trans, vec2(uv.y, height));
  const forward = mu.mul(-1.48).add(1.5476).max(.09).pow(-1.5).mul(.006);
  const phase = mu.mul(mu).add(1).mul(.05968).add(forward);
  const daylight = irradiance.mul(beam.mul(phase).add(diffuse)).mul(transView.oneMinus());
  const palette = mix(horizon, zenith, y.pow(.52));
  const sky = table(T, N, owner, 192, 108, palette.add(daylight.mul(dark.oneMinus())));
  function skyAt(d) {
    const cos = d.xz.dot(sun.xz).div(d.xz.length().mul(sun.xz.length()).max(.00001));
    return read(sky, vec2(cos.mul(.5).add(.5), d.y.max(0).sqrt()));
  }

  // Use a common optical column for aerial perspective. The midpoint
  // density is integrated over two equal subintervals for long slant rays.
  // Spectral extinction remains separate from the HDR source term.
  const altitudeM = eye.y.max(0);
  const scatter = molecular.mul(altitudeM.div(-8000).exp())
    .add(aerosol.mul(.91).mul(altitudeM.div(-1200).exp()));
  const extinction = scatter.add(aerosol.mul(.09).mul(altitudeM.div(-1200).exp()))
    .add(absorption.mul(altitudeM.sub(25000).abs().div(15000).oneMinus().max(0)));
  function columnAt(dir, distance) {
    const x = dir.y.mul(distance).div(-4000).clamp(-12, .45);
    return distance.mul(x.mul(.25).exp().add(x.mul(.75).exp())).mul(.5);
  }
  function illumination(dir) {
    const mu = dir.dot(sun).clamp(-1, 1);
    const forward = mu.mul(-1.2).add(1.36).pow(-1.5).mul(.038);
    return { ambient:skyAt(dir).mul(.78), direct:irradiance.mul(forward).mul(dark.oneMinus()) };
  }
  function evaluate(dir, distance) {
    const column = columnAt(dir,distance), {ambient,direct} = illumination(dir);
    return { ...segment(N, extinction, scatter, ambient.add(direct), column), column };
  }
  const grid = gridCamera && frustum(N,T,owner,gridCamera,gridFar,evaluate,extinction);
  function airAt(delta, coord, metres = delta.length()) {
    const d = metres.max(0);
    if (grid && coord) return grid.lookup(d, coord);
    return evaluate(delta.div(delta.length().max(.00001)), d);
  }

  let cold = true, elevation, altitude, darkness, intensity;
  function update(renderer, lightY, heightM, night, power) {
    const angle = Math.asin(Math.min(1, Math.max(-1, lightY)));
    if (!cold && Math.abs(angle - elevation) < Math.PI / 720 &&
        Math.abs(heightM - altitude) < 80 && Math.abs(night - darkness) < .01 &&
        Math.abs(power - intensity) < .04) return;
    const previous = renderer.getRenderTarget();
    try {
      if (cold) { trans.draw(renderer); multi.draw(renderer); }
      sky.draw(renderer);
      cold = false;
      elevation = angle; altitude = heightM; darkness = night; intensity = power;
    } finally { renderer.setRenderTarget(previous); }
  }
  return {
    ...state, beam, skyAt, update, airAt, grid, applyAir, composeAir,
    clear: { extinction, scatter, columnAt, illumination },
    segment: (t, s, J, d) => segment(N, t, s, J, d),
    tables: { transmittance: trans.target, multiple: multi.target, skyView: sky.target },
    dispose: owner.dispose,
  };
}

// A homogeneous interval. S is *premultiplied* in-scattered radiance.
// A Taylor limit avoids subtracting two nearly equal floats at the eye.
export function segment(N, extinction, scattering, radiance, metres) {
  const sigma = extinction.max(0);
  const depth = sigma.mul(metres.max(0));
  const T = depth.negate().exp();
  const weight = N.mix(depth.mul(-.5).add(1).mul(metres.max(0)),
    T.oneMinus().div(sigma.max(1e-12)), N.step(.001, depth));
  return { S: radiance.mul(scattering.max(0).min(sigma)).mul(weight), T };
}

// Optional density band between two world heights, constant beyond either
// end. Integrate the clipped linear ramp analytically. The trapezoid includes
// both constant tails, so concatenated intervals conserve optical depth.
// Avoid cancellation at grazing angles (including a horizontal ray).
function verticalColumn(eye, { bottom, top, lower, upper }) {
  if (![bottom, top, lower, upper].every(Number.isFinite) ||
      !(top > bottom) || lower < 0 || upper < 0) throw RangeError('Invalid density profile');
  const scale = 1 / (top - bottom), origin = eye.y.sub(bottom).mul(scale);
  return (ray, metres, offset) => {
    // A segment starting beyond the eye uses the same clipped ramp.
    const start = offset ? origin.add(ray.y.mul(offset).mul(scale)) : origin;
    const span = ray.y.mul(metres).mul(scale);
    const end = start.add(span);
    const high = start.max(end);
    const a = start.min(end).clamp(), b = high.clamp();
    const mean = a.add(b.sub(a).mul(high.sub(a.add(b).mul(.5))).div(span.abs().max(1e-6)));
    return mean.clamp().mul(upper - lower).add(lower).mul(metres);
  };
}

// A uniform host medium, e.g. water in a flooded space. Coefficients
// are spectral, in inverse metres. Leave the phase and the light palette
// to the caller. Both the analytic path and local grid use the same law.
export function createHomogeneousMedium(N, {
  eye, irradiance, ambient, extinction, scatter, phase = () => N.float(1), verticalDensity
}) {
  const sigma = extinction.max(0), scattering = scatter.max(0).min(sigma);
  const illumination = ray => ({ ambient, direct: irradiance.mul(phase(ray)) });
  const columnAt = verticalDensity ? verticalColumn(eye, verticalDensity) : (_,d) => d;
  const clear = { extinction:sigma, scatter:scattering, columnAt, illumination };
  if (verticalDensity) clear.columnBetween = (ray, a, b) => columnAt(ray, b.sub(a), a);
  function airAt(delta) {
    const length = delta.length();
    const dir = delta.div(length.max(.00001));
    const light = illumination(dir);
    return segment(N, sigma, scattering, light.ambient.add(light.direct), columnAt(dir, length));
  }
  return { eye, irradiance, clear, airAt };
}

export function composeAir(front, back) {
  return { S: front.S.add(front.T.mul(back.S)), T: front.T.mul(back.T) };
}

export function applyAir({ S, T }, radiance, coverage = 1) {
  return radiance.mul(T).add(S.mul(coverage));
}

// Optional reference grid. Pack 32 Z slices side by side. A stores the
// density integral in km, not grey transmission. Reconstruct spectral T
// after interpolation so all endpoints retain the same extinction law.
function frustum(N, T, owner, camera, far, evaluate, extinction) {
  const { vec2, vec4, uniform, screenUV: uv } = N;
  const slice = uv.x.mul(32);
  const q = vec2(slice.fract(), uv.y);
  const point = uniform(camera.projectionMatrixInverse).mul(vec4(q.mul(vec2(2,-2)).add(vec2(-1,1)),1,1));
  const ray = uniform(camera.matrixWorld).mul(vec4(point.xyz.normalize(),0)).xyz;
  const path = slice.floor().div(31).pow(3).mul(far);
  const { S, column } = evaluate(ray, path);
  const grid = table(T, N, owner, 1024, 32, S);
  grid.target.texture.name = 'AP 32x32x32';
  grid.material.fragmentNode = vec4(S, column.mul(.001));
  grid.lookup = (distance, coord) => {
    const k = distance.div(far).clamp().pow(1 / 3).mul(31);
    const xy = coord.clamp(.5/32, 1-.5/32);
    const sample = z => N.texture(grid.target.texture, vec2(z.add(xy.x).div(32), xy.y)).level(0);
    const data = N.mix(sample(k.floor()), sample(k.ceil()), k.fract());
    return { S: data.rgb, T: extinction.mul(-1000).mul(data.a).exp() };
  };
  return grid;
}
