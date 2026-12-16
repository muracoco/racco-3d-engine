// NAGI 16c552b (MIT, vendor/nagi/LICENSE.txt). Same packed height and
// horizontal displacement transform as spectral-ocean.js. A workgroup
// owns a whole row or column, so no global stage ping-pong is needed.
// Keep seeds, frequencies and every butterfly in f32. Only the buffers
// between passes use two packed pairs. This requires no shader-f16 feature.
const storage = `
// Scale by a power of two to retain small ripples on devices that flush
// half-float subnormals. Both unscaled transforms must stay below 512.
const fieldScale = 128.;
fn packField(value: vec4f) -> vec2u {
  let v = value * fieldScale;
  return vec2u(pack2x16float(v.xy), pack2x16float(v.zw));
}
fn unpackField(v: vec2u) -> vec4f {
  return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)) / fieldScale;
}
`;

const complex = storage + `
fn product(a: vec2f, b: vec2f) -> vec2f {
  return vec2f(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x);
}
fn rotate(a: vec4f, w: vec2f) -> vec4f {
  return vec4f(product(a.xy,w), product(a.zw,w));
}
var<workgroup> line: array<vec4f,256>;
// Each lane owns the two inputs of the first butterfly and both
// outputs of the last. Only the inner stages exchange data via line.
struct Pair { lo: vec4f, hi: vec4f }
fn inverseFFT(lane: u32, even: vec4f, odd: vec4f) -> Pair {
  line[lane*2u] = even + odd;
  line[lane*2u+1u] = even - odd;
  for (var width = 2u; width < 128u; width *= 2u) {
    workgroupBarrier();
    let j = lane & (width - 1u);
    let i = 2u * lane - j;
    let phase = 3.14159265359 * f32(j) / f32(width);
    let a = line[i];
    let b = rotate(line[i + width], vec2f(cos(phase),sin(phase)));
    line[i] = a + b;
    line[i + width] = a - b;
  }
  workgroupBarrier();
  let phase = 3.14159265359 * f32(lane) / 128.;
  let a = line[lane];
  let b = rotate(line[lane+128u], vec2f(cos(phase),sin(phase)));
  return Pair(a+b, a-b);
}
`;

export const horizontal = complex + `
@group(0) @binding(0) var<storage,read> seeds: array<vec4f>;
@group(0) @binding(1) var<storage,read> omega: array<f32>;
@group(0) @binding(2) var<storage,read_write> rows: array<vec2u>;
@group(0) @binding(3) var<uniform> time: vec2f;

fn evolve(x: u32, row: u32) -> vec4f {
  let index = row * 256u + x;
  let mirrored = (row & 0xffffff00u) + ((256u - (row & 255u)) & 255u);
  let opposite = seeds[mirrored * 256u + ((256u - x) & 255u)].xy;
  let seed = seeds[index];
  let k = length(seed.zw) + .0001;
  // Rebase both conjugates from immutable seeds at the 120 s boundary.
  let base = -omega[index] * time.y;
  let rotation = vec2f(cos(base),sin(base));
  let p = -omega[index] * time.x;
  let w = vec2f(cos(p),sin(p));
  let a = product(product(seed.xy, rotation), w);
  let b = product(product(opposite, rotation), w);
  let h = a + vec2f(b.x,-b.y);
  return vec4f(h * (1. + seed.z/k), vec2f(h.y,-h.x) * seed.w/k);
}

@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  // Reverse seven bits. The partner differs only in bit 7.
  let x = reverseBits(lane) >> 25u;
  let result = inverseFFT(lane, evolve(x, group.x), evolve(x + 128u, group.x));
  let base = group.x * 256u + lane;
  rows[base] = packField(result.lo);
  rows[base+128u] = packField(result.hi);
}`;

export const vertical = complex + `
@group(0) @binding(0) var<storage,read> rows: array<vec2u>;
@group(0) @binding(1) var<storage,read_write> field: array<vec2u>;
@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let base = group.y * 65536u + group.x;
  let y = reverseBits(lane) >> 25u;
  let a = unpackField(rows[base + y * 256u]);
  let b = unpackField(rows[base + (y + 128u) * 256u]);
  let result = inverseFFT(lane, a, b);
  let sign = select(-1.,1., ((lane+group.x) & 1u) == 0u);
  field[base + lane * 256u] = packField(result.lo * sign);
  field[base + (lane+128u) * 256u] = packField(result.hi * sign);
}`;

export const interpolate = storage + `
@group(0) @binding(0) var<storage,read> previous: array<vec2u>;
@group(0) @binding(1) var<storage,read> next: array<vec2u>;
@group(0) @binding(2) var outputField: texture_storage_2d<rgba16float,write>;
@group(0) @binding(3) var normalFoam: texture_storage_2d<rgba16float,write>;
struct Params { alpha:f32, amplitude:f32, domain:f32, heightLimit:f32, offset:u32 }
@group(0) @binding(4) var<uniform> params: Params;
fn displacement(p: vec2i) -> vec3f {
  let xy = vec2u(p) & vec2u(255u);
  let i = params.offset + xy.y * 256u + xy.x;
  let f = mix(unpackField(previous[i]).xyz, unpackField(next[i]).xyz, params.alpha);
  let d = vec3f(f.y*1.5,-f.x,f.z*1.5) * params.amplitude;
  if (params.heightLimit > 0.) {
    return vec3f(d.x, params.heightLimit*tanh(d.y/params.heightLimit), d.z);
  }
  return d;
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  let cell = params.domain/256.;
  let d = displacement(p);
  let dx = (displacement(p+vec2i(1,0))-displacement(p-vec2i(1,0)))/(2.*cell);
  let dz = (displacement(p+vec2i(0,1))-displacement(p-vec2i(0,1)))/(2.*cell);
  let tx = vec3f(1.,0.,0.)+dx;
  let tz = vec3f(0.,0.,1.)+dz;
  let n = normalize(cross(tz,tx));
  let eigen = .5*(tx.x+tz.z-sqrt(max((tx.x-tz.z)*(tx.x-tz.z)+4.*tx.z*tz.x,0.)));
  let compression = clamp(1.-eigen,0.,1.)*smoothstep(0.,.2,dot(n.xz,vec2f(.540302306,.841470985)));
  textureStore(outputField,p,vec4f(d.yxz,0.));
  textureStore(normalFoam,p,vec4f(n*.5+.5,1.-compression));
}`;
