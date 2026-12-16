import { chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// The same grid can run alone or share one fixed arena with other kernels.
// Source order and floating-point contraction affect reproducible output.
export function buildSpatialModule({
  output, sources = [], stackBytes = 4096, zig = process.env.ZIG || "zig"
}) {
  if (execFileSync(zig, ["version"], { encoding: "utf8" }).trim() !== "0.14.1") {
    throw Error("Use Zig 0.14.1 for the reproducible WASM build");
  }
  execFileSync(zig, ["c++", "-target", "wasm32-freestanding", "-std=c++17", "-O3",
    "-nostdlib", "-fno-exceptions", "-fno-rtti", "-fno-builtin", "-ffp-contract=off",
    "-Wl,--no-entry", "-Wl,--export=input", "-Wl,--export=starts", "-Wl,--export=output", "-Wl,--export=search",
    "-Wl,--export-memory", "-Wl,--strip-all", "-Wl,-z,stack-size=" + stackBytes,
    resolve(import.meta.dirname, "grid.cpp"), ...sources, "-o", output], { stdio:"inherit" });
  chmodSync(output, 0o644);
}
