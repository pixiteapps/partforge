// The wiring helpers' input checks. The mechanisms domain has its own (frame.js): a domain
// may not import another, and these few lines are cheaper than a shared module in core.
import { SpecError } from "../../geometry/errors.js";

/** A thrower whose messages all start with the helper's name, then the field. */
export const failer = (op) => (field, msg) => { throw new SpecError(`${op}: ${field ? `${field}: ` : ""}${msg}`, { field }); };

export const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);

/** A finite [x, y, z] (copied, -0 written as 0), or a throw naming the field. */
export function vec3(fail, field, v) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => Number.isFinite(c))) fail(field, `must be [x, y, z] numbers, got ${JSON.stringify(v)}`);
  return [v[0] + 0, v[1] + 0, v[2] + 0];
}

/** A unit vector, or a throw for a zero-length one. */
export function unit(fail, field, v) {
  const a = vec3(fail, field, v);
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 1e-12)) fail(field, "must not be zero length");
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** A finite number (> 0 when `positive`). */
export function num(fail, field, v, { positive = false } = {}) {
  if (!Number.isFinite(v) || (positive && !(v > 0))) fail(field, `must be a ${positive ? "positive " : ""}number, got ${JSON.stringify(v)}`);
  return v;
}
