// The CLI's `sweeps:` line (bin/cli.js), one row of oracle/sweep.js at a time, as a pure
// function so a test can hold its wording. A row's `ms` is never printed.
import { pairKey, sweepContactBlocks } from "../src/framework/collide/pairs.js";
import { TOUCH_TOL_MM } from "../src/framework/collide/depth.js";
import { lineErrorWhy, limitNumbers, rangeText } from "../src/framework/lines/read.js";

const fmtV = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
const mm = (d) => `${d.toFixed(2)}mm`;
const moreText = (n) => (n > 0 ? ` (+${n} more)` : "");

/**
 * Clear with its tightest pair, then (a sweep that may touch or press in) its first allowed
 * rub deeper than TOUCH_TOL_MM, with its depth; or a contact with where it starts, its pair
 * (and, on a sweep that may touch, how deep it presses), the param driving it and (a param
 * sweep) the contact-free range; or why it stopped short. Then each declared line's drift
 * along the motion (`, rope drift 0.03mm`, or `, rope unreadable`); a cable's length is
 * fixed, so a line with a bend limit gives its tightest bend instead (`, bus bend R9.8 at 90
 * (min 12.0)`), and any other limit is named only when it is past.
 */
// The nearest piece a line touched along the motion (contacts are nearest first), with the motion
// value where it came nearest: `, rope touches post at 41.5`.
const touchText = (l) => (l.contacts?.length ? `, ${l.name} touches ${l.contacts[0].b} at ${+l.contacts[0].value.toFixed(2)}` : "");
// A clearance walk that stopped short (its budget): `, rope clearance unread: timeout`.
const unreadClearance = (l) => (l.clearanceError != null ? `, ${l.name} clearance unread: ${l.clearanceError}` : "");
const radius = (value, min) => `bend R${value.toFixed(1)}${min}`;
// A passed twist, kink or flip: `twist 400°/m at 41.5 (max 360°/m)`, no `at` at the pose. A joint
// past its range: `62.5° outside a joint's range at 0`.
const failedText = (l) => (l.limits ?? []).filter((x) => !x.ok && x.what !== "bend").map((x) => {
  const [value, max] = limitNumbers(x), at = x.at != null ? ` at ${+x.at.toFixed(2)}` : "";
  return x.what === "range" ? rangeText(x) + at : `${x.what} ${value}${at} (max ${max})`;
});
// A line along a motion: its tightest bend where it has a limit, else a rope's drift (a slack
// line's length is fixed, so its drift says nothing); then the other limits it passed. A line
// that stopped reading keeps only what it had already passed.
function motionText(l) {
  const b = l.limits?.find((x) => x.what === "bend" && !(l.error && x.ok));
  const bend = b ? [radius(b.value, ` at ${+b.at.toFixed(2)} (min ${b.limit.toFixed(1)})`)] : [];
  const lead = l.error ? ["unreadable", ...bend] : b ? bend : l.mode === "slack" ? [] : [`drift ${mm(l.drift)}`];
  return [...lead, ...failedText(l)].map((t) => `, ${l.name} ${t}`).join("");
}
export function sweepText(s) {
  const lines = (s.lines ?? []).map((l) => `${motionText(l)}${touchText(l)}${unreadClearance(l)}`);
  return rowText(s) + lines.join("");
}

/** A sweep that moves no piece in the view, read for its lines alone (measure's `lineSweeps`). */
export function lineSweepText(s) {
  return sweepText({ ...s, skipped: "moves no piece" });
}

function rowText(s) {
  if (s.skipped) return `${s.name} skipped (${s.skipped})`;
  const capped = s.capped ? " (capped)" : "";
  // contacts the row's cap left off (oracle/sweep.js capContacts) are more of them too
  const omitted = s.contactsOmitted ?? 0;
  const touching = s.clearance <= 0;
  if (s.clear) {
    const m = s.minClearance;
    // an allowed stretch that only touches (a lid resting closed) is not a rub
    const rubs = (s.contacts ?? []).filter((c) => c.allowed && c.depth > TOUCH_TOL_MM);
    const rub = rubs.length
      ? `, rub at ${fmtV(rubs[0].from)} ${pairKey(rubs[0].a, rubs[0].b)} (${mm(rubs[0].depth)}, allowed)${moreText(rubs.length - 1 + omitted)}`
      : "";
    return `${s.name} clear${m ? ` (min ${mm(m.distance)} ${pairKey(m.a, m.b)})` : ""}${rub}${capped}`;
  }
  const blocking = s.contacts.filter((x) => sweepContactBlocks(s, x));
  const c = blocking[0] ?? s.contacts[0];
  const free = s.freeRange ? `, free [${s.freeRange.map(fmtV).join(", ")}]` : "";
  const more = moreText(blocking.length - 1 + omitted);
  const deep = touching && c.depth != null ? ` (${mm(c.depth)} deep)` : "";
  return `${s.name} CONTACT at ${fmtV(c.from)} ${pairKey(c.a, c.b)}${deep}${c.unresolved ? " (unresolved)" : ""} driven by ${c.driver ?? "?"}${free}${more}${capped}`;
}

/**
 * One declared line's reading: `rope 212.40mm, bend 10.0 (min 8)` (a ratio), or a slack
 * line's bend radius, `bus 72.10mm, bend R14.2 (min 12.0)` (none when it is
 * straight), then its nearest piece
 * (`, clear 3.20mm of post`, or `, touches post` for a contact, as the sweep rows word one, or
 * `, clearance unread: timeout`), or why the line could not be read.
 */
export function lineText(l) {
  if (l.error) return `${l.name} unreadable: ${lineErrorWhy(l)}`;
  const bend = l.mode === "slack"
    ? (l.minBend != null ? `, ${radius(l.minBend, l.minBendLimit != null ? ` (min ${l.minBendLimit.toFixed(1)})` : "")}` : "")
    : l.bendRatio != null
    ? `, bend ${l.bendRatio.toFixed(1)}${l.minBendRatio != null ? ` (min ${l.minBendRatio})` : ""}`
    : "";
  const clear = l.clearanceError != null ? `, clearance unread: ${l.clearanceError}`
    : !l.clearance ? ""
      : l.contact ? `, touches ${l.clearance.b}`
        : `, clear ${mm(l.clearance.distance)} of ${l.clearance.b}`;
  const failed = failedText(l).map((t) => `, ${t}`).join("");
  return `${l.name} ${mm(l.length)}${bend}${failed}${clear}`;
}
