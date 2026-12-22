// Units are world units. Visibility must never delay the simulation or collision sweep.
export function shotReveal(position, origin, eye, start = 1.6, end = 3.6) {
  const distance = Math.min(position.distanceTo(origin), eye ? position.distanceTo(eye) : Infinity);
  if (distance <= start) return 0;
  if (distance >= end) return 1;
  const t = (distance - start) / (end - start);
  return t * t * (3 - 2 * t);
}

export function shotRadius(radius, travel = Infinity, reveal = 1) {
  return Math.min(radius * 1.22, travel * 0.035) * reveal;
}
