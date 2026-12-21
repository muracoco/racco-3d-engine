import { createPath } from "./path.js";

export function createStroke3D({ head = 0, tail = 0, taper = [tail, 1, 1, head], ...options }) {
  return createPath({ ...options, taper }, true);
}
