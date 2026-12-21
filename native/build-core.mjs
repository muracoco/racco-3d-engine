import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";

const symbols = ["abi", "create_batch", "spawn", "destroy", "world_step",
  "world_prepare_render", "render_capacity", "render_count", "render_matrices",
  "query_nearby", "neighbor_ids"];
function build(name, source, mib, exports, flags = []) {
  const bytes = mib * 1024 * 1024;
  const output = "../wasm/" + name + ".wasm";
  execFileSync(process.env.CXX || "clang++", [
    "--target=wasm32", "-std=c++17", "-O3", "-mbulk-memory", "-nostdlib", "-fno-exceptions", "-fno-rtti",
    "-Wl,--no-entry", "-Wl,--strip-all", "-Wl,--export-memory",
    "-Wl,--initial-memory=" + bytes, "-Wl,--max-memory=" + bytes,
    ...flags, ...exports.map(name => "-Wl,--export=" + name), source, "-o", output
  ], { cwd: import.meta.dirname, stdio: "inherit" });
  chmodSync(new URL(output, import.meta.url), 0o644);
}

build("core", "core.cpp", 3, symbols);
const extended = [...symbols, "release_batch", "render_ids", "frustum_planes",
  "set_transform", "transform_positions"];
build("core-v2", "core-v2.cpp", 4, extended);
build("core-v2-simd", "core-v2.cpp", 4, extended, ["-msimd128"]);
const packed = extended.map(name => name === "render_matrices" ? "render_trs" : name);
build("core-trs", "core-v2.cpp", 4, packed, ["-DRACCO_PACKED"]);
build("core-trs-simd", "core-v2.cpp", 4, packed, ["-DRACCO_PACKED", "-msimd128"]);
