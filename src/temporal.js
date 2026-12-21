export function halton(index, base) {
  let f = 1,
    v = 0;
  while (index > 0) {
    f /= base;
    v += f * (index % base);
    index = Math.floor(index / base);
  }
  return v;
}
