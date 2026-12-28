// `fit-bad-declaration`: the sliders and points a part declares for a fit to photos.
import { describe, expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import fitPart from "./fixtures/fit-part.js";

const withFit = (fit, part = fitPart) => ({ ...part, fit: { ...part.fit, ...fit } });
const withControl = (key, change) => ({
  ...fitPart,
  parameters: fitPart.parameters.map((s) => ({
    ...s,
    controls: s.controls.map((c) => (c.key === key ? { ...c, ...change } : c)),
  })),
});
const fitFindings = (part) => {
  const r = lintPart(part);
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule === "fit-bad-declaration" || f.rule === "internal-rule-error");
};

/** The one finding `part` has: an error on `path` whose message says `text`. */
function onlyFinding(part, path, text) {
  const found = fitFindings(part);
  expect(found.map((f) => [f.rule, f.severity, f.path])).toEqual([["fit-bad-declaration", "error", path]]);
  expect(found[0].message).toContain(text);
  expect(found[0].hint).toBeTruthy();
}

test("a good fit lints clean", () => {
  const { errors, warnings, notes } = lintPart(fitPart);
  expect([...errors, ...warnings, ...notes]).toEqual([]);
});

test("a part with no fit has no finding", () => {
  expect(fitFindings({ ...fitPart, fit: undefined })).toEqual([]);
  expect(fitFindings({ ...fitPart, fit: null })).toEqual([]);
  const { fit: _, ...none } = fitPart;
  expect(fitFindings(none)).toEqual([]);
});

describe("a bad declaration is one error on its own path", () => {
  test.each([
    ["a key that is no control", withFit({ shared: ["a", "nope"] }), "fit.shared[1]", '"nope"'],
    ["a control with no max", withControl("c", { max: undefined }), "fit.perPhoto[0]", '"c"'],
    ["a range too wide to measure", withControl("c", { min: -1e308, max: 1e308 }), "fit.perPhoto[0]", "max - min"],
    ["a key in both lists", withFit({ perPhoto: ["c", "a"] }), "fit.perPhoto[1]", '"a"'],
    ["points that is not a function", withFit({ points: { p0: [0, 0, 0] } }), "fit.points", "function"],
    ["a rest for a key the fit does not solve", withFit({ rest: { nope: 1 } }), "fit.rest.nope", '"nope"'],
    ["a list that is not a list", withFit({ shared: "a" }), "fit.shared", "list"],
    // eslint-disable-next-line no-sparse-arrays
    ["a hole in a list", withFit({ shared: ["a", , "b"] }), "fit.shared[1]", "string"],
    ["a Symbol in a list", withFit({ shared: ["a", "b", Symbol("x")] }), "fit.shared[2]", "string"],
    ["a rest key that holds a colon", withFit({ rest: { "x: y": 1 } }), 'fit.rest["x: y"]', '"x: y"'],
    ["a getter that throws", { ...fitPart, get fit() { throw new Error("hostile"); } }, "fit", "hostile"],
    ["a Proxy that throws", { ...fitPart, fit: new Proxy({}, { get() { throw new Error("hostile"); } }) }, "fit", "hostile"],
    ["a fit that is not an object", { ...fitPart, fit: 3 }, "fit", "object"],
  ])("%s", (_name, part, path, text) => onlyFinding(part, path, text));

  test("two mistakes are two errors", () => {
    const found = fitFindings(withFit({ shared: ["a", "nope"], rest: { a: 9 } }));
    expect(found.map((f) => f.path).sort()).toEqual(["fit.rest.a", "fit.shared[1]"]);
  });
});

describe("fit.points is run once where the fit starts when the part declares no data", () => {
  const { data: _, ...bare } = fitPart;
  const withPoints = (points) => withFit({ points }, bare);

  test("good points lint clean, and are asked for once with the defaults", () => {
    const calls = [];
    expect(fitFindings(withPoints((p) => { calls.push({ ...p }); return { n: [p.a, p.b, p.c] }; }))).toEqual([]);
    expect(calls).toEqual([fitPart.defaults]);
  });

  test.each([
    ["a point of two numbers", () => ({ n: [1, 2] }), '"n"'],
    ["a coordinate that is not finite", () => ({ ok: [0, 0, 0], n: [0, NaN, 0] }), '"n"'],
    ["a point that is no list", () => ({ n: 4 }), '"n"'],
    ["a throw", () => { throw new Error("no such table"); }, "no such table"],
    ["a throw of something that is no Error", () => { throw "plain text"; }, "plain text"],
    ["a throw of something with no text", () => { throw Object.create(null); }, "threw"],
    ["a coordinate that throws when read", () => ({ n: { length: 3, get 0() { throw new Error("late"); } } }), "late"],
    ["nothing returned", () => undefined, "object"],
    ["no points", () => ({}), "no points"],
  ])("%s", (_name, points, text) => onlyFinding(withPoints(points), "fit.points", text));

  // The fit starts at `rest`, never at a default that `rest` replaces.
  const startingAt = (a, rest) => ({
    ...withFit({ points: (p) => ({ n: [1 / p.a, p.b, p.c] }), rest: { a: rest } }, bare),
    defaults: { ...fitPart.defaults, a },
  });

  test("points that are bad only at a default rest replaces lint clean", () => {
    expect(fitFindings(startingAt(0, 1))).toEqual([]);
  });

  test("points that are bad at the rest value are an error", () => {
    onlyFinding(startingAt(1, 0), "fit.points", '"n"');
  });

  test("many bad points are one error that counts them", () => {
    onlyFinding(withPoints(() => ({ m: [1], n: [2], o: [0, 0, 0] })), "fit.points", "1 more");
  });

  test("reading data the part does not declare is an error", () => {
    onlyFinding(withPoints((p, data) => data("table")), "fit.points", '"table"');
  });

  test("points cannot change what the other rules read", () => {
    const part = withPoints((p) => { p.a = 99; return { n: [0, 0, 0] }; });
    expect(lintPart(part).ok).toBe(true);
    expect(part.defaults.a).toBe(0.5);
  });

  test("a part with data is not run: lint has no files", () => {
    expect(fitFindings(withFit({ points: () => { throw new Error("ran"); } }))).toEqual([]);
  });
});
