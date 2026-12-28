import { describe, it, expect } from "vitest";
import { readFit } from "../src/framework/fit/declaration.js";
import fitPart from "./fixtures/fit-part.js";

const withFit = (fit) => ({ ...fitPart, fit: { ...fitPart.fit, ...fit } });
const withControl = (key, change) => ({
  ...fitPart,
  parameters: fitPart.parameters.map((s) => ({
    ...s,
    controls: s.controls.map((c) => (c.key === key ? { ...c, ...change } : c)),
  })),
});

/** The one problem `part` has: it starts with `path` and names `key`. */
function onlyProblem(part, path, key) {
  const read = readFit(part);
  expect(read.ok).toBe(false);
  expect(read.problems).toHaveLength(1);
  expect(read.problems[0].startsWith(`${path}: `), read.problems[0]).toBe(true);
  expect(read.problems[0]).toContain(key);
}

describe("readFit", () => {
  it("reads a good declaration", () => {
    expect(readFit(fitPart)).toEqual({
      ok: true,
      shared: ["a", "b"],
      perPhoto: ["c"],
      bounds: {
        a: { min: -2, max: 2, step: 0.1, rest: 0.5 },
        b: { min: -2, max: 2, step: 0.1, rest: 0.5 },
        c: { min: 0, max: 1, step: 0.05, rest: 0 },
      },
      points: fitPart.fit.points,
    });
  });

  it("takes rest over the default, and either list left out", () => {
    const read = readFit({ ...fitPart, fit: { points: fitPart.fit.points, shared: ["a"], rest: { a: -1 } } });
    expect(read).toMatchObject({ ok: true, shared: ["a"], perPhoto: [], bounds: { a: { rest: -1 } } });
  });

  it("refuses a key that is no control", () => {
    onlyProblem(withFit({ shared: ["a", "nope"] }), "fit.shared[1]", '"nope"');
  });

  it("refuses a control the person cannot slide between two ends", () => {
    onlyProblem(withControl("b", { max: undefined }), "fit.shared[1]", '"b"');
    onlyProblem(withControl("b", { max: -2 }), "fit.shared[1]", '"b"');
    onlyProblem(withControl("b", { type: "checkbox" }), "fit.shared[1]", '"b"');
    onlyProblem(withControl("c", { hidden: true }), "fit.perPhoto[0]", '"c"');
  });

  it("refuses a key listed twice", () => {
    onlyProblem(withFit({ perPhoto: ["c", "a"] }), "fit.perPhoto[1]", '"a"');
    onlyProblem(withFit({ shared: ["a", "b", "a"] }), "fit.shared[2]", '"a"');
  });

  it("refuses points that is not a function", () => {
    onlyProblem(withFit({ points: { p0: [0, 0, 0] } }), "fit.points", "function");
  });

  it("refuses a rest that names a key the fit does not solve, or a value outside the range", () => {
    onlyProblem(withFit({ rest: { nope: 1 } }), "fit.rest.nope", '"nope"');
    onlyProblem(withFit({ rest: { a: 9 } }), "fit.rest.a", '"a"');
    onlyProblem(withFit({ rest: { a: "1" } }), "fit.rest.a", '"a"');
  });

  it("refuses a control with no usable default and no rest", () => {
    const part = { ...fitPart, defaults: { a: 0.5, b: 0.5 } };
    onlyProblem(part, "fit.perPhoto[0]", '"c"');
    expect(readFit({ ...part, fit: { ...part.fit, rest: { c: 0.2 } } }).ok).toBe(true);
  });

  it("refuses lists that are not lists, and a fit with nothing to solve", () => {
    onlyProblem(withFit({ shared: "a" }), "fit.shared", "list");
    onlyProblem(withFit({ shared: [], perPhoto: [] }), "fit.shared", "no control");
  });

  it("says so when there is no fit, and never throws", () => {
    expect(readFit({ ...fitPart, fit: undefined })).toEqual({ ok: false, problems: ["the part declares no fit"] });
    for (const part of [null, undefined, {}, { fit: 3 }, { fit: {} }, { fit: { points() {}, shared: [null], rest: 4 } }]) {
      expect(readFit(part).ok).toBe(false);
    }
  });
});
