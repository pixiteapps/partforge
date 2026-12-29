// Flexing members whose longest dimension is not the way they run, shared by the
// Manifold and OCCT halves of the flexTilt tests (test/flex-run*.test.js). Each is a
// "Base" and an "Arm" as they lie on the bed: [name, build, tilt, length].
const arc = (r, t, a0, a1, n = 40) => {
  const at = (q, i) => { const a = a0 + ((a1 - a0) * i) / n; return [q * Math.cos(a), q * Math.sin(a)]; };
  const steps = Array.from({ length: n + 1 }, (_, i) => i);
  return [...steps.map((i) => at(r, i)), ...steps.reverse().map((i) => at(r - t, i))];
};
const join = (k, body, arm) => k.union([body.label("Base"), arm.label("Arm")]);
const box = (k, min, max) => k.box({ min, max });
const onEdge = (s) => s.rotate(90, [0, 0, 0], [1, 0, 0]);

// Feedback #319's cable clip: a 5 mm C, 1.5 mm wall, joined at its back, opening along +X.
export const clip = (k, h, { baseH = h, baseX = -4.2 } = {}) =>
  join(k, box(k, [-14, -6, 0], [baseX, 6, baseH]), k.extrude({ profile: arc(5, 1.5, 0.6, 2 * Math.PI - 0.6), h }));
const ring = (k, h) => join(k, box(k, [-14, -6, 0], [-4.2, 6, h]),
  k.cylinder({ r: 5, h, center: false }).cut(k.cylinder({ r: 3.5, h: h + 2, center: false }).translate([0, 0, -1])));
// A 2 mm arm reaching 10 mm out along −Y, `w` tall as it lies.
const arm = (k, w) => join(k, box(k, [-10, 0, 0], [10, 10, w]), box(k, [-1, -10, 0], [1, 1, w]));
const bridge = (k, w) => k.union([
  box(k, [-10, -5, 0], [-5, 5, w]).label("Base"), box(k, [5, -5, 0], [10, 5, w]).label("Base2"),
  box(k, [-6, -0.5, 0], [6, 0.5, w]).label("Arm"),
]);
const barbed = (k, w) => join(k, box(k, [-10, -6, 0], [0, 6, w]),
  k.extrude({ profile: [[-1, -1], [12, -1], [9, 3], [9, 1], [-1, 1]], h: w }));
const tapered = (k, w) => join(k, box(k, [-10, -6, 0], [0, 6, w]),
  k.extrude({ profile: [[-1, -1.5], [10, -0.7], [10, 0.7], [-1, 1.5]], h: w }));

export const FLEX_SHAPES = [
  // Bending within the layers, however tall the extrusion.
  ["a C clip 8 tall", (k) => clip(k, 8), 0, 10],
  ["a C clip 12 tall", (k) => clip(k, 12), 0, 10],
  ["a C clip 30 tall", (k) => clip(k, 30), 0, 10],
  ["a C clip 12 tall, turned about Z", (k) => clip(k, 12).rotateZ(30), 0, 10],
  ["a C clip on a body three quarters its height", (k) => clip(k, 12, { baseH: 9 }), 0, 10],
  ["a C clip sunk deep into its body", (k) => clip(k, 12, { baseX: -2.5 }), 0, 10],
  ["a C joined at one end", (k) => join(k, box(k, [2, 1, 0], [14, 8, 12]), k.extrude({ profile: arc(5, 1.5, 0.6, 2 * Math.PI - 0.6), h: 12 })), 0, 10],
  ["a closed ring 14 tall", (k) => ring(k, 14), 0, 10],
  ["an arm taller than it is long", (k) => arm(k, 14), 0, 10],
  ["an arm as tall as it is long", (k) => arm(k, 10), 0, 10],
  ["a wide tab lying flat", (k) => join(k, box(k, [-12, 0, -2], [12, 10, 6]), box(k, [-10, -4, 0], [10, 1, 2])), 0, 4],
  ["a bridge held at both ends, on edge", (k) => bridge(k, 14), 0, 10],
  ["a barbed arm on edge", (k) => barbed(k, 14), 0, 12],
  ["a tapered arm on edge", (k) => tapered(k, 14), 0, 10],
  // Standing: the layers stack across the bend.
  ["a slim arm standing", (k) => onEdge(arm(k, 3)), 90, 10],
  ["a standing tab wider than it is tall", (k) => onEdge(arm(k, 14)), 90, 10],
  ["a pin on a wide plate", (k) => join(k, k.cylinder({ r: 25, h: 3, center: false }), k.cylinder({ r: 1, h: 15, center: false }).translate([0, 0, 2])), 90, 14],
  ["an arm lapped up the side of its body", (k) => join(k, box(k, [-6, 0, 0], [6, 8, 8]), box(k, [-2, -2, 0], [2, 0.5, 20])), 90, 20],
  ["a standing bridge wider than it is tall", (k) => bridge(k, 14).rotate(90, [0, 0, 0], [0, 1, 0]), 90, 10],
  // Bending round in a vertical plane: some of it always climbs.
  ["a C clip on edge, slim", (k) => onEdge(clip(k, 4)), 90, 10],
  ["a C clip on edge, wide", (k) => onEdge(clip(k, 12)), 90, 10],
  ["a C clip on edge, opening upward", (k) => onEdge(clip(k, 4)).rotate(-90, [0, 0, 0], [0, 1, 0]), 90, 10],
  ["a ring on edge", (k) => onEdge(ring(k, 4)), 90, 10],
];
