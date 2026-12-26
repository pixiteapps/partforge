// A robot arm with an electrical cable run through it, from a connector on the base to one on
// the wrist. The wiring reference part and the worked example of the wiring domain guide: how to
// get a cable past a waist, an elbow and a rolling wrist without stretching, kinking or
// over-twisting it.
//
// How it fits together:
// - derive() poses one limb (waist, elbow, roll) and declares one harness on its frames. The
//   cable crosses each joint in the way that suits the joint:
//     waist   wrap          a flat clock-spring in the base; turning winds it up or lets it out
//     elbow   serviceLoop   a loop in the plane x = 0, beside the hinge and square to it
//     roll    throughBore   straight along the roll axis, where a turn only twists it
//   Each keeps one length over the joint's whole range, so the cable's length never changes.
// - routing(p) is the cable as plain data: the cable's data-sheet numbers, the two connectors, the
//   clips, and the path. Every point is in the frame of the piece it rides on, so nothing there
//   depends on the pose but the three `angle`s.
// - The pieces and the cable read the same constants, so a saddle is where its clip is. A clip
//   with a `dir` is a printed saddle, always on a straight of the cable. `foot`, with no `dir`, is
//   a corner the cable rounds with nothing printed at it.
// - A saddle guides the cable, but it has air round it and does not grip. Each crossing's length
//   and twist are worked out as if the cable were held at the clips on either side of it, so on a
//   real arm tie or clamp the cable there: it must not slide or turn in them.
// - Every piece is built once, as it prints, and carried by the limb: moving a joint rebuilds
//   nothing.
//
// The elbow's axis is x. The two links lie side by side along it, both to the -x side of the
// cable's plane, so cable, loop and roll axis share the plane x = 0 with nothing in the way.
// Motors, bearings and screws are left out: each joint turns on one short land, where a bearing
// would sit.
import { limb } from "partforge/kinematics";
import { harness, serviceLoop, throughBore, wrap } from "partforge/wiring";

// The cable, by its data sheet. These are example numbers for a soft, high-flex 4 mm cable: put
// your own cable's here. Bends are radii in mm, twist is degrees per metre.
const CABLE = { d: 4, minBend: 12, minBendMoving: 20, maxTwist: 800 };
const PLUG_D = 8;          // the plug on each end, and the room it needs to be pushed off
const HOLE = 2.6;          // half a saddle's square hole: 0.6 mm of air all round the cable
const SNAP = 1.7;          // half the slot the cable snaps in by, narrower than the cable
const GAP = 0.6;           // running clearance round the base's post and the elbow's pin
const SHAFT_GAP = 0.4;     // and round the wrist's shaft, closer so the tool does not wobble
const WASHER = 1;          // between two faces that turn against each other: room for a thin washer

const RANGE = { waist: [-90, 90], elbow: [0, 110], roll: [-90, 90] };
const UPPER = 130;         // waist frame (the turntable's top) to the elbow axis
const FORE = 150;          // elbow axis to the wrist's flange

// Base, in part coordinates: a tray for the wrap, a post the turntable turns on, a connector.
const FLOOR = 4, WALL_R = [64, 68], WALL_H = 16;
const WRAP_Z = 11;         // the plane the wrap lies in
const TOP_Z = 30;          // the turntable's top: the waist frame's origin
const POST_R = 10;
const HUB_R = 23, HOUSING_R = 60;   // where the wrap's two ends are held
const BOARD_X = 90;        // the mouth of the board connector

// Turntable, in the waist frame (y up). The cable leaves the hub's saddle along the tangent for
// RUN_OUT and turns straight up there, through a hole in the disc, behind the arm.
const DISC_R = 38, DISC_T = 6, SKIRT_R = 15;
const WRAP_Y = WRAP_Z - TOP_Z;
const RUN_OUT = 15;        // minBend, and 3 mm for half the saddle's length
const RISE = Math.hypot(HUB_R, RUN_OUT);   // the rising cable's distance from the waist axis (z)
const HUB = { dir: [-HUB_R / RISE, 0, RUN_OUT / RISE], at: [(HUB_R * RUN_OUT) / RISE, WRAP_Y, HUB_R ** 2 / RISE] };

// Along the arm: where the saddles sit, in each link's own frame (y along the link).
const LOWER_Y = 34, UPPER_Y = UPPER - 42;  // the upper arm's two
const FORE_Y = 28;         // the forearm's: from here to WRIST_Y the cable takes the wrist's twist
const WRIST_Y = 3;         // the wrist's, in the thickness of its flange
const PORT_Y = 26;         // the mouth of the wrist connector

const ARM = limb("arm", {
  at: [0, 0, TOP_Z],
  toward: [0, 0, 1],       // the arm stands up
  bendToward: [1, 0, 0],   // and folds forward, toward +X
  joints: [
    { name: "waist", axis: "twist", range: RANGE.waist },
    { name: "elbow", range: RANGE.elbow },
    { name: "roll", axis: "twist", range: RANGE.roll },
  ],
  lengths: [UPPER, FORE, 40],
});

/** The cable's way through the arm at pose `p`, as harness() takes it. */
export const routing = (p) => ({
  cables: { signal: CABLE },
  ports: {
    board: { at: [BOARD_X, -HOUSING_R, WRAP_Z], dir: [-1, 0, 0], access: 20, accessD: PLUG_D },
    wrist: { frame: "arm.roll", at: [0, PORT_Y, 0], dir: [0, -1, 0], access: 18, accessD: PLUG_D },
  },
  clips: {
    housing: { at: [0, -HOUSING_R, WRAP_Z], dir: [-1, 0, 0] },
    hub: { frame: "arm.waist", ...HUB },
    foot: { frame: "arm.waist", at: [0, WRAP_Y, RISE] },
    lower: { frame: "arm.waist", at: [0, LOWER_Y, RISE], dir: [0, 1, 0] },
    upper: { frame: "arm.waist", at: [0, UPPER_Y, RISE], dir: [0, 1, 0] },
    fore: { frame: "arm.elbow", at: [0, FORE_Y, 0], dir: [0, 1, 0] },
    flange: { frame: "arm.roll", at: [0, WRIST_Y, 0], dir: [0, 1, 0] },
  },
  runs: {
    cable: {
      cable: "signal",
      path: [
        "board", "housing",
        wrap({ center: [0, 0, WRAP_Z], axis: [0, 0, 1], angle: p.waist, range: RANGE.waist, inner: HUB_R, outer: HOUSING_R }),
        "hub", "foot", "lower", "upper",
        // The hinge in the upper arm's frame. The elbow folds the forearm about -x, and the loop
        // hangs behind it (+z), on the outside of the fold.
        serviceLoop({ frame: "arm.waist", center: [0, UPPER, 0], axis: [-1, 0, 0], angle: p.elbow, range: RANGE.elbow, bulge: [0, 0, 1] }),
        "fore",
        throughBore({ angle: p.roll, range: RANGE.roll }),
        "flange", "wrist",
      ],
    },
  },
});

// --- Shapes. Each is drawn in the frame it rides in, then laid on the bed by carried(). ---

const box = (k, min, max) => k.box({ min, max });
/** A rod along +X or +Y from `from`. */
const rod = (k, axis, r, from, h) => k.cylinder({ r, h }).along(axis).at(from);
/** A pivot from `from` along `axis`, `h` long: slim, but for a land of radius `r` that starts `at` along it. */
const pivot = (k, axis, r, from, h, at) => {
  const land = from.map((c, i) => c + (i === "XYZ".indexOf(axis[1]) ? at : 0));
  return k.union([rod(k, axis, r - 2, from, h), rod(k, axis, r, land, 4)]);
};
/** What a saddle is cut by, for a cable along x at y = z = 0, open toward +z. `h` is the saddle's length. */
const cableCut = (k, h) => k.union([
  box(k, [-h / 2 - 1, -HOLE, -HOLE], [h / 2 + 1, HOLE, HOLE]),
  box(k, [-h / 2 - 1, -SNAP, 0], [h / 2 + 1, SNAP, 12]),
]);

/** The base: floor and tongue, the tray's wall, the turntable's post, the housing's saddle, the board connector. */
function base(k) {
  const y = -HOUSING_R, tip = BOARD_X + 10;
  const ring = k.cylinder({ r: WALL_R[1], h: WALL_H }).cut(k.cylinder({ r: WALL_R[0], h: WALL_H }).at([0, 0, FLOOR]));
  return k.union([
    ring,
    box(k, [0, y - 11, 0], [tip, y + 11, FLOOR]),
    pivot(k, "+Z", POST_R, [0, 0, 0], TOP_Z - 4 - WASHER, 18),
    box(k, [-3, -WALL_R[0] - 1, 0], [3, y + 5, WRAP_Z + 4.5]),
    box(k, [BOARD_X, y - 8, 0], [tip, y + 8, WRAP_Z + 8]),
  ]).cutAll([
    k.prism({ points: [[2.9, -73], [50, -73], [43, -55], [38.7, -49.5], [2.9, y + 6]], h: WALL_H }).at([0, 0, FLOOR]),   // the cable's way in; its far end is cut square to the wall
    cableCut(k, 6).at([0, y, WRAP_Z]),
    box(k, [BOARD_X - 1, y - 5, WRAP_Z - 5], [BOARD_X + 7, y + 5, WRAP_Z + 5]),                // the socket
  ]);
}

/** The turntable: a disc, a skirt that turns on the base's post, and the hub's saddle hanging from the disc. */
function turntable(k) {
  const low = WRAP_Y - 4.5, turn = (Math.atan2(RUN_OUT, HUB_R) * 180) / Math.PI;
  const skirtLow = FLOOR + 1 - TOP_Z;
  // Drawn with the cable along x at z = HUB_R, then turned to where the hub's clip is.
  const saddle = box(k, [-3, low, SKIRT_R - 3], [3, -DISC_T + 1, HUB_R + 4.5])
    .cut(cableCut(k, 6).at([0, WRAP_Y, HUB_R]));
  return k.union([
    rod(k, "+Y", DISC_R, [0, -DISC_T, 0], DISC_T),
    rod(k, "+Y", SKIRT_R, [0, skirtLow, 0], -DISC_T + 1 - skirtLow),
    saddle.rotateY(turn),
  ]).cutAll([
    rod(k, "+Y", POST_R + GAP, [0, skirtLow - 1, 0], -4 - skirtLow + 1),
    rod(k, "+Y", 3.4, [0, -DISC_T - 1, RISE], DISC_T + 2),                                      // the cable comes up here
  ]);
}

// The links' slabs along x: the upper arm's cheek, then the forearm, then the cable at x = 0.
const CHEEK = [-24, -12 - WASHER], LINK = [-12, -4], KNUCKLE_R = 13, PIN_R = 6;
const SHAFT_R = 8;         // the wrist's shaft, in the forearm's bearing

/** The upper arm: a column with two saddles up its back, narrowing to the cheek that carries the elbow's pin. */
function upperArm(k) {
  const back = 18, tip = RISE + 4.5, top = UPPER - 28;
  // A bracket out to the cable, tapered so it prints on the arm's side with no support.
  const outline = [[CHEEK[0], back - 1], [5, back - 1], [5, tip], [-5, tip], [CHEEK[0], back + 1]];
  const saddle = (y) => k.prism({ points: outline, h: 6 }).rotateX(90).at([0, y + 3, 0])
    .cut(cableCut(k, 6).rotateZ(90).at([0, y, RISE]));
  return k.union([
    // Its side, drawn as [-z, y] and extruded along x: the front leans in toward the elbow.
    k.prism({ points: [[-back, 0], [24, 0], [16, top], [-16, top], [-back, UPPER_Y + 8]], h: 12 - CHEEK[0] }).rotateY(90).at([CHEEK[0], 0, 0]),
    box(k, [CHEEK[0], top - 1, -16], [CHEEK[1], UPPER, 16]),
    rod(k, "+X", 16, [CHEEK[0], UPPER, 0], CHEEK[1] - CHEEK[0]),
    pivot(k, "+X", PIN_R, [CHEEK[0], UPPER, 0], LINK[1] - CHEEK[0], 14),
    saddle(LOWER_Y), saddle(UPPER_Y),
  ]);
}

/** The forearm: a knuckle on the pin, a saddle, an open channel for the twisting cable, and the wrist's bearing. */
function forearm(k) {
  const w = KNUCKLE_R, start = 40, bearing = FORE - 14, end = FORE - WASHER;
  return k.union([
    rod(k, "+X", KNUCKLE_R, [LINK[0], 0, 0], LINK[1] - LINK[0]),
    box(k, [LINK[0], 0, -w], [LINK[1], end, w]),
    box(k, [LINK[1] - 1, FORE_Y - 3, -5], [4.5, FORE_Y + 3, 5]).cut(cableCut(k, 6).rotateZ(90).rotateY(90).at([0, FORE_Y, 0])),
    box(k, [LINK[1] - 1, start, -w], [6, bearing + 1, 4 - w]),
    box(k, [LINK[1] - 1, start, w - 4], [6, bearing + 1, w]),
    box(k, [LINK[1] - 1, bearing, -w], [0, end, w]),
    rod(k, "+Y", -LINK[0], [0, bearing, 0], end - bearing),
  ]).cutAll([
    rod(k, "+X", PIN_R + GAP, [LINK[0] - 1, 0, 0], 10),
    rod(k, "+Y", SHAFT_R + SHAFT_GAP, [0, bearing - 1, 0], 30),
  ]);
}

/** The wrist: a hollow shaft in the forearm's bearing, a flange, and a yoke holding the wrist connector and a tool plate. */
function wrist(k) {
  const plate = PORT_Y + 8, h = 6;
  return k.union([
    pivot(k, "+Y", SHAFT_R, [0, -14, 0], 15, 5),
    rod(k, "+Y", 17, [0, 0, 0], h),
    box(k, [-5, h - 1, -16], [5, plate + 1, -11]),
    box(k, [-5, h - 1, 11], [5, plate + 1, 16]),
    box(k, [-7, PORT_Y, -7], [7, plate + 1, 7]),
    rod(k, "+Y", 17, [0, plate, 0], h),
  ]).cutAll([
    rod(k, "+Y", 3.5, [0, -15, 0], 15),
    rod(k, "+Y", HOLE, [0, -1, 0], h + 2),
    box(k, [-5, PORT_Y - 1, -5], [5, PORT_Y + 6, 5]),   // the socket
  ]);
}

/**
 * A piece the limb carries in `joint`'s frame. It is built lying on the bed: tipped `tip` degrees
 * about `axis` out of that frame and raised by `lift`, which the assembly undoes. `print` turns it
 * on the bed and sets it at a spot.
 */
const carried = (label, joint, color, shape, { axis, tip, lift = 0 }, [turn, x, y]) => ({
  label,
  display: { color },
  build: (k) => shape(k).rotateAbout({ axis, deg: tip }).translate([0, 0, lift]),
  views: {
    assembly: (s, p, d) => d.arm.place(s.translate([0, 0, -lift]).rotateAbout({ axis, deg: -tip }), joint),
    print: (s) => s.rotateZ(turn).translate([x, y, 0]),
  },
});

const angle = (key, label, description) => ({ key, label, unit: "°", min: RANGE[key][0], max: RANGE[key][1], step: 0.1, description });

export default {
  meta: { title: "Cable arm", units: "mm" },
  parameters: [
    { id: "pose", title: "Pose", description: "Turn a joint and watch the cable take it up. Moving a joint rebuilds nothing.", controls: [
      angle("waist", "Waist", "Turns the arm on its base. The cable winds up or lets out in the base's tray."),
      angle("elbow", "Elbow", "0 is straight up. The cable's loop behind the elbow opens and closes."),
      angle("roll", "Wrist roll", "Turns the wrist about the forearm. The cable twists along the forearm."),
      // In this section because a section of readouts alone is hidden: no control in it is relevant.
      { type: "readout", label: "Cable length", derivedKey: "cableLength" },
      { type: "readout", label: "Tightest moving bend", derivedKey: "movingBend" },
      { type: "readout", label: "Cable twist", derivedKey: "twist" },
    ] },
  ],
  defaults: { waist: 20, elbow: 70, roll: 30 },
  derive: (p) => {
    const arm = ARM.pose({ bend: { waist: p.waist, elbow: p.elbow, roll: p.roll } });
    const wiring = harness(routing(p), arm);
    const { cable } = wiring.report().runs;
    const moving = cable.segments.filter((s) => s.kind === "wrap" || s.kind === "serviceLoop").map((s) => s.minBend ?? Infinity);
    return {
      arm, wiring,
      cableLength: `${cable.length.toFixed(1)} mm`,
      movingBend: `${Math.min(...moving).toFixed(1)} mm radius`,
      twist: `${cable.limits.find((l) => l.what === "twist").value.toFixed(0)}° per metre`,
    };
  },
  parts: {
    base: {
      label: "Base",
      display: { color: 0x46525f },
      build: (k) => base(k),
      views: { assembly: true, print: true },
    },
    // The disc's top face down; the two links on their flat sides; the wrist on its tool plate.
    turntable: carried("Turntable", "waist", 0x8796a5, turntable, { axis: "X", tip: -90 }, [0, 146, 10]),
    upperArm: carried("Upper arm", "waist", 0xd3dae1, upperArm, { axis: "Y", tip: -90, lift: -CHEEK[0] }, [90, 78, 110]),
    forearm: carried("Forearm", "elbow", 0xb4c0cc, forearm, { axis: "Y", tip: -90, lift: -LINK[0] }, [90, 82, 159]),
    wrist: carried("Wrist", "roll", 0x8796a5, wrist, { axis: "X", tip: -90, lift: PORT_Y + 14 }, [0, 125, -52]),
  },
  views: { assembly: { label: "Assembly" }, print: { label: "Print" } },
  // The cable, and the room each plug needs to be pulled off. Nothing is in `allow`: a saddle's
  // hole is wider than the cable, so the cable has to clear every piece, the saddles too.
  lines: {
    cable: { on: "wiring", clearance: 0.2, views: ["assembly"], display: { color: 0xff7a1a } },
    boardAccess: { on: "wiring", line: "access:board", hidden: true, views: ["assembly"] },
    wristAccess: { on: "wiring", line: "access:wrist", hidden: true, views: ["assembly"] },
  },
  // The upper arm is fixed to the turntable, face to face. Every other pair stays clear.
  collisions: { allow: ["turntable×upperArm"] },
  probes: { cable: (k, p, d) => d.wiring.report().runs.cable },
  verify: {
    process: { base: "fdm-pla", bed: [256, 256, 256] },   // a common 256 mm printer; the check fits the whole assembled view on it
    sweeps: {
      waist: { param: "waist", clearance: 0 },
      elbow: { param: "elbow", clearance: 0 },
      roll: { param: "roll", clearance: 0 },
    },
    expect: { _view: { lineLimits: 0, lineContacts: 0, lineDrift: "<=0.01", sweepContacts: 0 } },
  },
  // One handle for the whole arm: drag the wrist, or turn a joint by its ring. (The elbow itself
  // sits on the waist axis, where a drag has nothing to turn.)
  handles: {
    arm: { on: "arm", drag: "angles", label: "Arm", params: ["waist", "elbow"], joints: { waist: "waist", elbow: "elbow", roll: "roll" }, readout: ["waist", "elbow", "roll"] },
  },
};
