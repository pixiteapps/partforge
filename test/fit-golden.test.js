// The photo fit's answers to the last bit, recorded before its camera code moved to
// solve/camera-pose.js: sharing that code must not move one of them. The clock stands
// still, so no answer depends on the machine's speed. Then the camera problem that code
// also makes, whose parts the fit is built from.
//
// Re-record only for a change that is meant to move the fit's answers:
//   PARTFORGE_RECORD_FIT_GOLDEN=1 npx vitest run test/fit-golden.test.js
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fitPhotos } from "../src/framework/oracle/fit.js";
import { cameraProblem, firstCamera } from "../src/framework/solve/camera-pose.js";
import { solveLM } from "../src/framework/solve/lm.js";
import part, { table } from "./fixtures/fit-part.js";
import { fitPhoto } from "./helpers/fit-photo.js";

const FILE = new URL("./fixtures/fit-golden.json", import.meta.url);
const RECORD = process.env.PARTFORGE_RECORD_FIT_GOLDEN === "1";
const data = () => table;

/** The photo with every point moved by up to `px` each way, the same on every run. */
function noisy(photo, px) {
  let n = 0;
  const points = Object.fromEntries(Object.entries(photo.points).map(([name, [x, y, sigma]]) => {
    n++;
    return [name, [x + px * Math.sin(12.9 * n), y + px * Math.sin(78.2 * n), sigma]];
  }));
  return { ...photo, points };
}

const front = fitPhoto(part, { a: 1.2, b: -0.8, c: 0.4 }, data, { id: "front" });
const side = fitPhoto(part, { a: 1.2, b: -0.8, c: 0.8 }, data, { id: "side", turn: 70, away: 300, width: 1200, height: 900 });
const inputs = {
  "one photo": { photos: [front] },
  "two photos": { photos: [front, side] },
  "one photo with noise": { photos: [noisy(front, 2)] },
};

describe("fitPhotos' recorded answers", () => {
  const got = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [
    name, JSON.parse(JSON.stringify(fitPhotos(part, { ...input, data, now: () => 0 }))),
  ]));
  if (RECORD) writeFileSync(FILE, `${JSON.stringify(got, null, 2)}\n`);
  const golden = JSON.parse(readFileSync(FILE, "utf8"));

  it.each(Object.keys(inputs))("%s", (name) => {
    expect(got[name]).toEqual(golden[name]); // exact, no tolerance
  });
});

describe("cameraProblem", () => {
  const at = part.fit.points({ ...part.defaults, a: 1.2, b: -0.8, c: 0.4 }, data);
  const X = Object.values(at).flat();
  const uv = Object.keys(at).flatMap((name) => front.points[name].slice(0, 2));
  const problem = (f) => {
    const view = { f, cx: front.width / 2, cy: front.height / 2 };
    return cameraProblem({ X, uv, ...view, ...firstCamera(X, uv, uv.slice(0, uv.length / 2).fill(1), view) });
  };

  // At the first camera, a little off it, and far off it; each with its own focal length.
  it.each([
    [1000, [0, 0, 0, 0, 0, 0]],
    [700, [0.02, -0.01, 0.03, 0.01, -0.02, 0.05]],
    [1800, [0.9, -0.6, 1.4, -0.1, 0.2, 0.4]],
  ])("has the derivative of its residuals at f %d, x %j", (f, x) => {
    const { residuals, jacobian } = problem(f);
    const J = jacobian(x), h = 1e-5;
    expect(J).toHaveLength(uv.length * 6);
    for (let j = 0; j < 6; j++) {
      const [up, down] = [h, -h].map((d) => residuals(x.map((v, k) => (k === j ? v + d : v))));
      // Relative to the column's largest entry: a single entry may be zero.
      const size = Math.max(...uv.map((_, i) => Math.abs(J[6 * i + j])));
      expect(size).toBeGreaterThan(1);
      uv.forEach((_, i) => {
        expect(Math.abs(J[6 * i + j] - (up[i] - down[i]) / (2 * h)) / size, `row ${i}, unknown ${j}`).toBeLessThan(1e-5);
      });
    }
  });

  it("is solved by the camera that took the photo", () => {
    const { residuals, jacobian, pose } = problem(1000);
    const free = new Float64Array(6).fill(Infinity);
    const out = solveLM({ x0: new Float64Array(6), lo: free.map((v) => -v), hi: free, residuals, jacobian, now: () => 0, deadline: 1 });
    expect(Math.max(...residuals(out.x).map(Math.abs))).toBeLessThan(1e-3);
    // fitPhoto's level camera, 400 mm off, with the part turned by 20 degrees about Z.
    const { R, t } = pose(out.x);
    const c = Math.cos(Math.PI / 9), s = Math.sin(Math.PI / 9);
    [[c, -s, 0], [0, 0, -1], [s, c, 0]].forEach((row, i) => row.forEach((v, j) => expect(R[i][j]).toBeCloseTo(v, 5)));
    [0, 0, 400].forEach((v, i) => expect(t[i]).toBeCloseTo(v, 2));
  });

  it("takes an optical centre away from the photo's middle", () => {
    // The same view on a photo cut down by 130 px on the left and 70 px at the top.
    const cut = uv.map((v, i) => v - (i % 2 ? 70 : 130));
    const view = { f: 1000, cx: front.width / 2 - 130, cy: front.height / 2 - 70 };
    const first = firstCamera(X, cut, uv.slice(0, uv.length / 2).fill(1), view);
    const whole = problem(1000);
    const { residuals, jacobian, pose } = cameraProblem({ X, uv: cut, ...view, ...first });
    const x = [0.02, -0.01, 0.03, 0.01, -0.02, 0.05];
    const same = (got, want) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));
    same(pose(x).R.flat(), whole.pose(x).R.flat());
    same(pose(x).t, whole.pose(x).t);
    same(residuals(x), whole.residuals(x));
    same(jacobian(x), whole.jacobian(x));
  });

  it("gives NaN for a point behind the camera, and only for that point", () => {
    const camera = { R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 10], depth: 10, f: 100, cx: 50, cy: 50 };
    const { residuals } = cameraProblem({ X: [1, 2, 0, 1, 2, -30, 0, 0, -10], uv: [50, 50, 50, 50, 50, 50], ...camera });
    expect([...residuals([0, 0, 0, 0, 0, 0])]).toEqual([10, 20, NaN, NaN, NaN, NaN]);
  });
});
