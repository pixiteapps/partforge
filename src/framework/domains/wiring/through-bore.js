// throughBore: a cable crossing a twisting joint straight along the joint's axis. Its shape
// never changes; what the joint does to it is TWIST, the turn spread over the length between
// the two clips. So the longer the bore, the easier on the cable, and nothing else helps.
//
// The axis is the line from the first clip to the second and is not asked for: the two dirs
// have to follow it, which is also what makes sure the clips really are on it.
import { show } from "./check.js";
import { travel, rangeLimit } from "./joint.js";
import { angleBetween } from "./fixed.js";

const RAD = Math.PI / 180;
const LINE_DEG = 1; // off the line by this is a rounded coordinate; it is not reported as a kink
const MEET = 1e-6; // mm
const REL_TOL = 1e-9; // as harness.js compares its own limits

const r1 = (v) => Math.round(v * 10) / 10 + 0;
const r3 = (v) => Math.round(v * 1000) / 1000 + 0;

export const checkThroughBore = (def, fail) => ({ crossing: "throughBore", ...travel(fail, def) });

export function solveThroughBore(def, { from, to, cable, fail }) {
  const v = to.at.map((c, i) => c - from.at[i]), length = Math.hypot(...v);
  if (!(length > MEET)) fail("", `${show(from.name)} and ${show(to.name)} are at the same place — a cable twists over the length between its clips; move them apart along the axis`);
  const u = v.map((c) => c / length);
  for (const p of [from, to]) {
    const off = angleBetween(u, p.dir) / RAD;
    if (off > LINE_DEG) fail("", `the dir of ${show(p.name)} is ${r1(off)}° off the line from ${show(from.name)} to ${show(to.name)} — a cable through a bore runs straight along the twist axis; put both clips on it, their dirs along it`);
  }

  const perMetre = (deg) => (deg * 1000) / length;
  const [lo, hi] = def.range;
  const twist = perMetre(def.angle), most = perMetre(Math.max(Math.abs(lo), Math.abs(hi)));
  // the harness checks its limits for this, but a cable need not declare one
  if (!Number.isFinite(twist) || !Number.isFinite(most)) fail("", "its angle and range are too large to calculate with over so short a bore");
  const size = Math.abs(twist), within = rangeLimit(def);
  return {
    points: [from.at.slice(), to.at.slice()], length, minBend: null, minBendAt: null, twist,
    limits: [...(cable.maxTwist == null ? [] : [{ what: "twist", value: size, limit: cable.maxTwist, unit: "°/m", ok: size <= cable.maxTwist * (1 + REL_TOL) }]), within],
    report: {
      kind: "throughBore", length: r3(length), minBend: null,
      twist: r3(twist), over: { twist: r3(most) },
      inside: within.ok,
    },
  };
}
