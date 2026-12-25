// The wiring helpers' input checks. The mechanisms domain has its own (frame.js): a domain
// may not import another, and these few lines are cheaper than a shared module in core.
import { SpecError } from "../../geometry/errors.js";

/** A thrower whose messages all start with the helper's name, then the field. */
export const failer = (op) => (field, msg) => { throw new SpecError(`${op}: ${field ? `${field}: ` : ""}${msg}`, { field }); };

export const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);

/** A value as an error prints it: JSON, except that a number JSON has no word for (NaN, Infinity) is not turned into null. */
export const show = (v) => (typeof v === "number" ? String(v) : Array.isArray(v) ? `[${Array.from(v, show).join(",")}]` : JSON.stringify(v) ?? String(v));

/** A finite [x, y, z] (copied, -0 written as 0), or a throw naming the field. */
export function vec3(fail, field, v) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => Number.isFinite(c))) fail(field, `must be [x, y, z] numbers, got ${show(v)}`);
  return [v[0] + 0, v[1] + 0, v[2] + 0];
}

/** A unit vector, or a throw for a zero-length one. */
export function unit(fail, field, v) {
  const a = vec3(fail, field, v);
  // scaled by its largest component first, or a huge vector's length overflows and it comes out zero
  const m = Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
  if (!(m > 1e-12)) fail(field, "must not be zero length");
  const b = [a[0] / m, a[1] / m, a[2] / m], l = Math.hypot(b[0], b[1], b[2]);
  return [b[0] / l, b[1] / l, b[2] / l];
}

/** A finite number (> 0 when `positive`). */
export function num(fail, field, v, { positive = false } = {}) {
  if (!Number.isFinite(v) || (positive && !(v > 0))) fail(field, `must be a ${positive ? "positive " : ""}number, got ${show(v)}`);
  return v;
}

/** The joint a crossing serves, `{ angle, range }` in degrees: where it stands now, and its whole travel. */
export function travel(fail, { angle, range }) {
  const now = num(fail, "angle", angle) + 0;
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || !(range[0] < range[1])) {
    fail("range", `must be [least, most] of the joint's angle, degrees, least first, got ${show(range)}`);
  }
  return { angle: now, range: [range[0] + 0, range[1] + 0] };
}
