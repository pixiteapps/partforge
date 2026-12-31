import { describe, it, expect, vi } from "vitest";
import { fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_MAX_PHOTOS, FIT_BUDGET_MS } from "../src/framework/oracle/fit.js";
import * as oracle from "../src/oracle.js";
import fitPart, { table } from "./fixtures/fit-part.js";

// The solver runs as it is; the problem it was given is kept, for the Jacobian test.
const given = vi.hoisted(() => []);
vi.mock("../src/framework/solve/lm.js", async (original) => {
  const { solveLM } = await original();
  return { solveLM: (problem) => { given.push(problem); return solveLM(problem); } };
});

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
    expect([FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_MAX_PHOTOS, FIT_BUDGET_MS]).toEqual([2, 100, 12, 16, 20000]);
    for (const [name, value] of Object.entries({ fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_MAX_PHOTOS, FIT_BUDGET_MS })) {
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

  it("never lists a photo's points: it looks up the part's names", () => {
    const photo = shoot(fitPart, TRUE, { turn: 20 });
    const plain = fitPhotos(fitPart, { photos: [photo], data });
    photo.points = new Proxy({ ...photo.points, unknown: [1, 2, 3] }, { ownKeys() { throw new Error("listed"); } });
    expect(fitPhotos(fitPart, { photos: [photo], data })).toEqual(plain);
    expect(plain.photos[0].pointsUsed).toBe(40);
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

  it("asks for no points past the purity check when the deadline has passed", () => {
    let calls = 0;
    const part = withFit({ points(p, d) { calls++; return fitPart.fit.points(p, d); } });
    const photos = [shoot(fitPart, TRUE), shoot(fitPart, TRUE, { turn: 20 })];
    const out = fitPhotos(part, { photos, data, deadline: 5, now: () => 5 });
    expect(calls).toBe(2);
    expect(out).toMatchObject({ values: { a: 0.5, b: 0.5 }, iterations: 0, stopped: "timeout" });
    expect(out.photos.every((p) => Number.isFinite(p.rmsPx))).toBe(true);
  });

  it("starts no call of points for the solve once the deadline has passed, wherever it passes", () => {
    const photos = [0, 20, -30].map((turn) => shoot(fitPart, TRUE, { turn }));
    let calls = 0;
    const part = withFit({ points(p, d) { calls++; return fitPart.fit.points(p, d); } });
    const run = (deadline) => {
      calls = 0;
      return fitPhotos(part, { photos, data, deadline, now: () => calls });
    };
    run(Infinity);
    const all = calls;
    // The clock is the number of calls, so the solve must stop at the deadline exactly. The
    // one call after it is the last check that points wrote nothing.
    for (let deadline = 3; deadline < Math.min(all - 1, 60); deadline++) {
      const out = run(deadline);
      expect(calls, `deadline ${deadline}`).toBe(deadline + 1);
      expect(out.stopped).toBe("timeout");
      expect(Number.isFinite(out.rmsPx)).toBe(true);
    }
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

  it("gives an error, not a throw, for a thrown value with no text", () => {
    const photos = [shoot(fitPart, TRUE)];
    const thrown = () => { throw Object.create(null); };
    // From `points` itself, and from a getter read after `points` has returned.
    expect(fitPhotos(withFit({ points: thrown }), { photos, data })).toEqual({ error: "fit.points threw: a value with no text" });
    expect(fitPhotos(withFit({ points: () => ({ get p0() { return thrown(); } }) }), { photos, data })).toEqual({ error: "a value with no text" });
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

  it("gives an error when points returns no points", () => {
    for (const photos of [[], [shoot(fitPart, TRUE)]]) {
      expect(fitPhotos(withFit({ points: () => ({}) }), { photos, data })).toEqual({ error: "fit.points returned no points" });
    }
  });

  it("gives an error, never a result, when a number is not finite", () => {
    const photo = shoot(fitPart, TRUE, { turn: 20 });
    // Every coordinate and size is finite, and so is the cost, but a squared miss is not.
    for (const q of Object.values(photo.points)) for (const k of [0, 1, 2]) q[k] *= 1e153;
    photo.width *= 1e153;
    photo.height *= 1e153;
    photo.points.p0[0] += 1e155;
    expect(fitPhotos(fitPart, { photos: [photo], data })).toEqual({ error: "the fit did not give finite numbers" });
  });

  it("gives an error for a bad declaration or bad arguments", () => {
    expect(fitPhotos(withFit({ shared: ["a", "nope"] }), { photos: [], data }).error).toContain('"nope"');
    expect(fitPhotos({ ...fitPart, fit: undefined }, { photos: [], data })).toEqual({ error: "the part declares no fit" });
    expect(fitPhotos(fitPart, { photos: "one.jpg", data }).error).toContain("photos");
  });

  it("takes FIT_MAX_PHOTOS photos, and refuses one more without solving", () => {
    const most = Array.from({ length: FIT_MAX_PHOTOS }, (_, i) => shoot(fitPart, TRUE, { turn: 5 * i }));
    given.length = 0;
    expect(fitPhotos(fitPart, { photos: [...most, most[0]], data })).toEqual({ error: "17 photos were given; a fit takes at most 16" });
    expect(given).toHaveLength(0);
    const out = fitPhotos(fitPart, { photos: most, data });
    expect(out.photos).toHaveLength(FIT_MAX_PHOTOS);
    near(out.values, { a: TRUE.a, b: TRUE.b });
  });

  it("gives the top of the range when that is off the step", () => {
    const part = { ...fitPart, parameters: [{ id: "s", title: "S", controls: fitPart.parameters[0].controls.map((c) => (
      c.key === "a" ? { ...c, min: -2, max: 1.1, step: 0.4 } : c)) }] };
    expect(fitPhotos(part, { photos: [shoot(fitPart, TRUE, { turn: 20 })], data }).values.a).toBe(1.1);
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

  it("takes null for a missing request, clock or deadline", () => {
    const rests = withFit({ points: () => ({ p0: [0, 0, 0] }) });
    for (const req of [undefined, null, {}, { photos: null }]) expect(fitPhotos(rests, req).stopped).toBe("no-photos");
    const out = fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE, { turn: 20 })], data, now: null, deadline: null });
    nearTrue(out);
    expect(out).not.toHaveProperty("stopped");
  });

  it("refuses points that change the data they are given", () => {
    const photos = [shoot(fitPart, TRUE, { turn: 20 })];
    // `c` rests at 0, so a write scaled by it changes nothing until the fit moves it.
    for (const key of ["a", "c"]) {
      const part = withFit({ points(p, d) {
        const at = d("table").base.data;
        for (let i = 0; i < at.length; i++) at[i] += p[key];
        return fitPart.fit.points(p, d);
      } });
      expect(fitPhotos(part, { photos, data }).error, key).toMatch(/must not change the arrays data\(\) gives it/);
    }
    // The same when the points it returns are views of those arrays.
    const views = withFit({ points(p, d) {
      const at = d("table").base.data;
      at[0] += 1;
      return Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, at.subarray(3 * i, 3 * i + 3)]));
    } });
    expect(fitPhotos(views, { photos, data }).error).toMatch(/must not change/);
    // Found before the solve, so with no photo to solve for too.
    expect(fitPhotos(views, { photos: [], data }).error).toMatch(/must not change/);
  });

  it("refuses a write that the points at the rest values do not show", () => {
    // Offsets kept in the data, each scaled by a slider that rests at 0.
    const rng = (seed) => Float64Array.from({ length: 120 }, (_, i) => 10 * Math.sin(seed * (i + 1)));
    const arrays = Object.fromEntries([["base", table.base.data], ["A", rng(1.3)], ["B", rng(2.9)], ["C", rng(4.7)]]
      .map(([name, values]) => [name, { data: values, shape: [40, 3], dtype: "F64" }]));
    const offsets = () => arrays;
    const make = (write, rest) => withFit({ rest, points(p, d) {
      const { base, A, B, C } = d("table");
      const at = Float64Array.from(base.data, (v, k) => {
        write?.(p, k, A.data, B.data, C.data);
        return v + p.a * A.data[k] + p.b * B.data[k] + p.c * C.data[k];
      });
      return Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, at.slice(3 * i, 3 * i + 3)]));
    } });
    const zero = { a: 0, b: 0 };
    // The pure part, photographed from its own points, still fits.
    const pure = make(null, zero);
    const photos = [shoot({ ...pure, fit: { points: (p) => pure.fit.points(p, offsets) } }, TRUE, { turn: 20 })];
    nearTrue(fitPhotos(pure, { photos, data: offsets }));
    const cases = {
      "C *= c": make((p, k, A, B, C) => { C[k] *= p.c; }),
      "A *= a, B *= b, C *= c, all at rest 0": make((p, k, A, B, C) => { A[k] *= p.a; B[k] *= p.b; C[k] *= p.c; }, zero),
      "C += c A": make((p, k, A, B, C) => { C[k] += p.c * A[k]; }),
    };
    for (const [name, part] of Object.entries(cases)) {
      expect(fitPhotos(part, { photos, data: offsets }).error, name).toMatch(/must not change the arrays data\(\) gives it/);
    }
  });

  it("refuses points that depend on something besides p and data", () => {
    let n = 0;
    const part = withFit({ points: (p, d) => ({ ...fitPart.fit.points(p, d), p0: [n++, 0, 0] }) });
    expect(fitPhotos(part, { photos: [], data }).error).toContain("different points for the same values");
  });

  it("takes data of any shape", () => {
    const values = [null, undefined, 7, "x", [1, [2]], new Map(), { a: null, b: Float32Array.of(NaN, 1), c: { d: Int8Array.of(3) } }];
    for (const value of values) {
      let got;
      const part = withFit({ points(p, d) { got = d("table"); return { p0: [0, 0, 0] }; } });
      expect(fitPhotos(part, { photos: [], data: () => value }).stopped).toBe("no-photos");
      expect(got).toEqual(value);
    }
  });

  it("does not change the part", () => {
    const before = structuredClone(fitPart.defaults);
    fitPhotos(fitPart, { photos: [shoot(fitPart, TRUE)], data });
    expect(fitPart.defaults).toEqual(before);
  });
});

describe("what fitPhotos makes small", () => {
  // Thirty fixed points, found exactly, hold the camera still. Two more, `q1` and `q2`, move
  // along the picture with `a` alone, 32 mm over its range, 400 mm from the camera: 80 px. So
  // with u = a / range, k = 80 / sigma and the photo's own point at u = t, the cost is
  // huber(k (u - t))^2 + 100 u^2, and its lowest point can be written down.
  const RANGE = 4, PX = 80;
  const held = Array.from({ length: 30 }, (_, i) => [...table.base.data.slice(3 * i, 3 * i + 3)]);
  const rig = {
    parameters: [{ id: "s", title: "S", controls: [{ key: "a", type: "slider", min: -2, max: 2 }] }], // no step: values come back as solved
    defaults: { a: 0 },
    fit: {
      shared: ["a"],
      points: ({ a }) => ({ ...Object.fromEntries(held.map((v, i) => [`h${i}`, v])), q1: [8 * a, 0, 30], q2: [8 * a, 0, -30] }),
    },
  };
  /** The solved u for photo points `{ q1: [t, sigma], q2: ... }`. */
  const solved = (found) => {
    const photo = shoot(rig, {});
    for (let i = 0; i < held.length; i++) photo.points[`h${i}`][2] = 0.01;
    for (const name of ["q1", "q2"]) {
      if (!found[name]) { delete photo.points[name]; continue; }
      const [t, sigma] = found[name];
      photo.points[name][0] += PX * t;
      photo.points[name][2] = sigma;
    }
    return fitPhotos(rig, { photos: [photo] }).values.a / RANGE;
  };

  it("pulls toward rest at FIT_REST_PULL, as a plain square", () => {
    // k = 20: u = 400 t / (400 + 100). The pull's own residual is 10 u = 3.6, past where
    // Huber's loss would have let go, and the point's is 1.8, before it.
    expect(solved({ q1: [0.45, 4] })).toBeCloseTo(0.36, 3);
  });

  it("lets go of a point past FIT_HUBER sigmas", () => {
    // k = 20 and the point is 12 sigmas off, so it pulls with 2 k against 100 u.
    expect(solved({ q1: [1, 4] })).toBeCloseTo(0.4, 3);
  });

  it("weighs each point by its own sigma", () => {
    // k = 20 and 10: u = (400 * 0.3 + 100 * 0.15) / (400 + 100 + 100).
    expect(solved({ q1: [0.3, 4], q2: [0.15, 8] })).toBeCloseTo(0.225, 3);
    expect(solved({ q1: [0.3, 8], q2: [0.15, 4] })).toBeCloseTo((100 * 0.3 + 400 * 0.15) / 600, 3);
  });

  it("gives the solver the true derivatives, also for a camera turned far from its start", () => {
    const photos = [shoot(fitPart, TRUE, { turn: 20 }), shoot(fitPart, { ...TRUE, c: 0.8 }, { turn: -50 }, { width: 1200, height: 700 })];
    photos.forEach((photo, i) => Object.values(photo.points).forEach((q, k) => { q[2] = 1 + i + (k % 3); }));
    given.length = 0;
    fitPhotos(fitPart, { photos, data });
    const { residuals, jacobian } = given[0];
    // a, b; then c, turn, move for each photo.
    const x = Float64Array.of(0.1, -0.2, 0.3, 0.9, -1.1, 0.7, 0.05, -0.04, 0.1, 0.6, -0.4, 0.3, 1.2, -0.03, 0.02, 0.2);
    const J = jacobian(x);
    const h = 1e-6;
    for (let j = 0; j < x.length; j++) {
      const [up, down] = [h, -h].map((d) => residuals(x.map((v, i) => (i === j ? v + d : v))));
      let size = 0, off = 0;
      up.forEach((v, i) => {
        const want = (v - down[i]) / (2 * h);
        size = Math.max(size, Math.abs(want));
        off = Math.max(off, Math.abs(J[i * x.length + j] - want));
      });
      expect(off / size, `unknown ${j}`).toBeLessThan(1e-6);
    }
  });
});
