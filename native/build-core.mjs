import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";

const bytes = 3 * 1024 * 1024;
const symbols = ["abi", "create_batch", "spawn", "destroy", "world_step",
  "world_prepare_render", "render_capacity", "render_count", "render_matrices",
  "query_nearby", "neighbor_ids"];
const output = "../wasm/core.wasm";
execFileSync(process.env.CXX || "clang++", [
  "--target=wasm32", "-std=c++17", "-O3", "-mbulk-memory", "-nostdlib", "-fno-exceptions", "-fno-rtti",
  "-Wl,--no-entry", "-Wl,--strip-all", "-Wl,--export-memory",
  "-Wl,--initial-memory=" + bytes, "-Wl,--max-memory=" + bytes,
  ...symbols.map(name => "-Wl,--export=" + name), "core.cpp", "-o", output
], { cwd: import.meta.dirname, stdio: "inherit" });
chmodSync(new URL(output, import.meta.url), 0o644);
