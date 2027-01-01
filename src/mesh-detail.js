// Authoring only. Never instantiate a simplifier in a browser scene.
// Callers retain the complete source, collision mesh and material ranges.
import { MeshoptEncoder, MeshoptSimplifier } from "./meshopt.js";

export async function prepareMeshDetail() {
  await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
}

// Operate on one indexed material island. Lock open boundaries as well
// as caller-supplied constraints. Attributes can include normals, UVs,
// colours or bend weights; keep the original vertex records verbatim.
export function simplifyDetail({ index, positions, attributes, weights, lock,
  tolerance, fraction = .1, minimumSaving = .16, skinned = false, morph = false }) {
  if (skinned || morph || index.length < 6) return;
  const count = positions.length / 3;
  if (!Number.isInteger(count) || index.length % 3 || !weights.length ||
      attributes.length !== count * weights.length || (lock && lock.length !== count) ||
      !(tolerance > 0 && fraction > 0 && fraction < 1) || index.some(i => i >= count))
    throw RangeError("Invalid detail input");
  const [reduced, error] = MeshoptSimplifier.simplifyWithAttributes(
    index,positions,3,attributes,weights.length,weights,lock ?? null,
    Math.max(3,3*Math.floor(index.length*fraction/3)),tolerance,["LockBorder","ErrorAbsolute"]);
  if (!reduced.length || reduced.length > index.length*(1-minimumSaving) || !(error <= tolerance)) return;
  const bytes = MeshoptEncoder.encodeIndexBuffer(
    new Uint8Array(reduced.buffer, reduced.byteOffset, reduced.byteLength), reduced.length, reduced.BYTES_PER_ELEMENT);
  return { reduced, bytes, error };
}

// Deduplicate only byte-identical vertices, never just XYZ. Call on a
// detached distance mesh, not on data referenced by skins or collision.
export function compactDetail(vertices, stride, indices) {
  if (!(vertices instanceof Uint8Array) || !Number.isInteger(stride) || stride < 1 ||
      vertices.length % stride) throw RangeError("Invalid detail vertex stride");
  const remap = new Uint32Array(vertices.length/stride), unique = new Map();
  const compact = new Uint8Array(vertices.length);
  const index = Uint32Array.from(indices, source => {
    if (source >= remap.length) throw RangeError("Index outside detail mesh");
    if (!remap[source]) {
      const record = vertices.subarray(source*stride, (source+1)*stride);
      const key = String.fromCharCode(...record);
      if (!unique.has(key)) {
        compact.set(record,unique.size*stride);
        unique.set(key,unique.size+1);
      }
      remap[source] = unique.get(key);
    }
    return remap[source]-1;
  });
  return { index, count:unique.size, vertices:compact.subarray(0,unique.size*stride) };
}

// Offline chain, each reduction measured against the original and therefore
// independent of errors accumulated by previous levels. One material island.
export async function buildDetailChain(input, tiers) {
  await prepareMeshDetail();
  const chain = [{ index:input.index, error:0 }];
  let fraction = 1, tolerance = 0;
  for (const tier of tiers) {
    if (!(tier.fraction > 0 && tier.fraction < fraction && tier.tolerance > tolerance))
      throw RangeError('Expected decreasing fractions and increasing absolute errors');
    ({ fraction, tolerance } = tier);
    const next = simplifyDetail({ ...input, fraction, tolerance });
    const previous = chain.at(-1);
    if (next && next.reduced.length < previous.index.length) {
      chain.push({ index:next.reduced, bytes:next.bytes, error:Math.max(previous.error,next.error) });
    }
  }
  return chain;
}
