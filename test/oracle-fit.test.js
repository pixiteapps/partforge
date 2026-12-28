import { describe, it, expect } from "vitest";
import { fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_BUDGET_MS } from "../src/framework/oracle/fit.js";
import * as oracle from "../src/oracle.js";
import fitPart, { table } from "./fixtures/fit-part.js";

const data = () => table;
const withFit = (fit) => ({ ...fitPart, fit: { ...fitPart.fit, ...fit } });

/**
 * A photo of the part at `values`. The camera stands `away` mm from the part's origin on
 * the -Y side, level, with Z up in the picture; `turn` degrees turns the part about Z.
 */
function shoot(part, values, { turn = 0, away = 400, shift = [0, 0] } = {}, { width = 800, height = 1000, noise = 0, id = "photo" } = {}) {
  const points = {};
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
  const f = Math.max(width, height);
  let n = 0;
  for (const [name, [x, y, z]] of Object.entries(part.fit.points({ ...part.defaults, ...values }, data))) {
    const depth = away + s * x + c * y;
    const wobble = [Math.sin(12.9 * ++n), Math.sin(78.2 * n)]; // fixed, about zero
    points[name] = [
      width / 2 + (f * (c * x - s * y + shift[0])) / depth + noise * wobble[0],
      height / 2 + (f * (-z + shift[1])) / depth + noise * wobble[1],
      1,
    ];
  }
  return { id, width, height, points };
}

const TRUE = { a: 1.2, b: -0.8, c: 0.4 };
const near = (got, want, tol = 0.1) => {
  for (const [k, v] of Object.entries(want)) expect(Math.abs(got[k] - v), `${k}: ${got[k]}`).toBeLessThan(tol);
};
const nearTrue = (out, photo = out.photos[0]) => {
  near(out.values, { a: TRUE.a, b: TRUE.b });
  near(photo.values, { c: TRUE.c });
};

describe("fitPhotos", () => {
  it("has the documented constants, and is exported from partforge/oracle", () => {
    expect([FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_BUDGET_MS]).toEqual([2, 100, 12, 20000]);
    for (const [name, value] of Object.entries({ fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_BUDGET_MS })) {
      expect(oracle[name]).toBe(value);
    }
  });

  it("recovers the sliders from one photo", () => {
    const out = fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE, { turn: 20, shift: [15, -10] })], data });
    nearTrue(out);
    expect(out.rmsPx).toBeLessThan(0.5);
    expect(out.photos[0]).toMatchObject({ id: "photo", pointsUsed: 40 });
    expect(out.photos[0].rmsPx).toBeCloseTo(out.rmsPx, 12);
    expect(out.iterations).toBeGreaterThan(0);
    expect(out).not.toHaveProperty("stopped");
  });

  it("recovers them from three photos with a different c in each", () => {
    const shots = [[0.1, -35], [0.4, 20], [0.8, 70]];
    const photos = shots.map(([c, turn], i) => shoot(fitPart, { ...TRUE, c }, { turn, away: 350 + 60 * i }, { id: `n${i}`, noise: 0.5 }));
    const out = fitPhotos(fitPart, { photos, data });
    near(out.values, { a: TRUE.a, b: TRUE.b });
    shots.forEach(([c], i) => {
      expect(out.photos[i].id).toBe(`n${i}`);
      near(out.photos[i].values, { c });
      expect(out.photos[i].values).not.toHaveProperty("a");
    });
    expect(out.values).not.toHaveProperty("c");
    // The overall error is over every point used, not a mean of the photos' errors.
    expect(out.rmsPx).toBeCloseTo(Math.sqrt(out.photos.reduce((s, p) => s + p.rmsPx ** 2, 0) / 3), 9);
  });

  it("gives values snapped to the step and inside the bounds", () => {
    // Off the steps, and `a` past its end.
    const out = fitPhotos(fitPart, { photos: [shoot(fitPart, { a: 2.6, b: -0.83, c: 0.43 }, { turn: 20 }, { noise: 2 })], data });
    expect(out.values.a).toBe(2);
    for (const [v, min, max, step] of [[out.values.a, -2, 2, 0.1], [out.values.b, -2, 2, 0.1], [out.photos[0].values.c, 0, 1, 0.05]]) {
      expect(v).toBeGreaterThanOrEqual(min);
      expect(v).toBeLessThanOrEqual(max);
      expect(v).toBe(Number((min + Math.round((v - min) / step) * step).toFixed(2)));
    }
  });

  it("starts and rests at fit.rest", () => {
    const photo = shoot(fitPart, TRUE, { turn: 20 });
    for (const q of Object.values(photo.points)) q[2] = 1e6;
    const out = fitPhotos(withFit({ rest: { a: -1 } }), { photos: [photo], data });
    expect(out.values).toEqual({ a: -1, b: 0.5 });
    expect(out.photos[0].values).toEqual({ c: 0 });
  });

  it("drops bad points", () => {
    const photo = shoot(fitPart, TRUE, { turn: 20 });
    const q = photo.points;
    [q.p0[0], q.p1[1], q.p2[2], q.p3[0], q.p4[1]] = [NaN, NaN, NaN, NaN, NaN];
    for (const name of ["p5", "p6", "p7"]) q[name][2] = 0;
    for (const [name, other] of [["p8", "unknown"], ["p9", "constructor"]]) { q[other] = q[name]; delete q[name]; }
    const out = fitPhotos(fitPart, { photos: [photo], data });
    expect(out.photos[0].pointsUsed).toBe(30);
    nearTrue(out);
  });

  it("is not steered by a few points in the wrong place", () => {
    const photo = shoot(fitPart, TRUE, { turn: 20 });
    photo.points.p11[0] += 60;
    photo.points.p23[1] -= 60;
    nearTrue(fitPhotos(fitPart, { photos: [photo], data }));
  });

  it("skips a photo it cannot use and fits the others", () => {
    const few = shoot(fitPart, TRUE, {}, { id: "few" });
    few.points = Object.fromEntries(Object.entries(few.points).slice(0, 11));
    const flat = shoot(fitPart, TRUE, {}, { id: "flat" });
    for (const q of Object.values(flat.points)) q[1] = 500;
    const photos = [few, shoot(fitPart, TRUE, { turn: 20 }), flat, { id: "sizeless", points: flat.points }, null];
    const out = fitPhotos(fitPart, { photos, data });
    expect(out.photos.map((p) => p.id)).toEqual(["few", "photo", "flat", "sizeless", undefined]);
    expect(out.photos[0].skipped).toMatch(/11.*12/);
    expect(out.photos.map((p) => "skipped" in p)).toEqual([true, false, true, true, true]);
    expect(out.photos[0]).not.toHaveProperty("values");
    nearTrue(out, out.photos[1]);
  });

  it("returns the rest values when every photo is skipped", () => {
    const photos = [{ id: "empty", width: 800, height: 600, points: {} }];
    const out = fitPhotos(withFit({ rest: { b: 1 } }), { photos, data });
    expect(out).toMatchObject({ values: { a: 0.5, b: 1 }, rmsPx: null, iterations: 0, stopped: "no-photos" });
    expect(out.photos).toHaveLength(1);
    expect(fitPhotos(fitPart, { photos: [], data }).stopped).toBe("no-photos");
  });

  it("stops at a past deadline with the rest values", () => {
    const out = fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE)], data, deadline: 5, now: () => 5 });
    expect(out).toMatchObject({ values: { a: 0.5, b: 0.5 }, iterations: 0, stopped: "timeout" });
    expect(out.photos[0].values).toEqual({ c: 0 });
    expect(out.rmsPx).toBeGreaterThan(1);
  });

  it("has a budget of its own when no deadline is given", () => {
    let t = 1000;
    const out = fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE)], data, now: () => (t += FIT_BUDGET_MS / 2) });
    expect(out.stopped).toBe("timeout");
  });

  it("gives an error, not a throw, for points that throw", () => {
    const photos = [shoot(fitPart, TRUE)];
    const always = withFit({ points() { throw new Error("no such row\nmore"); } });
    expect(fitPhotos(always, { photos, data })).toEqual({ error: "fit.points threw: no such row" });
    const moved = withFit({ points(p, d) {
      if (p.a !== 0.5) throw new Error("only at rest");
      return fitPart.fit.points(p, d);
    } });
    expect(fitPhotos(moved, { photos, data })).toEqual({ error: "fit.points threw: only at rest" });
    expect(fitPhotos(fitPart, { photos }).error).toContain('"table"'); // no data given
  });

  it("gives an error for a point that is not finite, or not a point", () => {
    const photos = [shoot(fitPart, TRUE)];
    const bad = (when, value) => withFit({ points: (p, d) => {
      const out = fitPart.fit.points(p, d);
      if (when(p)) out.p3 = value;
      return out;
    } });
    expect(fitPhotos(bad(() => true, [0, NaN, 0]), { photos, data }).error).toContain('"p3"');
    expect(fitPhotos(bad((p) => p.a !== 0.5, [0, Infinity, 0]), { photos, data }).error).toContain('"p3"');
    expect(fitPhotos(bad((p) => p.a !== 0.5, undefined), { photos, data }).error).toContain('"p3"');
    expect(fitPhotos(bad(() => true, [1, 2]), { photos, data }).error).toContain('"p3"');
    expect(fitPhotos(withFit({ points: () => null }), { photos, data }).error).toContain("fit.points");
  });

  it("gives an error when only a slider's difference step meets a bad point", () => {
    // Fine at the start and at every pose the solver steps to; NaN, or a throw, only at the
    // small nudge that measures a slider's derivative. The solver would call that converged.
    const photos = [shoot(fitPart, TRUE)];
    for (const key of ["a", "b", "c"]) {
      const nudged = (p) => p[key] !== fitPart.defaults[key] && Math.abs(p[key] - fitPart.defaults[key]) < 0.01;
      const nan = withFit({ points(p, d) {
        const out = fitPart.fit.points(p, d);
        if (nudged(p)) out.p3[1] = NaN;
        return out;
      } });
      expect(fitPhotos(nan, { photos, data }).error, key).toContain('"p3"');
      const throws = withFit({ points(p, d) {
        if (nudged(p)) throw new Error("nudged");
        return fitPart.fit.points(p, d);
      } });
      expect(fitPhotos(throws, { photos, data }), key).toEqual({ error: "fit.points threw: nudged" });
    }
  });

  it("gives an error for a bad declaration or bad arguments", () => {
    expect(fitPhotos(withFit({ shared: ["a", "nope"] }), { photos: [], data }).error).toContain('"nope"');
    expect(fitPhotos({ ...fitPart, fit: undefined }, { photos: [], data })).toEqual({ error: "the part declares no fit" });
    expect(fitPhotos(fitPart).error).toContain("photos");
  });

  it("reads data once per name, and keeps the part's writes out of the caller's", () => {
    let calls = 0;
    const part = withFit({ points(p, d) {
      expect(() => { d("table").base = null; }).toThrow();
      expect(d("table").base.data).not.toBe(table.base.data);
      return fitPart.fit.points(p, d);
    } });
    const out = fitPhotos(part, { photos: [shoot(fitPart, TRUE)], data: () => { calls++; return table; } });
    nearTrue(out);
    expect(calls).toBe(1);
  });

  it("passes the other params through, the caller's over the part's defaults", () => {
    const seen = new Set();
    const part = { ...withFit({ points(p, d) { seen.add(`${p.x} ${p.y}`); return fitPart.fit.points(p, d); } }),
      defaults: { ...fitPart.defaults, x: 1, y: 1 } };
    // `a` is solved, so a value given for it is not used.
    const out = fitPhotos(part, { photos: [{ id: "none" }], params: { y: 2, a: 1.9 }, data });
    expect([...seen]).toEqual(["1 2"]);
    expect(out.values.a).toBe(0.5);
  });

  it("does not depend on the size of a slider's units", () => {
    // `a` in thousandths: 1200 here is 1.2 there.
    const part = {
      ...withFit({ points: (p, d) => fitPart.fit.points({ ...p, a: p.a / 1000 }, d) }),
      parameters: [{ id: "s", title: "S", controls: fitPart.parameters[0].controls.map((c) => (
        c.key === "a" ? { ...c, min: -2000, max: 2000, step: 100 } : c)) }],
      defaults: { ...fitPart.defaults, a: 500 },
    };
    const photos = [shoot(fitPart, TRUE, { turn: 20 })];
    const [thousandths, units] = [fitPhotos(part, { photos, data }), fitPhotos(fitPart, { photos, data })];
    expect(thousandths.values.a / 1000).toBeCloseTo(units.values.a, 9);
    expect(thousandths.rmsPx).toBeCloseTo(units.rmsPx, 6);
  });

  it("does not change the part", () => {
    const before = structuredClone(fitPart.defaults);
    fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE)], data });
    expect(fitPart.defaults).toEqual(before);
  });
});
