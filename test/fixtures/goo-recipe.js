// A slime stand: an object held above the desk on strands of goo. To make one for another
// object, change the four ADAPT blocks ("Recipe: a slime stand for any object").
import { implicitDistance } from "partforge/geometry";
import { gooRandom, gooWeb, gooPuddle, gooDrip, goo, onSurface, gooSection } from "partforge/organic";

// ADAPT 1. The object: capsules, boxes (`size` and `at`), spheres and triangles in part
// coordinates (mm, z up, desk at z = 0), no frames. The goo grips it; the seat is cut from it.
const OBJECT = { kind: "union", k: 12, children: [
  { kind: "capsule", a: [-34, 0, 96], b: [34, 0, 96], r: 18 },
  { kind: "capsule", a: [-48, 2, 94], b: [-58, -48, 82], r: [18, 14] },
  { kind: "capsule", a: [48, 2, 94], b: [58, -48, 82], r: [18, 14] },
] };
// ADAPT 2. Where the goo grips: 6 to 10 points a few mm below the underside, 15 to 35 mm
// apart. Each is moved onto the surface.
const ANCHORS = [[-58, -42, 64], [58, -42, 64], [-34, -6, 74], [34, -6, 74], [-12, 6, 74],
  [12, 6, 74], [0, -12, 74], [-26, 14, 74], [26, 14, 74]];
// ADAPT 3. Where the feet go: an ellipse on the desk about as wide as the object.
const FEET = { x: 0, y: -10, rx: 62, ry: 42, count: 7 };
// ADAPT 4. The grip: a ball of radius `r` at each anchor, sunk 7 mm into the object and
// dropped `drop` mm; the goo spreads over the object where the balls reach. `lid` cuts
// away the goo up to `lid` mm over the object: 15 if any anchor is under a part thinner
// than 25 mm, else 0.
const GRIP = { r: 18, drop: 8, lid: 0 };

const PREVIEW = 1.2, RESOLUTION = 0.6, SHAPES = ["oval", "ribbon", "ridged", "lobed"];
const DIST = implicitDistance(OBJECT);
const r3 = (v) => v.map((x) => Math.round(x * 1000) / 1000 + 0);

export function slimeSpec(p) {
  const rand = gooRandom(p.seed), jit = (a) => (rand() - 0.5) * 2 * a;
  const top = ANCHORS.map(([x, y, z]) => r3(onSurface(DIST, [x + jit(3), y + jit(3), z], 0).point));
  const bottom = [];
  for (let i = 0; i < FEET.count; i++) {
    const a = (i / FEET.count) * 2 * Math.PI + jit(0.25), s = 0.75 + rand() * 0.35;
    bottom.push(r3([FEET.x + Math.cos(a) * FEET.rx * s, FEET.y + Math.sin(a) * FEET.ry * s, 0]));
  }
  const web = gooWeb(top, bottom, { seed: p.seed, density: p.web, membranes: p.membranes, waist: p.waist,
    ends: p.ends, sheet: 1.6, branches: p.branches, droop: p.droop });
  // The contact: the object grown by `contact`, kept near the anchors, so each strand
  // spreads into a thin sheet stuck to the object.
  const balls = top.map((q) => {
    const n = onSurface(DIST, q, 0).normal;
    return { kind: "sphere", r: GRIP.r, at: r3([q[0] - 7 * n[0], q[1] - 7 * n[1], q[2] - 7 * n[2] - GRIP.drop]) };
  });
  const contact = { kind: "intersect", k: 6, children: [{ kind: "offset", d: p.contact, child: OBJECT },
    { kind: "union", k: 12, children: balls }] };
  // Drips: 15 mm out from an anchor, away from the feet's centre, where the surface faces
  // down and no strand is within 12 mm on the ground plan; at most `drips` of them.
  const pts = web.strands.flatMap((s) => s.points), drips = [];
  for (const q of top) {
    const d = Math.hypot(q[0] - FEET.x, q[1] - FEET.y) || 1;
    const o = onSurface(DIST, [q[0] + (15 * (q[0] - FEET.x)) / d, q[1] + (15 * (q[1] - FEET.y)) / d, q[2] - 3], 1);
    if (drips.length >= 2 * p.drips || o.normal[2] > -0.5) continue;
    if (pts.every((t) => Math.hypot(t[0] - o.point[0], t[1] - o.point[1]) >= 12)) {
      drips.push(...gooDrip(r3(o.point), { length: Math.min(20 + rand() * 30, o.point[2] - 6), r: 4, tip: 2, bulb: 4 }));
    }
  }
  // Strands redrawn with a section that is not round; branches clear of the object, as ovals.
  const minR = Math.max(PREVIEW, p.gooeyness / 8) + 0.01, floorR = Math.ceil(minR * 100) / 100;
  const sr = gooRandom(p.seed + 9), br = gooRandom(p.seed + 13);
  const strands = web.strands.map((s) => gooSection(s, { shape: SHAPES[Math.floor(sr() * 4)], flat: p.flat,
    turn: sr() * Math.PI, twist: (sr() - 0.5) * 2.4, minR }));
  const branches = web.branches.filter((b) => b.tube.points.every((q) => DIST(q[0], q[1], q[2]) >= 4))
    .flatMap((b) => [gooSection({ ...b.tube, r: b.tube.r.map((r) => Math.max(r, floorR)) },
      { shape: "oval", flat: p.flat, turn: br() * Math.PI, minR }), ...b.sheets]);
  const puddle = gooPuddle(bottom, { spread: p.puddle, seed: p.seed + 1 });
  return { root: goo({ melt: [...strands, contact, ...puddle, ...drips], crisp: [...web.sheets, ...branches],
    k: p.gooeyness, fillet: 2 }), preview: PREVIEW, resolution: RESOLUTION };
}

// The seat (the object grown by the clearance) and everything below the desk are cut away
// as mesh booleans, after the goo is meshed. With a lid, the seat is also raised in steps of
// 2 mm or less up to `lid` mm, in one union, so the steps leave no gap.
export function buildSlime(k, p) {
  const at = (d) => ({ kind: "offset", d: p.clearance, child: OBJECT, ...(d ? { at: [0, 0, d] } : {}) });
  const n = Math.ceil(GRIP.lid / 2);
  const root = n ? { kind: "union", children: Array.from({ length: n + 1 }, (_, i) => at((GRIP.lid * i) / n)) } : at(0);
  const seat = k.implicit({ root, preview: PREVIEW, resolution: RESOLUTION });
  return k.implicit(slimeSpec(p)).cut(seat.union(k.box({ min: [-400, -400, -200], max: [400, 400, 0] })));
}

const c = (key, label, min, max, step) => ({ key, label, min, max, step });
export default {
  meta: { title: "Slime stand", units: "mm", backend: "manifold" },
  parameters: [{ id: "slime", title: "Slime", controls: [
    c("seed", "Seed", 1, 999, 1), c("gooeyness", "Gooeyness", 3, 12, 0.5), c("waist", "Strand radius", 1.5, 5, 0.1),
    c("ends", "End radius", 4, 12, 0.1), c("flat", "Flatness", 0, 1, 0.05), c("web", "Webs", 0, 1, 0.05),
    c("membranes", "Membranes", 0, 1, 0.05), c("branches", "Branches", 0, 16, 1), c("droop", "Droop", 0, 0.5, 0.05),
    c("drips", "Drips", 0, 6, 1), c("puddle", "Puddle size", 0.5, 1.6, 0.05),
  ] }, { id: "fit", title: "Fit", controls: [
    c("contact", "Contact thickness", 2, 6, 0.5), c("clearance", "Clearance", 0.2, 2, 0.1),
  ] }],
  defaults: { seed: 1, gooeyness: 6, waist: 3, ends: 8, flat: 1, web: 0.75, membranes: 0.5, branches: 10, droop: 0.25,
    drips: 3, puddle: 1.2, contact: 3, clearance: 0.4 },
  parts: {
    slime: { label: "Slime", display: { color: 0x7ce000 }, build: (k, p) => buildSlime(k, p), views: ["stand", "held"] },
    object: { label: "Object (stand-in)", display: { color: 0x4a4e58 }, exportable: false,
      build: (k) => k.implicit({ root: OBJECT, preview: 2, resolution: 1.5 }), views: ["held"] },
  },
  views: { stand: { label: "Stand" }, held: { label: "With the object" } },
  verify: { expect: { slime: { watertight: true, bounds: { min: "[*,*,-0.05..0.05]" } } } },
};
