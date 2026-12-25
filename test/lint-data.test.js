// Lint runs a part's build with no kernel and no data files, so k.data refuses there
// (DATA_IN_DRY_RUN). That is nothing the author can fix, so no rule reports it.
import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import fixture from "./fixtures/data-cage-part.js";

const partWith = (build, extra = {}) => ({
  meta: { title: "T" },
  defaults: {},
  parts: { body: { views: ["main"], build } },
  views: { main: { label: "Main" } },
  ...extra,
});
const findings = (part, rule) => {
  const { errors, warnings, notes } = lintPart(part);
  return [...errors, ...warnings, ...notes].filter((f) => f.rule === rule);
};

test("a build that reads k.data reports no build-throws of any severity", () => {
  expect(findings(fixture, "build-throws")).toEqual([]);
  expect(lintPart(fixture).ok).toBe(true);
});

test("a declared probe that reads k.data reports no probe-throws", () => {
  const part = partWith((k) => k.box({ size: [1, 1, 1] }), { probes: { x: (k) => k.data("cage").points.data[0] } });
  expect(findings(part, "probe-throws")).toEqual([]);
});

test("a build that throws before k.data still reports the error", () => {
  const part = partWith((k, p) => { p.missing.size; return k.data("cage"); });
  const found = findings(part, "build-throws");
  expect(found).toHaveLength(1);
  expect(lintPart(part).errors).toContainEqual(found[0]);
});

test("a declared probe that throws before k.data still reports the error", () => {
  const part = partWith((k) => k.box({ size: [1, 1, 1] }), { probes: { x: (k, p) => { p.missing.size; return k.data("cage"); } } });
  expect(findings(part, "probe-throws")).toHaveLength(1);
});

// A build that swallows the refusal and then fails for want of the data is the refusal's
// doing: the read is on record, so the throw is a note, not an error.
test("a throw that follows a swallowed refusal is a note", () => {
  const part = partWith((k) => { let hand; try { hand = k.data("cage"); } catch { /* none */ } return k.box({ size: hand.size }); });
  expect(lintPart(part).errors).toEqual([]);
  expect(findings(part, "build-throws")).toHaveLength(1);
});
