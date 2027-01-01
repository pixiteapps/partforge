// A posable hand with skin: the organic domain's reference part for strokes on a k.subdiv
// body ("Drawing on the surface" in docs/domains/organic.md). The limbs, the pose controls
// and the handles are the cage hand's (./cage-hand.js). This file gives its cage a fuller
// shape and draws the skin.
//
// The skin is drawn once, on the straight hand, from the anatomy: one function for a
// finger's back, one for its palm side, one for a nail, and one each for the back of the
// hand and the palm. The strokes on the digits are the pattern to copy: each is placed from
// a joint, so all five digits share the functions, and a few numbers per digit keep any two
// from looking alike. The lines on the back and the palm belong to this one hand, so they
// are placed by hand, point by point.
import { cage } from "partforge/organic";
import handPart, { cageHand, HAND_SKIN } from "./cage-hand.js";

const FINGERS = ["index", "middle", "ring", "pinky"];
const DIGITS = [...FINGERS, "thumb"];

/**
 * The cage hand's cage with a hand's softer outline. `posed` maps each digit to its posed
 * limb; without it the hand is straight, which is what the strokes are drawn on.
 */
export function skinCage(make, posed) {
  const c = cageHand(make, null);
  // A forearm, and an oval one: the two narrow sides come in at their edges, and the hollow
  // that runs down the palm stops at the wrist.
  c.extrude(c.faces("arm:"), { by: 22, scale: [1.04, 1, 1], id: "forearm" });
  for (const ring of ["wrist", "arm", "forearm"]) {
    c.scale(c.faces(`${ring}.s`, { facing: "-y" }), [1, 0.2, 1], { about: [0, -20, 0] });
    c.scale([`${ring}.s0`, `${ring}.s8`], [1, 0.8, 1]);
  }
  c.move("wrist.s8", [3, 0, 0]);
  // The ball of the thumb runs into the wrist in one slope.
  c.move("thenar.s1", [0, 0, 5]);
  c.move("thenarWeb.s1", [3, 0, -4]);
  c.move(["-y:3,0", "-y:3,1"], [0, -1.5, 0]);
  // The back of the hand is a little domed.
  c.move(["+y:2,1", "+y:3,1", "+y:4,1"], [0, 1, 0]);
  // The webs between the fingers are thin, so a groove runs down into the palm from each.
  c.scale(["knuckle:1", "knuckle:3", "knuckle:5"], [1, 0.6, 1]);
  // Last, since no shape move may follow it: the cage hand's own skin.
  if (posed) c.skin(DIGITS.map((n) => posed[n]), HAND_SKIN);
  return c;
}

const STRAIGHT = skinCage(cage, null);
const REST = handPart.derive(Object.fromEntries(Object.keys(handPart.defaults).map((key) => [key, 0])));

// ---- The skin. Sizes are mm. Everything below is drawn on the straight hand. ----

// What makes each digit its own: how wide it is against the index, how its creases tilt, and
// a `seed` for the small differences in spacing and length. `rows` and `long` are how many
// creases cross a finger's middle knuckle, and which of them runs out past the others.
const DIGIT = {
  index:  { size: 1,    tilt: 0.10,  seed: 1,  rows: 7, long: 2 },
  middle: { size: 1.02, tilt: -0.03, seed: 2,  rows: 8, long: 5 },
  ring:   { size: 0.97, tilt: -0.09, seed: 5,  rows: 7, long: 4 },
  pinky:  { size: 0.82, tilt: -0.14, seed: 8,  rows: 6, long: 1 },
  thumb:  { size: 1.2,  tilt: 0.06,  seed: 11 },
};
// The i-th of a digit's uneven numbers, -1 to 1: the same ones in every build.
const uneven = (seed, i) => Math.sin(seed * 12.9 + i * 4.7);

const fold = (name, from, path, width, depth, wobble = 0.35) => ({ kind: "fold", name, from, path, width, depth, wobble });
const soft = (name, from, path, width, height) => ({ kind: "soft", name, from, path, width, height, wobble: 0.15 });

// A place on a digit: `across` and `along` mm from one of its joints. `back` and `palm` are
// the sides to draw from.
function sides(name) {
  const joint = (which) => REST[name].bones.joints.find((j) => j.name === `${name}.${which}`).rest;
  const { x, z } = joint(name === "thumb" ? "ip" : "dip");
  return {
    back: z, palm: z.map((v) => -v),
    on: (which, points) => {
      const { origin, y } = joint(which);
      return points.map(([across, along]) => origin.map((v, i) => v - across * x[i] + along * y[i]));
    },
  };
}

// The creases over a knuckle, on the back: uneven rows round the joint, bowed away from it,
// some broken in two. The `long` row is shallow and runs out past the others. The narrowest
// folds set the triangle count, so nothing here is narrower than 3 mm.
function knuckleFolds(name, which, { rows, step, reach, depth, long }) {
  const { size, tilt, seed } = DIGIT[name], { back, on } = sides(name);
  const middle = (rows - 1) / 2;
  return Array.from({ length: rows }, (_, i) => {
    const t = (i - middle) / middle, u = uneven(seed, i), v = uneven(seed, i + 9), stray = i === long;
    const along = (i - middle + 0.3 * u) * step, half = reach * size * (stray ? 1.22 : (1 - 0.3 * t * t) * (1 + 0.16 * v));
    const at = (x) => [x * half + (stray ? 0 : u), along - 1.6 * t * x * x + tilt * x * half];
    const line = (n, xs, d) => ({ ...fold(`${name} ${which} crease ${i + 1}${n}`, back, on(which, xs.map(at)), 3.2 + 0.6 * (1 - t * t), d), fade: 0.5 });
    const d = depth * (stray ? 0.6 : (1 - 0.4 * Math.abs(t)) * (1 + 0.2 * v));
    if (stray || i % 2 === 0) return [line("", [-1, -0.4, 0.3, 1], d)];
    const gap = 0.5 * uneven(seed, i + 5);
    return [line("a", [-1, -0.6, gap + 0.1], d), line("b", [gap - 0.15, 0.65, 1], 0.8 * d)];
  }).flat();
}

function fingerBack(name, open) {
  const { size, seed, rows, long } = DIGIT[name], { back, on } = sides(name);
  return [
    soft(`${name} knuckle pad`, back, on("pip", [[0, -10], [0, 10]]), 15 * size, 0.6),
    ...knuckleFolds(name, "pip", { rows, step: 2.7, reach: 7, long, depth: 0.46 * open }),
    ...knuckleFolds(name, "dip", { rows: rows - 3, long: seed % 2, step: 2.3, reach: 5.4, depth: 0.28 * open }),
  ];
}

function flexionCreases(name, label, which, along, depth, lines) {
  const { size, tilt, seed } = DIGIT[name], { palm, on } = sides(name);
  return lines.map(([offset, share, half], i) => {
    const u = uneven(seed, i + 20), at = (x) => [x * half * size, along + offset + 0.3 * u + tilt * x * 4 + 0.5 * (x * x - 0.5)];
    return fold(`${name} ${label} palm crease ${i + 1}`, palm, on(which, [-1, -0.35, 0.3, 1].map(at)), 3.4, depth * share);
  });
}

function fingerPalm(name, eased) {
  const { size, seed } = DIGIT[name], { palm, on } = sides(name);
  const pad = (label, which, from, to, height) => soft(`${name} ${label} pad`, palm, on(which, [[0, from], [0, to]]), 14 * size, height);
  const web = name === "pinky" ? -15 : -20;
  return [
    pad("tip", "dip", 1, 20, 0.7), pad("middle", "pip", 2, 22, 0.6 * eased), pad("root", "pip", -20, -2, 0.5 * eased),
    ...flexionCreases(name, "dip", "dip", 0, 0.4 * eased, [[0, 1, 6.6], [2.6, 0.4, 4.5]]),
    ...flexionCreases(name, "pip", "pip", 0, 0.5 * eased, [[-1.4, 1, 6.8], [1.6, 0.85, 6.6], [4.6, 0.35, 4]]),
    ...flexionCreases(name, "root", "pip", web, 0.45 * eased, [[-1.3, 1, 6.6], [1.6, 0.7, 6.2]]),
    ...[8, 12.5, 17].map((along, i) => fold(`${name} fine ${i + 1}`, palm,
      on("pip", [[-5.5 * size * (1 + 0.3 * uneven(seed, i)), along], [2.5 * size * uneven(seed, i + 3), along + 0.7], [(5 + uneven(seed, i + 6)) * size, along + 0.3]]), 3, 0.2 * eased)),
  ];
}

function nail(name, { half, base, tip }) {
  const { back, on } = sides(name), which = name === "thumb" ? "ip" : "dip";
  const rim = half + 1, mid = (base + tip) / 2;
  return [
    soft(`${name} nail fold`, back, on(which, [[-rim, tip - 3], [-rim, mid], [-0.75 * rim, base], [0, base - 1.8], [0.75 * rim, base], [rim, mid], [rim, tip - 3]]), 4, 0.5),
    { kind: "panel", name: `${name} nail`, from: back, height: 0.4, edge: 0.45, path: on(which, [
      [0, base], [0.65 * half, base + 0.9], [half, base + 3.8], [half, mid + 1], [0.93 * half, tip - 1.2],
      [0.5 * half, tip - 0.2], [0, tip], [-0.5 * half, tip - 0.2], [-0.93 * half, tip - 1.2], [-half, mid + 1], [-half, base + 3.8], [-0.65 * half, base + 0.9],
    ]) },
  ];
}

// The back of the hand, as [x, z] seen from behind: a pad and creases on each knuckle, the
// tendons that fan out from the wrist to them, and the veins over those.
const onSide = (points) => points.map(([x, z]) => [x, 0, z]);
function handBack(open) {   // `open` maps each finger to how far its creases stay
  const from = "+y", ridge = (name, points, width, height) => soft(name, from, onSide(points), width, height);
  const wrist = { index: 9, middle: 4, ring: -4, pinky: -12 };
  return [
    ...FINGERS.flatMap((name) => {
      const [x, , z] = sides(name).on("mcp", [[0, 3]])[0], foot = wrist[name];
      return [
        ridge(`${name} knuckle`, [[x, z + 13], [x, z - 3], [0.9 * x + 0.1 * foot, z - 24]], 19 * DIGIT[name].size, 2.4),
        ridge(`${name} tendon`, [[x, z - 6], [0.65 * x + 0.35 * foot, z - 32], [foot, 14]], 8.5, 1.5),
        ...knuckleFolds(name, "mcp", { rows: DIGIT[name].rows - 2, long: DIGIT[name].long - 1, step: 2.8, reach: 5, depth: 0.3 * open[name] }),
      ];
    }),
    ridge("thumb tendon", [[66, 62], [54, 47], [41, 32], [28, 19], [17, 9]], 9, 1.3),
    // One vein arches across the tendons, and one on each side drains it to the wrist.
    ridge("vein arch", [[27, 60], [17, 71], [2, 68], [-12, 73], [-27, 61]], 5, 0.6),
    ridge("thumb side vein", [[27, 60], [33, 49], [31, 37], [23, 27], [24, 14]], 5, 0.6),
    ridge("little finger side vein", [[-27, 61], [-32, 50], [-29, 38], [-21, 28], [-25, 14]], 5, 0.6),
    ridge("vein branch", [[2, 68], [9, 58], [7, 46], [-4, 38], [-6, 25]], 5, 0.5),
    ridge("wrist bone", [[-19, 10], [-17, -26]], 25, 2),
    ...[[8, 14, 0.8], [4.5, 17, 1], [1.5, 13, 0.7]].map(([z, half, share], i) =>
      fold(`back wrist crease ${i + 1}`, from, onSide([[-half - 1, z + 0.5], [-4, z - 0.4], [5, z + 0.5], [half, z - 0.3]]), 3.4, 0.3 * share)),
  ];
}

function handPalm(eased, fist) {   // the thumb's easing, and each finger's at its knuckle
  const from = "-y";
  const line = (name, points, width, depth, fade = 0.4) => ({ ...fold(name, from, onSide(points), width, depth), fade });
  const pad = (name, points, width, height) => soft(name, from, onSide(points), width, height);
  return [
    // The soft shapes: the ball of the thumb, the heel, a pad that fills the dip under the fingers, the hollow.
    pad("thumb ball", [[36, 54], [30, 34], [20, 12]], 34, 2.4),
    pad("heel", [[-29, 60], [-25, 34], [-20, 10]], 30, 1.8),
    pad("pad under the fingers", [[-41, 80], [-26, 84], [-2, 86], [22, 86], [40, 83]], 26, 0.9),
    ...FINGERS.map((name) => pad(`${name} root`, sides(name).on("mcp", [[0, -16], [0, 0], [0, 19]]).map(([x, , z]) => [x, z]), 17 * DIGIT[name].size, 1.3 * fist[name])),
    pad("palm hollow", [[16, 72], [2, 52], [-4, 26]], 30, -0.9),
    // The main lines: the heart line under the fingers, the head line across the palm, and
    // the life line round the ball of the thumb.
    line("heart line", [[-38.5, 65], [-27, 69], [-12, 68], [2, 73], [10, 83], [11, 94]], 5.6, 0.95, 0.25),
    line("head line", [[39, 66], [30, 69], [20, 66], [10, 59], [2, 51], [-8, 47], [-20, 48], [-29, 53]], 5.6, 0.92, 0.25),
    line("life line", [[38, 66], [27, 64], [18, 55], [14, 42], [17, 28], [24, 17]], 7, 1.2 * eased, 0.25),
    line("fate line", [[-3, 43], [0, 36], [0, 26], [3, 17]], 4, 0.45),
    // Finer ones beside them.
    line("heart branch", [[-17, 73], [-9, 76], [-3, 82]], 3.4, 0.38),
    line("heart shadow", [[-34, 60], [-26, 62.5], [-17, 61]], 3.4, 0.34),
    line("head shadow", [[4, 60], [-3, 55], [-11, 54]], 3.4, 0.36),
    line("head branch", [[-13, 43], [-18, 39], [-22, 33]], 3.4, 0.36),
    line("life shadow", [[22, 50], [19, 42], [20.5, 33]], 3.6, 0.42 * eased),
    ...[[[27, 58], [32, 55], [36, 49]], [[25, 50], [31, 48], [40, 41]], [[22, 41], [27, 37], [36, 27]], [[25, 27], [29, 23], [31, 17]]].map((points, i) =>
      line(`thumb ball fold ${i + 1}`, points, 3.6, [0.3, 0.45, 0.4, 0.28][i] * eased, 0.5)),
    ...[[60, 11], [40, 9], [33, 12], [25, 9]].map(([z, length], i) =>
      line(`heel fold ${i + 1}`, [[-36, z], [-36 + length / 2, z + 1.5], [-36 + length, z + uneven(6, i)]], 3, 0.2)),
    ...[[6.5, 20, 0.6], [2, 26, 1], [-3.5, 17, 0.75]].map(([z, half, share], i) =>
      line(`wrist crease ${i + 1}`, [[-half, z + 0.8], [-9, z - 0.7], [5 - 3 * i, z + 0.5], [half - 4 + 3 * i, z + 1 - i]], 4.6, 0.65 * share, 0.3)),
  ];
}

function skin(p) {
  // A crease on the inside of a joint eases as the joint closes and the skin beside it folds
  // over it; the ones on the back open out.
  const eased = (key, most) => 1 - Math.max(0, p[key]) / most;
  const open = (key, most) => 1 - 0.7 * Math.max(0, p[key]) / most;
  const drawn = [
    ...FINGERS.flatMap((f) => [...fingerBack(f, open(`${f}Curl`, 100)), ...fingerPalm(f, eased(`${f}Curl`, 100))]),
    ...nail("index", { half: 5.2, base: 8, tip: 20.5 }),
    ...nail("middle", { half: 5.4, base: 8.5, tip: 21.5 }),
    ...nail("ring", { half: 5, base: 8.5, tip: 21.5 }),
    ...nail("pinky", { half: 3.9, base: 7.5, tip: 18 }),
    ...nail("thumb", { half: 5.7, base: 7.5, tip: 20.5 }),
    ...knuckleFolds("thumb", "ip", { rows: 5, long: 3, step: 2.7, reach: 5.6, depth: 0.4 * open("thumbCurl", 60) }),
    ...knuckleFolds("thumb", "mcp", { rows: 4, long: 1, step: 3, reach: 5, depth: 0.26 * open("thumbCurl", 60) }),
    ...flexionCreases("thumb", "ip", "ip", 0, 0.45 * eased("thumbCurl", 60), [[-1.4, 1, 6.6], [1.8, 0.7, 6]]),
    ...flexionCreases("thumb", "mcp", "mcp", 0, 0.45 * eased("thumbCurl", 60), [[-1.6, 0.9, 6.4], [1.6, 0.7, 6]]),
    ...handBack(Object.fromEntries(FINGERS.map((f) => [f, open(`${f}Knuckle`, 90)]))), ...handPalm(eased("thumbOppose", 98), Object.fromEntries(FINGERS.map((f) => [f, eased(`${f}Knuckle`, 90)]))),
  ];
  return drawn.map((s) => (s.kind === "fold" ? { ...s, depth: s.depth * p.skinDepth } : { ...s, height: s.height * p.skinDepth }));
}

export default {
  ...handPart,
  meta: { ...handPart.meta, title: "Skin hand" },
  parameters: [
    ...handPart.parameters,
    { id: "skin", title: "Skin", controls: [
      { key: "skinDepth", label: "Skin depth", min: 0, max: 1.5, step: 0.05, description: "How deep the folds go and how far the soft shapes and nails stand out. 0 is smooth." },
    ] },
  ],
  defaults: { ...handPart.defaults, skinDepth: 1 },
  parts: {
    hand: {
      label: "Hand",
      display: { color: 0xd8bfa8 },
      build: (k, p, d) => {
        const c = skinCage(k.cage, d), flat = c.bounds().min[2] + 9;
        return k.subdiv(c, { on: STRAIGHT, detail: skin(p) }).cut(k.box({ min: [-200, -200, flat - 30], max: [200, 200, flat] }));
      },
      views: { assembly: true, print: true },
    },
  },
};
