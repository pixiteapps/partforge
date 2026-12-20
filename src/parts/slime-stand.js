// A slime stand: a gamepad held about 80 mm above the desk on strands of stretched goo.
// The goo helpers' reference part (partforge/organic): a thick cradle of goo holding the
// lower half of the controller, fat tongues creeping up over its edges, strands that fork
// and neck down as they fall, thin webs stretched in the forks, drips with a bulb at the
// tip, and a lobed puddle on the desk.
//
// How it fits together:
// - The gamepad is a stand-in: an implicit union of four capsules written in part
//   coordinates (no `frame`), so `implicitDistance` can read it. It is display only.
// - Top anchors sit on the pad's underside and grips (`onSurface` from points below
//   it); bottom points lie on a jittered ellipse about as wide as the pad. Both come
//   from `gooRandom(seed)`, so the whole layout is a pure function of the parameters.
// - The grip is a cradle (the pad grown by the grip thickness, below a plane through the
//   pad's sides) and `gooSkin`'s lobes and tongues on its rim. It is bulk, not a film on
//   the pad, so the seat cut goes through millimetres of goo everywhere.
// - `gooWeb` runs strands from the anchors to the ground, `gooPuddle` pools them,
//   `gooDrip`s hang from the cradle where the web is thinnest. gooWeb's membranes are cut
//   down to webs in the forks (`crotchWeb`). The strands, puddle and drips melt together
//   in one damped blend (`goo`), held near its own pieces so it lifts no free specks; the
//   webs, the blobs and the grip join it with a tight fillet.
// - `buildSlime` cuts the seat (the pad grown by the clearance) and everything below the
//   desk away with mesh booleans, after the goo is meshed: both cuts are hard and exact.
import { implicitDistance } from "partforge/geometry";
import { gooRandom, gooSheet, gooWeb, gooPuddle, gooSkin, gooDrip, goo, onSurface } from "partforge/organic";

const r3 = (v) => v.map((x) => Math.round(x * 1000) / 1000 + 0);

// ---- the held object: a stand-in gamepad, in part coordinates -----------------
// Pad-local axes: x across, y toward the bumpers, z out of the face. The pad leans back
// 25° from level, face up and toward -y, as a controller sits on a display stand.
const TILT = (65 * Math.PI) / 180, CT = Math.cos(TILT), ST = Math.sin(TILT);
const CENTER = [0, 4, 104];
const toWorld = ([x, y, z]) => [CENTER[0] + x, CENTER[1] + y * ST - z * CT, CENTER[2] + y * CT + z * ST];

/** The stand-in gamepad: a body of two bars and two grips, blended. */
export function padNode() {
  const cap = (a, b, r) => ({ kind: "capsule", a: r3(toWorld(a)), b: r3(toWorld(b)), r });
  return {
    kind: "union", k: 14, children: [
      cap([-34, 9, 0], [34, 9, 0], 17), cap([-34, -8, 0], [34, -8, 0], 17),
      cap([-50, 6, 0], [-61, -54, -9], [19, 15]), cap([50, 6, 0], [61, -54, -9], [19, 15]),
    ],
  };
}

const PAD = padNode();
const PAD_DISTANCE = implicitDistance(PAD);

// Where the goo grips: pad-local points behind the face (z < 0), over the underside and
// the grips. Each is jittered, then moved onto the pad's surface.
const TOP_SPOTS = [
  [-58, -44, -12], [58, -44, -12], [-34, -20, -17], [34, -20, -17],
  [-14, -12, -19], [14, -12, -19], [0, -26, -8], [-22, 12, -17], [24, 14, -17],
];
// A web in a fork. gooWeb fills the whole triangle between two strands and the pad (or
// the ground) with one flat sheet, which reads as a panel and is sliced ragged where it
// meets the seat or the base. Real goo films only the crotch: this keeps the part of the
// sheet near the junction `c`, out to `reach` (0..1) of each strand, with its free edge
// notched toward the junction (two sheets meeting at a pulled-in middle point), so the
// edge sags like a stretched film.
function crotchWeb(sheet, reachA, reachB, notch) {
  if (sheet.kind !== "triangle") return [sheet];
  const { a, b, c, r } = sheet;
  const along = (q, t) => q.map((v, d) => c[d] + (v - c[d]) * t);
  const a1 = along(a, reachA), b1 = along(b, reachB);
  const m = along(a1.map((v, d) => (v + b1[d]) / 2), 1 - notch);
  const out = [];
  for (const [u, v] of [[a1, m], [m, b1]]) {
    try { out.push(gooSheet(c, u, v, { r })); } catch (e) { if (!/in a line/.test(e.message)) throw e; }
  }
  return out;
}

// The cradle: the pad grown by the grip thickness, kept below a plane through the pad
// that tilts with the grips (pad-local z = RIM_Z + RIM_SLOPE·y), so the goo holds the
// whole lower half of the controller in one thick piece. The plane crosses the pad's
// sides just above their widest, so the goo wraps the lower edges, and its rim (rounded
// by the intersect's blend) is a lip of the full grip thickness.
const RIM_Z = 2, RIM_SLOPE = 0.15;
const dirWorld = ([x, y, z]) => [x, y * ST - z * CT, y * CT + z * ST];
function rimHalfspace() {
  const len = Math.hypot(RIM_SLOPE, 1);
  const n = dirWorld([0, -RIM_SLOPE / len, 1 / len]);
  const at = toWorld([0, 0, RIM_Z]);
  return { kind: "halfspace", normal: r3(n), offset: r3([n[0] * at[0] + n[1] * at[1] + n[2] * at[2]])[0] };
}
// Where the rim lifts into lobes and tongues creep up over the edge onto the face:
// pad-local points on the sides, at the rim's height.
const RIM_SPOTS = [[-30, 26, 2], [30, 25, 2], [-62, -68, -6], [62, -68, -6]];

/**
 * The layout at `p`: anchors, feet, and the goo's nodes. Pure: it reads only `p` and the
 * pad node, a module constant that names no frame.
 */
export function layout(p) {
  const rand = gooRandom(p.seed), jit = (a) => (rand() - 0.5) * 2 * a;
  // Each spot lands on the pad's surface, inside the cradle: the strands start there.
  const spots = TOP_SPOTS.map(([x, y, z]) => toWorld([x + jit(3), y + jit(3), z]));
  const top = spots.map((q) => r3(onSurface(PAD_DISTANCE, q, 0).point));
  const bottom = [];
  const FEET = 7;
  for (let i = 0; i < FEET; i++) {
    const a = (i / FEET) * Math.PI * 2 + jit(0.25), r = 0.75 + rand() * 0.35;
    bottom.push([Math.cos(a) * 62 * r, 4 + Math.sin(a) * 40 * r, 0]);
  }
  const web = gooWeb(top, bottom, {
    seed: p.seed, density: p.web, membranes: p.membranes, ends: p.ends, waist: p.waist, sheet: p.membrane / 2,
  });
  const puddle = gooPuddle(bottom, { spread: p.puddle, seed: p.seed + 1 });
  const sheets = web.sheets.flatMap((sh) => crotchWeb(sh, 0.5 + rand() * 0.25, 0.5 + rand() * 0.25, 0.3 + rand() * 0.2));

  // The grip: the cradle, and gooSkin's lobes and tongues on its rim, 0.6 of the grip
  // thickness tall, creeping up over the pad's edges onto its face.
  const rimRand = gooRandom(p.seed + 2), rj = (a) => (rimRand() - 0.5) * 2 * a;
  const rim = RIM_SPOTS.map(([x, y, z]) => r3(onSurface(PAD_DISTANCE, toWorld([x + rj(6), y + rj(3), z]), 0).point));
  const skin = gooSkin(PAD, PAD_DISTANCE, rim, { thickness: p.skin * 0.6, creep: 34, seed: p.seed + 2 });
  const cradle = {
    kind: "intersect", k: 3, children: [{ kind: "offset", d: p.skin, child: PAD }, rimHalfspace()],
  };
  const grip = { kind: "union", k: 2, children: [cradle, skin] };

  // Drips hang from the cradle's underside, from the spots farthest (on the ground plan)
  // from every strand, at least 12 mm apart. Each feature draws from its own generator,
  // so changing one control moves only it.
  const dripRand = gooRandom(p.seed + 3);
  const strandPoints = web.strands.flatMap((s) => s.points);
  const clear = (q) => Math.min(...strandPoints.map((t) => Math.hypot(t[0] - q[0], t[1] - q[1])));
  const under = [];
  for (let x = -60; x <= 60; x += 10) for (let y = -50; y <= 20; y += 10) under.push(toWorld([x, y, -40]));
  const spotsDown = under
    .map((q) => onSurface(PAD_DISTANCE, q, p.skin - 1.5))
    .filter((o) => o.normal[2] < -0.5 && Math.abs(PAD_DISTANCE(...o.point) - (p.skin - 1.5)) < 0.5)
    .map((o) => ({ q: r3(o.point), c: clear(o.point) }))
    .sort((u, v) => v.c - u.c || u.q[0] - v.q[0] || u.q[1] - v.q[1]);
  const hung = [];
  for (const s of spotsDown) {
    if (hung.length >= Math.round(p.drips)) break;
    if (hung.every((h) => Math.hypot(h[0] - s.q[0], h[1] - s.q[1]) >= 12)) hung.push(s.q);
  }
  // A drip stops with its bulb at least 1.5 mm above the desk: one resting on it would
  // touch the base cut at a single point.
  const drips = hung.flatMap((q) => {
    const length = 14 + dripRand() * 30, bulb = 2.7 + dripRand() * 0.9;
    return gooDrip(q, { length: Math.min(length, q[2] + 2 - bulb - 1.5), bulb });
  });

  // Blobs: balls of r 9 centred 3 mm up, so the base cut leaves most of each standing on
  // the puddle, beside a foot.
  const ballRand = gooRandom(p.seed + 4), bj = (a) => (ballRand() - 0.5) * 2 * a;
  const balls = [];
  for (let i = 0; i < Math.round(p.balls); i++) {
    const b = bottom[(i * 3 + 2) % bottom.length];
    balls.push({ kind: "sphere", r: 9, at: r3([b[0] * 0.9 + bj(4), b[1] * 0.9 + bj(4), 3]) });
  }
  return { top, bottom, web, sheets, puddle, grip, drips, balls };
}

/**
 * The slime's k.implicit spec at `p`: the goo before the seat and the base are cut.
 */
export function slimeSpec(p) {
  const L = layout(p);
  // The grip stays out of the wide melt: a wide blend spreads a film of goo over the pad
  // past the grip's rim.
  //
  // The melt is held within GUARD of its own pieces (a hard-edged bound, blended by 1 mm):
  // where several strands pass a little apart, the damped blend can lift a free-floating
  // speck of goo between them, and the guard is what removes it.
  const meltNodes = [...L.web.strands, ...L.puddle, ...L.drips];
  const GUARD = 0.4 * p.gooeyness;
  const melt = {
    kind: "intersect", k: 1,
    children: [goo({ melt: meltNodes, k: p.gooeyness }), { kind: "offset", d: GUARD, child: { kind: "union", children: meltNodes } }],
  };
  return {
    root: { kind: "union", k: 2, children: [melt, ...L.sheets, ...L.balls, L.grip] },
    preview: 1.2,
    resolution: 0.6,
  };
}

/** The seat: the pad grown by the clearance, as a k.implicit spec. */
export function seatSpec(p) {
  return { root: p.clearance > 0 ? { kind: "offset", d: p.clearance, child: PAD } : PAD, preview: 1.2, resolution: 0.6 };
}

/**
 * The slime: the goo with the seat and everything below the desk cut away. Both cuts are
 * mesh booleans after the goo is meshed, not nodes in its tree: a hard cut inside the tree
 * leaves sub-cell flecks wherever a surface meets it at a slant, and a corner below the
 * desk; a boolean cuts the finished mesh exactly.
 */
export function buildSlime(k, p) {
  const below = k.box({ min: [-400, -400, -200], max: [400, 400, 0] });
  return k.implicit(slimeSpec(p)).cut(k.implicit(seatSpec(p)).union(below));
}

export default {
  meta: { title: "Slime stand", units: "mm", backend: "manifold" },
  parameters: [
    { id: "slime", title: "Slime", controls: [
      { key: "seed", label: "Seed", min: 1, max: 999, step: 1, description: "A different seed lays the strands, drips and puddle out differently." },
      { key: "gooeyness", label: "Gooeyness", min: 2, max: 12, step: 0.5, description: "How far the goo melts together where strands, drips and puddle meet." },
      { key: "waist", label: "Strand thickness", unit: "mm", min: 1.2, max: 4, step: 0.1, description: "How thick a strand is at its thinnest, half way along." },
      { key: "ends", label: "Strand ends", unit: "mm", min: 2, max: 8, step: 0.1, description: "How thick a strand is where it meets the controller or the puddle." },
      { key: "web", label: "Webs", min: 0, max: 1, step: 0.05, description: "How often two strands meet and fork part way down." },
      { key: "membranes", label: "Membranes", min: 0, max: 1, step: 0.05, description: "How often a thin sheet of goo stretches across a fork." },
      { key: "puddle", label: "Puddle size", min: 0.5, max: 1.6, step: 0.05, description: "How wide the puddle spreads on the desk." },
      { key: "drips", label: "Drips", min: 0, max: 7, step: 1, description: "Drips hanging from the underside of the controller." },
      { key: "balls", label: "Blobs", min: 0, max: 4, step: 1, description: "Round blobs sitting in the puddle." },
    ] },
    { id: "fit", title: "Fit", controls: [
      { key: "skin", label: "Grip thickness", unit: "mm", min: 4, max: 14, step: 0.5, description: "How thick the goo is where it holds the controller." },
      { key: "clearance", label: "Clearance", unit: "mm", min: 0, max: 2, step: 0.1, description: "The gap between the goo and the controller, so it lifts out." },
      { key: "membrane", label: "Membrane thickness", unit: "mm", min: 2.4, max: 5, step: 0.1, description: "How thick the sheets of goo in the forks are." },
    ] },
  ],
  defaults: {
    seed: 12, gooeyness: 6, waist: 1.6, ends: 3.8, web: 0.75, membranes: 0.8, puddle: 1, drips: 4, balls: 2,
    skin: 10, clearance: 0.4, membrane: 2.4,
  },
  parts: {
    slime: {
      label: "Slime",
      display: { color: 0x7ce000 },
      build: (k, p) => buildSlime(k, p),
      views: ["stand", "held"],
    },
    pad: {
      label: "Gamepad (stand-in)",
      display: { color: 0x4a4e58 },
      exportable: false,
      build: (k) => k.implicit({ root: PAD, preview: 2, resolution: 1.5 }),
      views: ["held"],
    },
  },
  views: { stand: { label: "Stand" }, held: { label: "With gamepad" } },
  verify: {
    expect: {
      slime: { watertight: true, bounds: { min: "[*,*,-0.05..0.05]" } },
    },
  },
};
