// solveCamera: a photo's camera from pairs of a point on the part and its spot on the photo.
import { describe, expect, test } from "vitest";
import { photoRay, projectPoint } from "../src/framework/geometry/photo-camera.js";
import { solveCamera } from "../src/framework/oracle/solve-camera.js";

const C = { from: [120, -300, 140], at: [0, 0, 60], up: [0, 0, 1], fov: 40, aspect: 0.8 };
const FAR = { ...C, from: [2400, -6000, 1660], fov: 2 }; // the same view, 20 times as far
const SIZE = { width: 800, height: 1000 };
const P = [
  [-48, -30, 5], [45, -38, 12], [50, 35, 20], [-40, 42, 28], [5, -45, 50], [-52, 8, 62],
  [38, 12, 75], [-20, -28, 88], [22, 40, 95], [-35, 20, 108], [30, -15, 116], [0, 5, 124],
];
const HELD_OUT = [[-30, -40, 30], [40, 30, 60], [0, -30, 100], [-45, 25, 80], [20, -40, 20], [10, 30, 118]];

const face = P.map(([x, , z]) => [x, 0, z]); // all on the plane y = 0

function random(seed) {
  let s = seed >>> 0;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  for (let i = 0; i < 4; i++) next();
  return next;
}
const exact = (points, camera) => points.map((point) => ({ photo: projectPoint(camera, point), point }));
/** Every spot `share` of the photo's longer side away from the truth, in a random direction. */
const off = (points, camera, share, seed) => {
  const next = random(seed);
  const longer = Math.max(camera.aspect, 1);
  return exact(points, camera).map(({ photo: [u, v], point }) => {
    const a = 2 * Math.PI * next();
    return { photo: [u + (share * longer * Math.cos(a)) / camera.aspect, v + share * longer * Math.sin(a)], point };
  });
};
/** How far apart two cameras put a point, as a fraction of the longer side. */
const missOf = (a, b, p) => {
  const [u, v] = projectPoint(a, p), [s, t] = projectPoint(b, p);
  return Math.hypot((u - s) * b.aspect, v - t) / Math.max(b.aspect, 1);
};
const seeds = Array.from({ length: 20 }, (_, k) => k + 1);

test("exact points give the camera back", () => {
  const { camera, misses } = solveCamera({ pairs: exact(P, C), ...SIZE });
  expect(misses).toHaveLength(P.length);
  expect(Math.max(...misses)).toBeLessThan(0.001);
  expect(camera.fov).toBeCloseTo(40, 0);
  expect(camera.aspect).toBe(0.8);
  camera.from.forEach((v, k) => expect(v).toBeCloseTo(C.from[k], 0));
});

test("points off by 0.5% still land unmarked points within 3%", () => {
  for (const seed of seeds) {
    const { camera } = solveCamera({ pairs: off(P, C, 0.005, seed), ...SIZE });
    for (const p of HELD_OUT) expect(missOf(camera, C, p), `seed ${seed}`).toBeLessThan(0.03);
  }
});

test("an undecided lens uses 28 degrees", () => {
  const shallow = P.map(([x, y, z]) => [x, y * 0.3, z]);
  for (const seed of seeds) {
    const { camera } = solveCamera({ pairs: off(shallow, C, 0.005, seed), ...SIZE });
    expect(camera.fov, `seed ${seed}`).toBe(28);
  }
});

test("a given fov is kept", () => {
  expect(solveCamera({ pairs: exact(P, C), ...SIZE, fov: 35 }).camera.fov).toBe(35);
});

test("a wide photo and a wide lens", () => {
  const wide = { from: [-70, -130, 90], at: [0, 0, 60], up: [0.2, 0, 1], fov: 65, aspect: 1.5 };
  const { camera, misses } = solveCamera({ pairs: exact(P, wide), width: 1500, height: 1000 });
  expect(Math.max(...misses)).toBeLessThan(0.001);
  expect(camera.fov).toBeCloseTo(65, 0);
});

test("misses are the rounded camera's, in pair order", () => {
  const pairs = exact(P, C);
  pairs[4].photo = [pairs[4].photo[0] + 0.1, pairs[4].photo[1]];
  const { camera, misses } = solveCamera({ pairs, ...SIZE });
  expect(misses.indexOf(Math.max(...misses))).toBe(4);
  const [u, v] = projectPoint(camera, pairs[2].point);
  expect(misses[2]).toBeCloseTo(Math.hypot((u - pairs[2].photo[0]) * 0.8, v - pairs[2].photo[1]), 12);
  for (const n of [...camera.from, ...camera.at, ...camera.up, camera.fov, camera.aspect]) expect(n).toBe(Number(n.toFixed(4)));
});

describe("points on one flat face", () => {
  test("close up, perspective says which way the face leans", () => {
    for (const [x, z] of [[-250, -40], [-120, 180], [120, 100], [250, -150], [250, 300]]) {
      const camera = { ...C, from: [x, -230, z] };
      const answer = solveCamera({ pairs: exact(face, camera), ...SIZE });
      expect(answer.error, `from ${x}, ${z}`).toBeUndefined();
      // A mirrored tilt would put a point off the face on the wrong side of it.
      expect(missOf(answer.camera, camera, [0, -40, 60]), `from ${x}, ${z}`).toBeLessThan(0.005);
    }
  });

  test("from far away the answer is refused, and one pair off the face settles it", () => {
    const at = { ...SIZE, fov: FAR.fov };
    expect(solveCamera({ pairs: exact(face, FAR), ...at }).error).toMatch(/two cameras/);
    const settled = [...face, [0, -40, 60]];
    const { camera } = solveCamera({ pairs: off(settled, FAR, 0.002, 1), ...at });
    for (const p of HELD_OUT) expect(missOf(camera, FAR, p)).toBeLessThan(0.02);
  });
});

describe("points with little depth, from far away", () => {
  const deep = (share) => P.map(([x, y, z]) => [x, y * share, z]);

  test("a mirrored tilt that fits as well is refused, though the points are not flat", () => {
    // Depth 0.03 of the longest spread. With these seeds the mirrored tilt fits a little
    // better than the true one, and puts a point off the face 16% of the photo away.
    for (const seed of [3, 6, 15, 19]) {
      const { error } = solveCamera({ pairs: off(deep(0.04), FAR, 0.005, seed), ...SIZE });
      expect(error, `seed ${seed}`).toMatch(/near one plane.*in front of or behind.*fov.*clearer angle/);
    }
  });

  test("a given fov is not asked for again", () => {
    const { error } = solveCamera({ pairs: off(deep(0.04), FAR, 0.005, 3), ...SIZE, fov: 2 });
    expect(error).toMatch(/near one plane/);
    expect(error).not.toMatch(/fov/);
  });

  test("points with real depth are answered", () => {
    for (const seed of seeds) {
      const { camera } = solveCamera({ pairs: off(deep(0.3), FAR, 0.005, seed), ...SIZE });
      expect(missOf(camera, FAR, [0, -40, 60]), `seed ${seed}`).toBeLessThan(0.05);
    }
  });
});

const spoiled = (index, change) => exact(P, C).map((p, i) => (i === index ? { ...p, ...change } : p));
const line = P.map((_, i) => [i * 10 - 50, i * 3, i * 8]);
test.each([
  ["5 pairs", { pairs: exact(P.slice(0, 5), C) }, /at least 6/],
  ["6 pairs at 5 points", { pairs: exact([...P.slice(0, 5), P[0]], C) }, /at least 6.*got 5/],
  ["points on one line", { pairs: exact(line, C) }, /one line/],
  ["spots on one line", { pairs: P.map((point, i) => ({ photo: [0.1 + i * 0.05, 0.5], point })) }, /one line/],
  ["a flat face seen from far away", { pairs: exact(face, FAR) }, /off that (face|plane)/],
  ["a value that is not finite", { pairs: spoiled(2, { point: [0, NaN, 0] }) }, /pair 3/],
  ["a spot in pixels", { pairs: spoiled(2, { photo: [400, 500] }) }, /pair 3.*0 to 1/],
  ["a pair that is missing", { pairs: Object.assign(exact(P, C), { 2: null }) }, /pair 3/],
  ["numbers too big to work with", { pairs: P.map((p, i) => ({ photo: [i / 12, (i % 5) / 5], point: p.map((c) => c * 1e306) })) }, /no camera in front/],
  ["no pairs", { pairs: undefined }, /pairs/],
  ["no size", { pairs: exact(P, C), width: undefined }, /width/],
  ["a lens that cannot be", { pairs: exact(P, C), fov: 200 }, /fov/],
])("refuses %s", (_, request, message) => {
  const answer = solveCamera({ ...SIZE, ...request });
  expect(Object.keys(answer)).toEqual(["error"]);
  expect(answer.error).toMatch(message);
});

test("a request that is not one is an error, never a throw", () => {
  for (const request of [undefined, null, 5, {}]) expect(solveCamera(request)).toEqual({ error: expect.any(String) });
});

test("a very long list of pairs is solved, not thrown on", () => {
  const points = Array.from({ length: 50000 }, (_, i) => [(i % 97) - 48, (i % 89) - 44, i % 113]);
  expect(solveCamera({ pairs: exact(points, C), ...SIZE }).camera.fov).toBeCloseTo(40, 0);
});

test("at any scale and photo size it never throws, and every point is in front of an answer", () => {
  const next = random(9);
  const pick = (list) => list[Math.floor(next() * list.length)];
  let answered = 0;
  for (let i = 0; i < 600; i++) {
    const scale = pick([1e-6, 1e-3, 1, 1e3, 1e9, 1e200]), away = pick([0, 0, 10, 1e4]) * scale;
    const [width, height] = [pick([1, 37, 800, 12000]), pick([1, 50, 1000, 9000])];
    const depth = pick([0, 0.05, 1]);
    const points = Array.from({ length: 6 + Math.floor(next() * 12) }, () => [next(), next() * depth, next()].map((c) => (c - 0.5) * scale + away));
    // Half the photos show the points; in the rest the spots mean nothing.
    const [angle, far] = [6.28 * next(), scale * (1 + 4 * next())];
    const middle = [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k] / points.length, 0));
    const camera = { from: [middle[0] + far * Math.cos(angle), middle[1] + far * Math.sin(angle), middle[2] + far * next()], at: middle, up: [0, 0, 1], fov: 60, aspect: width / height };
    const seen = i % 2 ? exact(points, camera).filter(({ photo }) => photo?.every((c) => c >= 0 && c <= 1)) : [];
    const pairs = seen.length ? seen : points.map((point) => ({ photo: [next(), next()], point }));
    const answer = solveCamera({ pairs, width, height, fov: pick([undefined, undefined, 1, 40, 150]) });
    if (answer.error) continue;
    answered++;
    expect(answer.misses.every(Number.isFinite), `run ${i}`).toBe(true);
    for (const { point } of pairs) expect(projectPoint(answer.camera, point), `run ${i}`).not.toBeNull();
  }
  expect(answered).toBeGreaterThan(100); // the loop must reach answers, not only refusals
});

test("the oracle publishes the solve beside the projection that reads its camera", async () => {
  expect(await import("../src/oracle.js")).toMatchObject({ solveCamera, projectPoint, photoRay });
});
