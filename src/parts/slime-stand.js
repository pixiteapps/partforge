// A slime stand: a gamepad held about 80 mm above the desk on strands of stretched goo.
// The goo helpers' reference part (partforge/organic): splats of goo gripping the
// underside of the controller, strands that fork and neck down as they fall, thin webs
// stretched in the forks, drips with a bulb at the tip, and a lobed puddle on the desk.
//
// How it fits together:
// - The gamepad is a stand-in: an implicit union of four capsules written in part
//   coordinates (no `frame`), so `implicitDistance` can read it. It is display only.
// - Top anchors sit on the pad's underside and grips (`onSurface` from points below
//   it); bottom points lie on a jittered ellipse about as wide as the pad. Both come
//   from `gooRandom(seed)`, so the whole layout is a pure function of the parameters.
// - `gooWeb` runs strands from the anchors to the ground, `gooPuddle` pools them,
//   `gooSkin` grips the pad, `gooDrip`s hang from the grip where the web is thinnest.
//   gooWeb's membranes are cut down to webs in the forks (`crotchWeb`). Everything that
//   should melt together goes in one damped blend (`goo`'s melt); the webs and the blobs
//   keep their own shape with a tight fillet (`crisp`).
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
// sheet near the junction `c`, out to `reach` (0..1) of each side, with its free edge
// notched toward the junction (two sheets meeting at a pulled-in middle point), so the
// edge sags like a stretched film. The strands curve (they meet the junction tangent to
// one another), so each far corner moves to the strand point nearest it: a corner left on
// the straight side would stand off the strand as a flat fin.
function crotchWeb(sheet, reachA, reachB, notch, strandPoints) {
  if (sheet.kind !== "triangle") return [sheet];
  const { a, b, c, r } = sheet;
  const along = (q, t) => q.map((v, d) => c[d] + (v - c[d]) * t);
  const dist = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
  const snap = (q) => strandPoints.reduce((best, t) => (dist(t, q) < dist(best, q) ? t : best), q.map((v) => v + 1e9));
  const a1 = snap(along(a, reachA)), b1 = snap(along(b, reachB));
  const m = along(a1.map((v, d) => (v + b1[d]) / 2), 1 - notch);
  const out = [];
  for (const [u, v] of [[a1, m], [m, b1]]) {
    try { out.push(gooSheet(c, u, v, { r })); } catch (e) { if (!/in a line/.test(e.message)) throw e; }
  }
  return out;
}

/**
 * The layout at `p`: anchors, feet, and the goo's nodes. Pure: it reads only `p` and the
 * pad node, a module constant that names no frame.
 */
export function layout(p) {
  const rand = gooRandom(p.seed), jit = (a) => (rand() - 0.5) * 2 * a;
  // Each spot lands on the pad's surface. The strands start there and the grip's patches
  // are centred there; the seat cut trims both, so a patch shows as a dome of goo rather
  // than a ball.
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
  const strandPoints = web.strands.flatMap((s) => s.points);
  const sheets = web.sheets.flatMap((sh) => crotchWeb(sh, 0.5 + rand() * 0.25, 0.5 + rand() * 0.25, 0.3 + rand() * 0.2, strandPoints));

  const skin = gooSkin(PAD, PAD_DISTANCE, top, { thickness: p.skin, seed: p.seed + 2 });

  // Drips hang from the goo on the pad, never from the bare pad (a drip there would be its
  // own piece once the seat is cut): from points along the grip's tongues that face down,
  // the ones farthest (on the ground plan) from every strand, at least 12 mm apart. Each
  // feature draws from its own generator, so changing one control moves only it.
  const dripRand = gooRandom(p.seed + 3);
  const clear = (q) => Math.min(...strandPoints.map((t) => Math.hypot(t[0] - q[0], t[1] - q[1])));
  const tongues = skin.children[1].children.filter((n) => n.kind === "tube");
  const spotsDown = tongues.flatMap((t) => t.points.slice(1))
    .map((q) => onSurface(PAD_DISTANCE, q, 1))
    .filter((o) => o.normal[2] < -0.5)
    .map((o) => ({ q: r3(o.point), c: clear(o.point) }))
    .sort((u, v) => v.c - u.c || u.q[0] - v.q[0]);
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
  return { top, bottom, web, sheets, puddle, skin, drips, balls };
}

/**
 * The slime's k.implicit spec at `p`: the goo before the seat and the base are cut.
 */
export function slimeSpec(p) {
  const L = layout(p);
  return {
    root: goo({
      melt: [...L.web.strands, ...L.puddle, L.skin, ...L.drips],
      crisp: [...L.sheets, ...L.balls],
      k: p.gooeyness, fillet: 2,
    }),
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
      { key: "clearance", label: "Clearance", unit: "mm", min: 0, max: 2, step: 0.1, description: "The gap between the goo and the controller, so it lifts out. 0 means the goo touches it." },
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
