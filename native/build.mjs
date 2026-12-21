import { chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";

// Compile only the requested application kernels. The v2 core loads separately.
// Source order and floating-point contraction affect reproducible output.
export function buildSpatialModule({
  output, sources = [], stackBytes = 4096, zig = process.env.ZIG || "zig"
}) {
  if (execFileSync(zig, ["version"], { encoding: "utf8" }).trim() !== "0.14.1") {
    throw Error("Use Zig 0.14.1 for the reproducible WASM build");
  }
  execFileSync(zig, ["c++", "-target", "wasm32-freestanding", "-std=c++17", "-O3",
    "-nostdlib", "-fno-exceptions", "-fno-rtti", "-fno-builtin", "-ffp-contract=off",
    "-Wl,--no-entry",
    "-Wl,--export-memory", "-Wl,--strip-all", "-Wl,-z,stack-size=" + stackBytes,
    ...sources, "-o", output], { stdio:"inherit" });
  chmodSync(output, 0o644);
}
