// The skin hand (src/parts/skin-hand.js), the reference part for strokes on a k.subdiv body:
// it lints clean, builds watertight and without a warning at both tiers, keeps every stroke
// across its controls, fits the preview's triangle budget, and drags on the fast path.
import { beforeAll, describe, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { resolveParams } from "../src/framework/part-model.js";
import { cage } from "../src/framework/domains/organic/index.js";
import { meshStroked } from "../src/framework/geometry/subdiv/index.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { createProbeData } from "../src/framework/probe-data.js";
import { createPoseFastPath } from "../src/framework/pose-fast-path.js";
import { createSkinDrag } from "../src/framework/skin/skin-drag.js";
import cageHandPart, { cageHand } from "../src/parts/cage-hand.js";
import part, { skinCage } from "../src/parts/skin-hand.js";

const FINGERS = ["index", "middle", "ring", "pinky"];
const CONTROLS = part.parameters.flatMap((g) => g.controls).filter((c) => c.type !== "preset");
const FIST = { ...Object.fromEntries(FINGERS.flatMap((f) => [[`${f}Knuckle`, 75], [`${f}Curl`, 90]])) };

// What the part hands k.subdiv at params p: the cage and the options.
function drawn(p = {}) {
  const { p: params, d } = resolveParams(part, { ...part.defaults, ...p });
  let call;
  part.parts.hand.build({ cage, box: () => null, subdiv: (c, options) => { call = { c, ...options }; return { cut: () => null }; } }, params, d);
  return call;
}
const amount = (s) => (s.kind === "fold" ? s.depth : s.height);

let k;
beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);

test("lints with no errors or warnings", () => {
  const { errors, warnings } = lintPart(part);
  expect(errors).toEqual([]);
  expect(warnings).toEqual([]);
});

test("the cage hand's controls and handles, and one slider for the skin", () => {
  const own = cageHandPart.parameters.flatMap((g) => g.controls).filter((c) => c.type !== "preset").map((c) => c.key);
  expect(CONTROLS.map((c) => c.key)).toEqual([...own, "skinDepth"]);
  expect(CONTROLS.at(-1)).toMatchObject({ label: "Skin depth", min: 0, max: 1.5 });
  expect(part.handles).toEqual(cageHandPart.handles);
});

test("its cage follows the limbs just as the cage hand's does", () => {
  // What each hand passes to cage.skin, on the limbs of one pose.
  const { d } = resolveParams(part, { ...part.defaults, ...FIST });
  const passed = (build) => {
    let call;
    build((box) => { const c = cage(box); return { ...c, skin: (...args) => { call = args; return c.skin(...args); } }; }, d);
    return call;
  };
  expect(passed(skinCage)).toEqual(passed(cageHand));
  // And the faces that follow a finger alone are still there to follow it.
  const faces = new Set(skinCage(cage, null).faces());
  for (const { faces: own } of passed(skinCage)[1].set) for (const f of own) expect(faces.has(f), f).toBe(true);
});

describe("the strokes", () => {
  test("are drawn on the straight hand, and no control changes more than an amount", () => {
    const rest = drawn(), shape = (call) => call.detail.map((s) => ({ ...s, depth: 0, height: 0 }));
    for (const p of [FIST, { skinDepth: 0 }, { skinDepth: 1.5 }, { thumbOppose: 98 }]) {
      expect(shape(drawn(p))).toEqual(shape(rest));
      expect(drawn(p).on).toBe(rest.on);
    }
  });

  test("each has a name of its own", () => {
    const names = drawn().detail.map((s) => s.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  test("Skin depth scales every depth and height, and 0 is smooth", () => {
    const rest = drawn().detail.map(amount);
    drawn({ skinDepth: 1.5 }).detail.map(amount).forEach((v, i) => expect(v).toBeCloseTo(1.5 * rest[i], 12));
    expect(drawn({ skinDepth: 0 }).detail.every((s) => amount(s) === 0)).toBe(true);
  });

  test("a nail is one panel and one soft stroke, on every digit", () => {
    for (const f of [...FINGERS, "thumb"])
      expect(drawn().detail.filter((s) => s.name.startsWith(`${f} nail`)).map((s) => s.kind).sort(), f).toEqual(["panel", "soft"]);
  });

  test("the creases inside a joint ease as it closes", () => {
    const at = (p, name) => amount(drawn(p).detail.find((s) => s.name === name));
    for (const f of FINGERS) {
      const name = `${f} pip palm crease 1`;
      expect(at({ [`${f}Curl`]: 50 }, name), f).toBeLessThan(at({ [`${f}Curl`]: 0 }, name));
      expect(at({ [`${f}Curl`]: 100 }, name), f).toBeCloseTo(0, 12);
    }
  });

  test.each([["preview", 200_000], ["print", 1_200_000]])("fit the %s tier's budget at rest, on a mesh no coarser than they ask for", (tier, most) => {
    const { c, detail, on } = drawn(), snapshot = c.snapshot();
    const { indices, stroked, warnings } = meshStroked(snapshot, tier, readStrokes({ detail, on }, snapshot));
    expect(warnings).toEqual([]);
    expect(stroked.refined.scale).toBe(1);
    expect(indices.length / 3).toBeLessThanOrEqual(most);
  }, 60_000);
});

describe("the built hand", () => {
  const built = (kernel, p) => {
    const report = measure(kernel, part, "assembly", p);
    expect(report.subparts[0].watertight, JSON.stringify(p)).toBe(true);
    return report.warnings;
  };

  test("is watertight with no warning at both ends of every slider, and in a fist", () => {
    expect(built(k, {})).toEqual([]);
    for (const c of CONTROLS) for (const v of [c.min, c.max]) expect(built(k, { [c.key]: v }), `${c.key} ${v}`).toEqual([]);
    expect(built(k, FIST)).toEqual([]);
    // One finger bent at its knuckle beside a straight one, where the web between them stretches.
    for (const f of FINGERS) expect(built(k, { ...Object.fromEntries(FINGERS.map((g) => [`${g}Knuckle`, -10])), [`${f}Knuckle`]: 90 }), f).toEqual([]);
    expect(built(k, { ...FIST, skinDepth: 1.5 })).toEqual([]);
    expect(verify(k, part).ok).not.toBe(false);
  }, 120_000);

  test("is watertight with no warning at the print tier", async () => {
    const print = await bootManifoldKernel({ quality: "print" });
    expect(built(print, {})).toEqual([]);
    expect(built(print, FIST)).toEqual([]);
  }, 120_000);
});

describe("the fast drag", () => {
  let delivered;
  beforeAll(() => {
    const { p, d } = resolveParams(part, part.defaults);
    k.beginSubPart("hand");
    try {
      const m = part.parts.hand.build(k, p, d).toMesh({ quality: "preview", ties: true });
      delivered = { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties };
    } finally { k.endSubPart(); k.cleanup(); }
  }, 60_000);

  // The main thread's own controllers, on a mesh a change of params made stale.
  function change(patch) {
    const params = { ...part.defaults };
    let version = 0, current = true, moved = 0;
    const viewer = { hasSubMesh: () => true, setSubPose() {}, setSubVertices(_name, { positions }) {
      for (let i = 0; i < positions.length; i++) moved = Math.max(moved, Math.abs(positions[i] - delivered.positions[i]));
      return true;
    } };
    const { probe } = createProbeData(part, { params, getParamsVersion: () => version, onReady() {} });
    const shared = { params, getView: () => "assembly", getParamsVersion: () => version, probe };
    const cache = { isCurrent: () => current, frameOf: () => "canonical", readsOf: () => [], record() {}, forget() {} };
    createPoseFastPath(part, viewer, cache, shared).recordDelivered("hand");
    const skin = createSkinDrag(part, viewer, shared);
    skin.recordDelivered("hand", delivered, { view: "assembly", params: { ...params } });
    skin.validityGuard(null);
    const before = { ...params };
    Object.assign(params, patch); version++; current = false;
    return { drew: skin.deform({ before }), invalid: skin.holdsInvalid(), moved };
  }

  test("draws every digit's handle", () => {
    for (const [id, { params: keys }] of Object.entries(part.handles)) {
      const { drew, invalid, moved } = change(Object.fromEntries(keys.map((key) => [key, part.defaults[key] + 20])));
      expect(drew, id).toEqual(["hand"]);
      expect(invalid, id).toBe(false);
      expect(moved, id).toBeGreaterThan(3);
    }
  });

  test("draws the Skin depth slider, down to smooth", () => {
    for (const skinDepth of [0, 1.5]) {
      const { drew, invalid, moved } = change({ skinDepth });
      expect({ drew, invalid }, `${skinDepth}`).toEqual({ drew: ["hand"], invalid: false });
      expect(moved, `${skinDepth}`).toBeGreaterThan(0.3);
    }
  });
});
