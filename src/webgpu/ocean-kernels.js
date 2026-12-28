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
// Keep the original butterfly order and f32 arithmetic. Each lane
// processes eight values, so stages 1-2, 3-5 and 6-8 can run in registers.
// Each group owns one complete 256-point line; no subgroup size assumed.
struct Quad { a: vec4f, b: vec4f, c: vec4f, d: vec4f }
fn root(index: u32) -> vec2f {
  let phase = 3.14159265359 * f32(index) / 128.;
  return vec2f(cos(phase),sin(phase));
}
fn four(i: u32, width: u32, rootIndex: u32) -> Quad {
  let a = line[i];
  let w = root(rootIndex * 2u);
  let b = rotate(line[i + width], w);
  let c = line[i + 2u * width];
  let d = rotate(line[i + 3u * width], w);
  let lo = rotate(c + d, root(rootIndex));
  let hi = rotate(c - d, root(rootIndex + 64u));
  return Quad((a + b) + lo, (a - b) + hi, (a + b) - lo, (a - b) - hi);
}
struct Octet { x: Quad, y: Quad }
// The two initial stages need only the identity and a quarter turn.
fn first(a: vec4f, b: vec4f, c: vec4f, d: vec4f) -> Quad {
  let lo = c + d;
  let hi = rotate(c - d, vec2f(0.,1.));
  return Quad((a+b)+lo, (a-b)+hi, (a+b)-lo, (a-b)-hi);
}
// Three consecutive stages. The two four-point halves and the final
// combine use roots spaced at 4x, 2x and 1x the final phase.
fn eight(i: u32, width: u32, phase: u32) -> Octet {
  let x = four(i, width, 2u * phase);
  let y = four(i + 4u*width, width, 2u * phase);
  let a = rotate(y.a, root(phase));
  let b = rotate(y.b, root(phase+32u));
  let c = rotate(y.c, root(phase+64u));
  let d = rotate(y.d, root(phase+96u));
  return Octet(Quad(x.a+a, x.b+b, x.c+c, x.d+d), Quad(x.a-a, x.b-b, x.c-c, x.d-d));
}
fn storeFour(i: u32, stride: u32, q: Quad) {
  line[i] = q.a;
  line[i + stride] = q.b;
  line[i + 2u*stride] = q.c;
  line[i + 3u*stride] = q.d;
}
fn inverseFFT(lane: u32, x: Quad, y: Quad) -> Octet {
  storeFour(8u*lane, 1u, x);
  storeFour(8u*lane+4u, 1u, y);
  workgroupBarrier();
  // Four lanes per 32-point block, each owns one residue modulo 4.
  let j = lane & 3u;
  let i = 8u*lane - 7u*j;
  let q = eight(i, 4u, 8u*j);
  storeFour(i, 4u, q.x);
  storeFour(i+16u, 4u, q.y);
  workgroupBarrier();
  return eight(lane, 32u, lane);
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

@compute @workgroup_size(32)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  // Reverse five bits. The three high bits select the other seven
  // inputs in bit-reversed order. Consecutive lanes store adjacent x.
  let x = reverseBits(lane) >> 27u;
  let result = inverseFFT(lane, first(evolve(x, group.x), evolve(x+128u, group.x),
    evolve(x+64u, group.x), evolve(x+192u, group.x)),
    first(evolve(x+32u, group.x), evolve(x+160u, group.x),
    evolve(x+96u, group.x), evolve(x+224u, group.x)));
  let base = group.x * 256u + lane;
  rows[base] = packField(result.x.a);
  rows[base+32u] = packField(result.x.b);
  rows[base+64u] = packField(result.x.c);
  rows[base+96u] = packField(result.x.d);
  rows[base+128u] = packField(result.y.a);
  rows[base+160u] = packField(result.y.b);
  rows[base+192u] = packField(result.y.c);
  rows[base+224u] = packField(result.y.d);
}`;

export const vertical = complex + `
@group(0) @binding(0) var<storage,read> rows: array<vec2u>;
@group(0) @binding(1) var<storage,read_write> field: array<vec2u>;
@compute @workgroup_size(32)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let base = group.y * 65536u + group.x;
  // Every output in this lane has the same checkerboard sign.
  let y = reverseBits(lane) >> 27u;
  let index = base + y * 256u;
  let result = inverseFFT(lane, first(unpackField(rows[index]), unpackField(rows[index + 128u*256u]),
    unpackField(rows[index + 64u*256u]), unpackField(rows[index + 192u*256u])),
    first(unpackField(rows[index + 32u*256u]), unpackField(rows[index + 160u*256u]),
    unpackField(rows[index + 96u*256u]), unpackField(rows[index + 224u*256u])));
  let sign = select(-1.,1., ((lane+group.x) & 1u) == 0u);
  field[base+lane*256u] = packField(result.x.a * sign);
  field[base+(lane+32u)*256u] = packField(result.x.b * sign);
  field[base+(lane+64u)*256u] = packField(result.x.c * sign);
  field[base+(lane+96u)*256u] = packField(result.x.d * sign);
  field[base+(lane+128u)*256u] = packField(result.y.a * sign);
  field[base+(lane+160u)*256u] = packField(result.y.b * sign);
  field[base+(lane+192u)*256u] = packField(result.y.c * sign);
  field[base+(lane+224u)*256u] = packField(result.y.d * sign);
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

// Match the linear sample at the centre of each destination texel in
// Three's 2D mip pass. Each view exposes just one power-of-two level.
export const downsample = `
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var normalFoam: texture_2d<f32>;
@group(0) @binding(3) var fieldMip: texture_storage_2d<rgba16float,write>;
@group(0) @binding(4) var normalMip: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(fieldMip);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + .5) / vec2f(size);
  textureStore(fieldMip, id.xy, textureSampleLevel(field, linearSampler, uv, 0.));
  textureStore(normalMip, id.xy, textureSampleLevel(normalFoam, linearSampler, uv, 0.));
}`;
