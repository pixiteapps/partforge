// A slime stand: a gamepad held about 80 mm above the desk on strands of stretched goo.
// The goo helpers' reference part (partforge/organic): thick strands that fork and neck
// down as they fall, each spreading at the top into a thin sheet stuck to the controller,
// webs stretched in the forks, drips with a bulb at the tip, and a lobed puddle on the
// desk.
//
// How it fits together:
// - The gamepad is a stand-in: an implicit union of four capsules written in part
//   coordinates (no `frame`), so `implicitDistance` can read it. It is display only.
// - Top anchors sit on the pad's underside and grips (`onSurface` from points below
//   it); bottom points lie on a jittered ellipse about as wide as the pad. Both come
//   from `gooRandom(seed)`, so the whole layout is a pure function of the parameters.
// - `gooWeb` runs strands from the anchors to the ground and `gooPuddle` pools them. Each
//   strand is widest at its ends, and at the top it melts into a contact: a thin sheet
//   that follows the pad's surface, as pulled gum sticks (`contactNode`). `gooDrip`s hang
//   from the contacts, on the face-down spots farthest from any strand. gooWeb's
//   membranes are cut down to webs in the forks (`crotchWeb`). Everything that should
//   melt together goes in one damped blend (`goo`'s melt); the webs and the blobs keep
//   their own shape with a tight fillet (`crisp`).
// - The strands are not round: `gooSection` redraws each as two or three thinner tubes side
//   by side (an oval, a ribbon, a ridged or a lobed band), turned and twisted at random
//   from their own generator, so the rest of the layout does not move. `flat` (Flatness)
//   sets how far they go from round; at 0 they are the round tubes. A thin strand flattens
//   less, so no lobe is under two preview cells thick or swallowed by the gooeyness blend
//   (`minR`).
// - Branches (gooWeb's `branches`) are thin strands that peel off one strand and run into a
//   neighbour lower down, with a film in each crotch. Any that come within 4 mm of the pad
//   are dropped; the rest are oval sections joined with their films in `crisp`. Droop
//   (gooWeb's `droop`) lets about four in five of them hang a belly below their chord. The
//   pad rule judges the sagged path, so a sag could in principle drop a branch here; none
//   did at seeds 1 to 40 at droop 0, 0.25 and 0.5.
// - `buildSlime` cuts the seat (the pad grown by the clearance) and everything below the
//   desk away with mesh booleans, after the goo is meshed: both cuts are hard and exact.
import { implicitDistance } from "partforge/geometry";
import { gooRandom, gooSheet, gooWeb, gooPuddle, gooDrip, goo, onSurface, gooSection } from "partforge/organic";

// The goo's grids: the preview tier's cell and the print tier's.
const PREVIEW = 1.2, RESOLUTION = 0.6;
const SECTION_SHAPES = ["oval", "ribbon", "ridged", "lobed"];
const r3 = (v) => v.map((x) => Math.round(x * 1000) / 1000 + 0);
// A branch with a point closer than this to the pad is left out.
const BRANCH_PAD_CLEAR = 4;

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

// ---- where the goo holds the pad ----------------------------------------------
// Pulled goo does not end in a blob where it sticks. It flattens into a thin sheet that
// follows the surface, and the sheets of strands close together run into one. A contact
// is the pad grown by the contact thickness, kept only inside a ball around a strand's
// top. The ball's centre is sunk into the pad (CONTACT_SINK along the normal, then
// CONTACT_DROP lower), so the contact favours the underside and its edge meets the pad
// at a slant. The intersect's blend (k 6) rounds the sheet's outer edge. It is fixed at
// 6 while the contact thickness control runs 2–6 mm. A wider blend (10 was tried)
// feathers the edge down onto the pad so shallowly that the seat cut leaves specks of goo
// along it at the print grid. The balls are joined first, in a blended union (k 12), so
// neighbouring contacts make one saddle with a scalloped edge. The seat cut later removes
// everything inside the pad, which leaves a sheet `thickness` thick at most.
const CONTACT_R = 18, CONTACT_SINK = 7, CONTACT_DROP = 5;
function contactNode(top, thickness) {
  const balls = top.map((q) => {
    const n = onSurface(PAD_DISTANCE, q, 0).normal;
    return { kind: "sphere", r: CONTACT_R, at: r3([q[0] - n[0] * CONTACT_SINK, q[1] - n[1] * CONTACT_SINK, q[2] - n[2] * CONTACT_SINK - CONTACT_DROP]) };
  });
  return {
    kind: "intersect", k: 6,
    children: [{ kind: "offset", d: thickness, child: PAD }, { kind: "union", k: 12, children: balls }],
  };
}

// A web in a fork. gooWeb fills the whole triangle between two strands and the pad (or
// the ground) with one flat sheet, which reads as a panel and is sliced ragged where it
// meets the seat or the base. Real goo films only the crotch: this keeps the part of the
// sheet near the junction `c`, out to `reach` (0..1) of each side, with its free edge
// notched toward the junction (two sheets meeting at a pulled-in middle point), so the
// edge sags like a stretched film. The strands curve (they meet the junction tangent to
// one another), so each far corner moves to the nearest point of a strand that passes
// through this junction: a corner left on the straight side would stand off the strand as
// a flat fin, and a corner moved to some other strand would stretch the web across a gap.
function crotchWeb(sheet, reachA, reachB, notch, strands) {
  if (sheet.kind !== "triangle") return [sheet];
  const { a, b, c, r } = sheet;
  const same = (u, v) => u[0] === v[0] && u[1] === v[1] && u[2] === v[2];
  const strandPoints = strands.filter((s) => s.points.some((q) => same(q, c))).flatMap((s) => s.points);
  const along = (q, t) => q.map((v, d) => c[d] + (v - c[d]) * t);
  const dist = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
  if (strandPoints.length === 0) throw new Error("crotchWeb: no strand passes through the web's junction");
  const snap = (q) => strandPoints.reduce((best, t) => (dist(t, q) < dist(best, q) ? t : best));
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
  // Each spot lands on the pad's surface. A strand starts there and its contact is
  // centred there.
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
    neck: p.neck, curl: p.curl, branches: p.branches, droop: p.droop,
  });
  const puddle = gooPuddle(bottom, { spread: p.puddle, seed: p.seed + 1 });
  const strandPoints = web.strands.flatMap((s) => s.points);
  const sheets = web.sheets.flatMap((sh) => crotchWeb(sh, 0.5 + rand() * 0.25, 0.5 + rand() * 0.25, 0.3 + rand() * 0.2, web.strands));

  const contact = contactNode(top, p.contact);

  // Drips hang from the contacts, never from the bare pad (a drip there would be its own
  // piece once the seat is cut). The candidates are eight points round each anchor, 15 mm
  // out on the ground plan and 3 mm lower, moved onto the surface 1 mm off the pad. A drip
  // hangs from those that face down and stand at least 14 mm (on the ground plan) from
  // every sample point of every strand, farthest first, at least 12 mm apart: a drip among
  // the strands reads as a knot. So a crowded layout may hang fewer drips than asked.
  // The drips draw from their own generator, so the other features' random draws do not
  // move them. The strands still do: a change to `web` or `curl` moves the strands,
  // and so the spots the drips can hang from. The radius controls leave them alone.
  const dripRand = gooRandom(p.seed + 3);
  const clear = (q) => Math.min(...strandPoints.map((t) => Math.hypot(t[0] - q[0], t[1] - q[1])));
  const ring = top.flatMap((q) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const a = (i * Math.PI) / 4;
    return [q[0] + Math.cos(a) * 15, q[1] + Math.sin(a) * 15, q[2] - 3];
  }));
  const spotsDown = ring
    .map((q) => onSurface(PAD_DISTANCE, q, 1))
    .filter((o) => o.normal[2] < -0.5)
    .map((o) => ({ q: r3(o.point), c: clear(o.point) }))
    .filter((s) => s.c >= 14)
    .sort((u, v) => v.c - u.c || u.q[0] - v.q[0]);
  const hung = [];
  for (const s of spotsDown) {
    if (hung.length >= Math.round(p.drips)) break;
    if (hung.every((h) => Math.hypot(h[0] - s.q[0], h[1] - s.q[1]) >= 12)) hung.push(s.q);
  }
  // A drip stops with its bulb at least 1.5 mm above the desk: one resting on it would
  // touch the base cut at a single point.
  const drips = hung.flatMap((q) => {
    const length = 20 + dripRand() * 30, bulb = 3.4 + dripRand() * 1;
    return gooDrip(q, { length: Math.min(length, q[2] + 2 - bulb - 1.5), r: 4, tip: 2, bulb });
  });

  // Blobs: balls of r 9 centred 3 mm up, so the base cut leaves most of each standing on
  // the puddle, beside a foot.
  const ballRand = gooRandom(p.seed + 4), bj = (a) => (ballRand() - 0.5) * 2 * a;
  const balls = [];
  for (let i = 0; i < Math.round(p.balls); i++) {
    const b = bottom[(i * 3 + 2) % bottom.length];
    balls.push({ kind: "sphere", r: 9, at: r3([b[0] * 0.9 + bj(4), b[1] * 0.9 + bj(4), 3]) });
  }
  // The strands as melted: each redrawn by gooSection, with its shape, turn and twist from
  // its own generator (drawn whatever `flat` is, so Flatness moves nothing else). `web.strands`
  // stay round, since the webs and the drips are placed from their centre lines. No lobe may
  // be thinner than a preview cell (two cells across), nor than an eighth of the gooeyness
  // (the damped blend swallows a child under a quarter of its width); a strand too thin to
  // hold that at `flat` flattens less.
  const sectionRand = gooRandom(p.seed + 9);
  const minR = Math.max(PREVIEW, p.gooeyness / 8) + 0.01;
  const strands = web.strands.map((s) => {
    const shape = SECTION_SHAPES[Math.floor(sectionRand() * SECTION_SHAPES.length)];
    const turn = sectionRand() * Math.PI, twist = (sectionRand() - 0.5) * 2.4;
    return gooSection(s, { shape, flat: p.flat, turn, twist, minR });
  });
  // Branches: thin strands from one web strand to a neighbour, with films in their
  // crotches. A branch that comes within 4 mm of the pad is dropped whole: the seat cut
  // would leave it hanging, or nick it. A branch necks to 0.6–0.9 of the strand radius, so
  // at the thinnest strands its neck would be under two preview cells across: no radius
  // goes below `minR` (at the default strand radius none is that thin). Each kept branch is
  // an oval section, turned at random from a generator of its own, so asking for branches
  // moves nothing else. Branches join the goo with the crisp fillet, not the melt: melted
  // into the damped blend beside their hosts, the contact and the webs, branches under the
  // first rules closed off a bubble of air inside the goo (1.6 mm³ at seed 1 at the print
  // grid). Under the steepness rules no seed from 1 to 40 does that even in the melt; crisp
  // stays as the margin.
  const branchRand = gooRandom(p.seed + 13);
  const floorR = Math.ceil(minR * 100) / 100;
  const branches = web.branches
    .filter((b) => b.tube.points.every((q) => PAD_DISTANCE(q[0], q[1], q[2]) >= BRANCH_PAD_CLEAR))
    .map((b) => {
      const tube = { ...b.tube, r: b.tube.r.map((r) => Math.max(r, floorR)) };
      return { tube: gooSection(tube, { shape: "oval", flat: p.flat, turn: branchRand() * Math.PI, minR }), sheets: b.sheets };
    });
  return { top, bottom, web, strands, sheets, branches, puddle, contact, drips, balls };
}

/**
 * The slime's k.implicit spec at `p`: the goo before the seat and the base are cut.
 */
export function slimeSpec(p) {
  const L = layout(p);
  return {
    root: goo({
      melt: [...L.strands, L.contact, ...L.puddle, ...L.drips],
      crisp: [...L.sheets, ...L.balls, ...L.branches.flatMap((b) => [b.tube, ...b.sheets])],
      k: p.gooeyness, fillet: 2,
    }),
    preview: PREVIEW,
    resolution: RESOLUTION,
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
      // Not below 3: at 2 and 2.5 the blend still leaves small closed bubbles of air inside
      // the goo where a branch, a fork's films and a strand meet (0.230, seeds 1-5, 8, 12, 17,
      // 23, 26, 30, 33, 36, 38, 40: at 2, seeds 2, 5, 8, 36 and 38; at 2.5, seeds 4 and 8,
      // up to 11 mm³ at the print grid). At 3 none of them leaves one at either grid.
      { key: "gooeyness", label: "Gooeyness", min: 3, max: 12, step: 0.5, description: "How far the goo melts together where strands, drips and puddle meet." },
      { key: "waist", label: "Strand radius", unit: "mm", min: 1.5, max: 5, step: 0.1, description: "The radius of a strand at its thinnest point (see Neck position). A strand set to 3 is about 6 mm across there." },
      { key: "ends", label: "End radius", unit: "mm", min: 4, max: 12, step: 0.1, description: "The radius of a strand where it meets the controller or the puddle." },
      { key: "flat", label: "Flatness", min: 0, max: 1, step: 0.05, description: "How far strands flatten from round into ribbons and ridged bands. 0 gives round strands. Thin strands flatten less." },
      { key: "neck", label: "Neck position", min: 0.1, max: 0.9, step: 0.01, description: "Where each strand is thinnest, as a fraction of its length measured down from its top." },
      { key: "curl", label: "Curl", min: 0, max: 0.6, step: 0.05, description: "How hard strands bend where they fork." },
      { key: "puddle", label: "Puddle size", min: 0.5, max: 1.6, step: 0.05, description: "How wide the puddle spreads on the desk." },
      { key: "drips", label: "Drips", min: 0, max: 7, step: 1, description: "Drips hanging from the underside of the controller." },
      { key: "balls", label: "Blobs", min: 0, max: 4, step: 1, description: "Round blobs sitting in the puddle." },
    ] },
    { id: "web", title: "Web", controls: [
      { key: "web", label: "Webs", min: 0, max: 1, step: 0.05, description: "How often two strands meet and fork part way down." },
      { key: "membranes", label: "Membranes", min: 0, max: 1, step: 0.05, description: "How often a thin sheet of goo stretches across a fork." },
      { key: "branches", label: "Branches", min: 0, max: 16, step: 1, description: "The most thin strands that peel off one strand and run into a neighbour lower down. Crowded strands get fewer." },
      { key: "droop", label: "Droop", min: 0, max: 0.5, step: 0.05, description: "How far some branches sag below the line between their ends, as goo hanging under its own weight. About one in five hangs straight." },
    ] },
    { id: "fit", title: "Fit", controls: [
      { key: "contact", label: "Contact thickness", unit: "mm", min: 2, max: 6, step: 0.5, description: "How thick the sheet of goo is where it sticks to the controller." },
      { key: "clearance", label: "Clearance", unit: "mm", min: 0, max: 2, step: 0.1, description: "The gap between the goo and the controller, so it lifts out. 0 means the goo touches it." },
      { key: "membrane", label: "Membrane thickness", unit: "mm", min: 2.4, max: 5, step: 0.1, description: "How thick the sheets of goo in the forks are." },
    ] },
  ],
  defaults: {
    seed: 12, gooeyness: 6, waist: 3, ends: 8, flat: 1, neck: 0.38, curl: 0.35, web: 0.75, membranes: 0.8, branches: 10, droop: 0.25, puddle: 1.2, drips: 4, balls: 2,
    contact: 3, clearance: 0.4, membrane: 3.2,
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
