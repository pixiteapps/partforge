// k.mesh: a finished closed surface as a solid (geometry/surface-mesh.js).
import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { readSurfaceMesh, meshKey } from "../src/framework/geometry/surface-mesh.js";
import { exactExportParts, organicExportParts } from "../src/framework/backend-select.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { cpuMs } from "./helpers/cpu-pace.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const CUBE = {
  points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]],
  faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
};
/** A ball of `rings` × `around` as flat typed arrays. */
function ball(r, rings, around) {
  const n = 2 + (rings - 1) * around, points = new Float64Array(n * 3), faces = [];
  const at = (i, j) => (i === 0 ? 0 : i === rings ? n - 1 : 1 + (i - 1) * around + (j % around));
  for (let i = 0; i <= rings; i++) for (let j = 0; j < (i % rings ? around : 1); j++) {
    const a = (i / rings) * Math.PI, b = (j / around) * 2 * Math.PI;
    points.set([r * Math.sin(a) * Math.cos(b), r * Math.sin(a) * Math.sin(b), r * Math.cos(a)], at(i, j) * 3);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < around; j++) {
    if (i) faces.push(at(i, j), at(i + 1, j), at(i, j + 1));
    if (i < rings - 1) faces.push(at(i, j + 1), at(i + 1, j), at(i + 1, j + 1));
  }
  return { points, faces: Uint32Array.from(faces) };
}
const without = (n) => ({ ...CUBE, faces: CUBE.faces.filter((_, i) => i !== n) });

test("a closed list of quads is a solid of its exact volume, and takes ordinary ops", () => {
  const s = k.mesh(CUBE);
  expect(s.volume()).toBeCloseTo(1000, 6);
  expect(s.genus()).toBe(0);
  expect(s.cut(k.box({ min: [0, 0, 0], max: [5, 10, 10] })).volume()).toBeCloseTo(500, 6);
});

test("flat arrays, plain or typed, give the same solid as lists", () => {
  const triangles = Array.from(readSurfaceMesh(CUBE).indices);
  expect(k.mesh({ points: CUBE.points.flat(), faces: triangles }).volume()).toBeCloseTo(1000, 6);
  expect(k.mesh({ points: Float32Array.from(CUBE.points.flat()), faces: Uint16Array.from(triangles) }).volume()).toBeCloseTo(1000, 6);
});

test("a four-point face is cut along its shorter diagonal", () => {
  const points = CUBE.points.map((p) => [...p]);
  points[6] = [14, 14, 10];   // the top's 4-6 diagonal is now longer than 5-7
  const { indices } = readSurfaceMesh({ points, faces: CUBE.faces });
  const has = (a, b) => { for (let t = 0; t < indices.length; t += 3) { const f = [...indices.subarray(t, t + 3)]; if (f.includes(a) && f.includes(b)) return true; } return false; };
  expect([has(5, 7), has(4, 6)]).toEqual([true, false]);
});

test("a surface inside out as a whole is turned round", () => {
  expect(k.mesh({ points: CUBE.points, faces: CUBE.faces.map((f) => [...f].reverse()) }).volume()).toBeCloseTo(1000, 6);
});

test("the input is not written to", () => {
  const input = { points: CUBE.points, faces: CUBE.faces.map((f) => [...f].reverse()) }, copy = structuredClone(input);
  k.mesh(input);
  expect(input).toEqual(copy);
});

test.each([
  ["open", without(1), /^mesh: the surface is open: the edge from point \d+ \([^)]*10\) to point \d+ \([^)]*10\) has a face on one side only$/],
  ["one face turned", { ...CUBE, faces: CUBE.faces.map((f, i) => (i === 1 ? [...f].reverse() : f)) }, /^mesh: the two faces at the edge .* face opposite ways: list every face counter-clockwise/],
  ["a face twice", { ...CUBE, faces: [...CUBE.faces, CUBE.faces[1]] }, /^mesh: the edge .* is shared by 3 faces, not two$/],
  ["bad index", { ...CUBE, faces: [[0, 1, 8]] }, /^mesh: faces\[0\]\[2\] is 8, not the index of one of the 8 points$/],
  ["repeated point", { ...CUBE, faces: [[0, 1, 1]] }, /^mesh: faces\[0\] uses a point twice$/],
  ["five-point face", { ...CUBE, faces: [[0, 1, 2, 3, 4]] }, /^mesh: faces\[0\] must have three or four points$/],
  ["not finite", { ...CUBE, points: CUBE.points.map((p, i) => (i === 3 ? [0, NaN, 0] : p)) }, /^mesh: points\[3\] is not three finite numbers$/],
  ["flat points of the wrong length", { points: [0, 1], faces: [0, 1, 2] }, /multiple of 3, not 2$/],
  ["no volume", { points: CUBE.points, faces: [[0, 1, 2], [0, 2, 1]] }, /^mesh: the surface encloses no volume$/],
  ["unknown option", { ...CUBE, color: 1 }, /^mesh: unknown option "color"/],
  ["nothing", undefined, /^mesh: expected \{ points, faces \}$/],
])("%s is refused by name", (_n, input, message) => {
  expect(() => k.mesh(input)).toThrow(message);
});

test("it shades smooth and draws no lines, where the same shape cut from a box does", () => {
  const lines = (s) => (s.toMesh({ quality: "preview" }).edges?.length ?? 0) / 6;
  expect(lines(k.mesh(ball(20, 24, 48)))).toBe(0);
  const ridged = ball(20, 24, 48);   // every other meridian pulled in: bends far past 35°
  for (let i = 1; i < 1 + 23 * 48; i++) if (i % 2) for (const a of [0, 1]) ridged.points[i * 3 + a] *= 0.93;
  expect(lines(k.mesh(ridged))).toBe(0);
});

test("the cache key follows the numbers, not the array's identity", () => {
  const a = ball(20, 12, 24), b = ball(20, 12, 24);
  expect(meshKey(a)).toBe(meshKey(b));
  b.points[7] += 1e-12;
  expect(meshKey(a)).not.toBe(meshKey(b));
  expect(k.mesh(a)._hash).toBe(k.mesh(ball(20, 12, 24))._hash);
  expect(k.mesh(a)._hash).not.toBe(k.mesh(b)._hash);
  expect(meshKey({ points: [[1, 2, 3]], faces: [] })).not.toBe(meshKey({ points: [[1, 2]], faces: [[3]] }));
});

test("the dry run keys a surface on its numbers and trusts the build", () => {
  const probe = (m) => probeSubPartPose({ build: (kk) => kk.mesh(m) }, { view: "v", p: {}, d: {} }, { scope: "build" });
  const moved = ball(20, 12, 24);
  moved.points[7] += 0.01;
  expect(probe(ball(20, 12, 24)).baseHash).toBe(probe(ball(20, 12, 24)).baseHash);
  expect(probe(moved).baseHash).not.toBe(probe(ball(20, 12, 24)).baseHash);
  expect(probe(moved).trusted).toBe(true);
});

test("a STEP export writes it as triangles, never as an exact solid", () => {
  const part = { defaults: {}, views: { v: {} }, parts: {
    skin: { views: { v: true }, build: (kk) => kk.mesh(CUBE) },
    both: { views: { v: true }, build: (kk) => kk.union([kk.mesh(CUBE), kk.subdiv(kk.cage({ box: { size: [9, 9, 9] } }))]) },
    cage: { views: { v: true }, build: (kk) => kk.subdiv(kk.cage({ box: { size: [9, 9, 9] } })) },
    box: { views: { v: true }, build: (kk) => kk.box({ size: [1, 1, 1] }) },
  } };
  expect(organicExportParts(part, { view: "v" })).toEqual(["skin", "both", "cage"]);
  expect(exactExportParts(part, { view: "v" })).toEqual(["cage"]);
  part.parts.hollow = { views: { v: true }, build: (kk) => kk.mesh(CUBE).shell({ thickness: 1 }) };
  expect(() => organicExportParts(part, { view: "v" })).toThrow(/"hollow" calls k\.mesh and shell, .*for a hollow k\.mesh body cut the hollow/);
});

test("reading, checking and keying 200,000 triangles stays quick", () => {
  const big = ball(50, 250, 400);
  expect(big.faces.length / 3).toBeGreaterThan(195000);
  readSurfaceMesh(big);   // warm
  const t = cpuMs();
  meshKey(big); readSurfaceMesh(big);
  expect(cpuMs() - t).toBeLessThan(400);
});
