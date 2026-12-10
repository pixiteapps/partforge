// The traced-badge reference part: an image traced by `partforge trace`, used as
// one sub-part per colour over a base cut from the trace's own silhouette.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import part from "../src/parts/traced-badge.js";

const cli = (...args) =>
  execFileSync("node", ["bin/cli.js", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const PART = "src/parts/traced-badge.js";
const ASSETS = "src/parts/assets";

describe("traced-badge", () => {
  test("declares one view and the trace's vector file", () => {
    expect(Object.keys(part.views)).toEqual(["badge"]);
    expect(Object.keys(part.vectors)).toEqual(["badge"]);
  });

  test("lint has no errors or warnings", () => {
    const r = JSON.parse(cli("lint", PART, "--json"));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("measure: a base and three colours, all watertight, none overlapping, verify passes", () => {
    const r = JSON.parse(cli("measure", PART, "--json"));
    const report = r.measure ?? r;
    expect(report.subparts.map((s) => s.name)).toEqual(["base", "cream", "green", "dark"]);
    for (const s of report.subparts) expect(s.watertight, s.name).toBe(true);
    expect((r.verify ?? report.verify).ok).toBe(true);
    // Each colour is the trace's region at the default size: the volumes are the
    // region areas (mm²) times the colour layer's thickness.
    const volume = Object.fromEntries(report.subparts.map((s) => [s.name, s.volume]));
    expect(volume.cream / 0.6).toBeCloseTo(950, -1);
    expect(volume.green / 0.6).toBeCloseTo(292, -1);
    // No gap either: the three colours together cover the silhouette the base was offset from.
    const colours = volume.cream + volume.green + volume.dark;
    expect(colours / 0.6).toBeGreaterThan(1750);
    expect(colours / 0.6).toBeLessThan(1800);
  });

  test("the committed vector file is what its recipe makes, byte for byte", () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-badge-"));
    try {
      for (const f of ["traced-badge.png", "traced-badge.trace.json"]) copyFileSync(join(ASSETS, f), join(dir, f));
      cli("trace", "--recipe", join(dir, "traced-badge.trace.json"));
      expect(readFileSync(join(dir, "traced-badge.vector.json"), "utf8")).toBe(readFileSync(join(ASSETS, "traced-badge.vector.json"), "utf8"));
      expect(readFileSync(join(dir, "traced-badge.trace.json"), "utf8")).toBe(readFileSync(join(ASSETS, "traced-badge.trace.json"), "utf8"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
