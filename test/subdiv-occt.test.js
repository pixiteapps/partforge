// Its own file: OCCT and Manifold never boot in one process.
import { test, expect, beforeAll, vi } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import { isCage, meshSubdiv } from "../src/framework/geometry/subdiv/index.js";
import { meshNativeRefusal } from "../src/framework/geometry/kernel.js";
import { limb } from "../src/framework/domains/kinematics/index.js";

// subdivSolid, wrapped so a test can make it warn: a real warning needs a cage too large
// for the default depth search to reach, which would make this file slow.
const forced = vi.hoisted(() => ({ warning: null, builds: 0 }));
vi.mock("../src/framework/geometry/occt-subdiv.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    subdivSolid: (...args) => {
      forced.builds++;
      const out = real.subdivSolid(...args);
      return forced.warning ? { ...out, warning: forced.warning } : out;
    },
  };
});

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120_000);

test("OCCT hands out a real cage and refuses k.subdiv, naming it and saying how a sub-part got there", () => {
  const c = k.cage({ box: { size: [10, 10, 10] } });
  expect(isCage(c)).toBe(true);
  expect(c.centroid("+z:0,0")).toEqual([0, 0, 5]);
  let err;
  try { k.subdiv(c); } catch (e) { err = e; }
  expect(err.message).toMatch(/^subdiv: OCCT cannot build k\.subdiv \(it is mesh-native\) — this part reached OCCT because meta\.backend pins it there/);
  expect(err.message).toMatch(/make the k\.subdiv call unconditional$/);
  expect(err.message).not.toMatch(/implicit/);
  expect(err.code).toBeUndefined();   // uncoded, like k.implicit's: exportPieceError names the piece
});

test("the CLI's reroute knows both OCCT refusals by the shared predicate", () => {
  const thrown = (fn) => { try { fn(); } catch (e) { return e.message; } return null; };
  expect(meshNativeRefusal(thrown(() => k.subdiv(k.cage({ box: { size: [10, 10, 10] } }))))).toBe("subdiv");
  expect(meshNativeRefusal(thrown(() => k.implicit({ root: { kind: "sphere", r: 1 } })))).toBe("implicit");
  expect(meshNativeRefusal(thrown(() => k.mesh({ points: [], faces: [] })))).toBe("mesh");
  expect(meshNativeRefusal("fillet: function selectors need the OCCT backend")).toBeNull();
});

// The STEP switch (docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md): on only
// while buildStepFile builds a sub-part, when OCCT builds k.subdiv as exact bicubic faces.
test("with the STEP switch on, k.subdiv builds a solid that takes ordinary ops", () => {
  k._exactSubdiv(true);
  try {
    const body = k.subdiv(k.cage({ box: { size: [20, 20, 20] } }));
    expect(k._solidProblem(body)).toBeNull();
    const cut = body.cut(k.box({ size: [40, 40, 10], center: [0, 0, 10] }));
    expect(cut.volume()).toBeLessThan(body.volume());
    expect(k._solidProblem(cut)).toBeNull();
    expect(() => k.subdiv({})).toThrow("subdiv: expected a cage from k.cage(...)");
  } finally { k._exactSubdiv(false); }
});

test("with the switch off again, k.subdiv refuses as before", () => {
  k._exactSubdiv(true);
  try { k.subdiv(k.cage({ box: { size: [20, 20, 20] } })); } finally { k._exactSubdiv(false); }
  expect(() => k.subdiv(k.cage({ box: { size: [20, 20, 20] } }))).toThrow(/^subdiv: OCCT cannot build k\.subdiv/);
});

test("the switch's exact solid is cached by its own key, and its warning is recorded on every call", () => {
  k.takeBuildWarnings();
  forced.warning = "subdiv: a forced warning";
  k._exactSubdiv(true);
  k.beginSubPart("cached-exact");
  try {
    const before = forced.builds;
    const a = k.subdiv(k.cage({ box: { size: [20, 20, 20] } }));
    expect(k.takeBuildWarnings()).toEqual(["subdiv: a forced warning"]);
    const b = k.subdiv(k.cage({ box: { size: [20, 20, 20] } }));
    expect(b).toBe(a);                           // a cache hit, not a second build
    expect(forced.builds).toBe(before + 1);
    expect(k.takeBuildWarnings()).toEqual(["subdiv: a forced warning"]);
  } finally { k.endSubPart(); k._exactSubdiv(false); forced.warning = null; }
  // The exact solid's key is not one the switch-off path makes: off, the same cage still refuses.
  k.beginSubPart("cached-exact");
  try {
    expect(() => k.subdiv(k.cage({ box: { size: [20, 20, 20] } }))).toThrow(/^subdiv: OCCT cannot build k\.subdiv/);
  } finally { k.endSubPart(); }
});

// The brief compared the solid's box with cage.bounds() within 1 mm, but the limit surface
// lies inside the cage's control points: on this cage they are up to 4.9 mm apart (posed
// max y 6.93 for the cage, 2.06 for the surface). So the posed solid is compared with the
// limit surface itself, as the pure-JS mesher gives it (meshSubdiv's print mesh, within
// 0.05 mm of the limit), within the brief's 1 mm; and it must sit inside the cage's box.
// OCCT's box can be looser than the surface (on x it reads the control poles: 8.0 against
// 7.33), never tighter, hence the one-sided slack.
// The signed volume of a closed triangle mesh.
function signedVolume({ positions: P, indices: I }) {
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
      - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
      + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}
test("a posed cage builds the posed shape", () => {
  const arm = limb("arm", {
    at: [0, 0, 0], toward: [0, 0, 1], bendToward: [0, -1, 0],
    joints: ["mcp", "pip"], lengths: [30, 30], r: [12, 12, 12],
  });
  const cage = k.cage({ box: { size: [16, 16, 60], center: [0, 0, 30], segs: [1, 1, 6] } });
  cage.skin(arm.pose({ bend: { mcp: 60 } }));
  const posed = cage.bounds();
  const print = meshSubdiv(cage.snapshot(), "print");
  const { positions } = print;
  const limit = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < positions.length; i += 3) for (let a = 0; a < 3; a++) {
    limit.min[a] = Math.min(limit.min[a], positions[i + a]);
    limit.max[a] = Math.max(limit.max[a], positions[i + a]);
  }
  // The pose moved the shape: at rest the arm stands 60 mm up z; bent 60° at mcp it swings toward -y.
  expect(limit.max[2]).toBeLessThan(40);
  expect(limit.min[1]).toBeLessThan(-45);
  k._exactSubdiv(true);
  let box, volume;
  try {
    const body = k.subdiv(cage);
    box = body.boundingBox();
    volume = body.volume();
  } finally { k._exactSubdiv(false); }
  // The volume of the posed shape: the print mesh's (within 0.05 mm of the limit), to 0.5%.
  const meshVolume = signedVolume(print);
  expect(Math.abs(volume - meshVolume) / meshVolume, `${volume} vs ${meshVolume}`).toBeLessThan(0.005);
  for (let a = 0; a < 3; a++) {
    expect(Math.abs(box.min[a] - limit.min[a]), `min[${a}]: ${box.min[a]} vs ${limit.min[a]}`).toBeLessThan(1);
    expect(Math.abs(box.max[a] - limit.max[a]), `max[${a}]: ${box.max[a]} vs ${limit.max[a]}`).toBeLessThan(1);
    expect(box.min[a]).toBeGreaterThan(posed.min[a] - 1e-3);
    expect(box.max[a]).toBeLessThan(posed.max[a] + 1e-3);
  }
});
