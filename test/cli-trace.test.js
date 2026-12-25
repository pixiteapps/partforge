import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateVectorDocument } from "../src/framework/geometry/vector-format.js";
import { readPng } from "./helpers/trace-fixtures.js";

// execFileSync, as test/cli-ingest.test.js: what is under test is the CLI's wiring.
const cli = (...args) =>
  execFileSync("node", ["bin/cli.js", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const run = (...args) => spawnSync("node", ["bin/cli.js", ...args], { encoding: "utf8" });

const COLORS = "red=#e02020,white=#ffffff,blue=#2030d0,grey=#808080";
const FILES = ["vector.json", "trace.json", "trace.png"];

describe("partforge trace", () => {
  let dir, src, base;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pf-trace-"));
    src = join(dir, "flat.png");
    copyFileSync("test/fixtures/trace/flat.png", src);
    base = join(dir, "out", "flat");
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("writes the three files and the document loads", () => {
    const out = cli("trace", src, "--out", base, "--colors", COLORS, "--width", "80");
    for (const f of FILES) expect(existsSync(`${base}.${f}`)).toBe(true);
    const doc = JSON.parse(readFileSync(`${base}.vector.json`, "utf8"));
    expect(() => validateVectorDocument(doc, "flat")).not.toThrow();
    expect(Object.keys(doc.shapes)).toEqual(["silhouette", "red", "white", "blue", "grey"]);
    const recipe = JSON.parse(readFileSync(`${base}.trace.json`, "utf8"));
    expect(recipe).toMatchObject({ format: "partforge-trace", version: 1, source: "../flat.png", subject: "all", widthMm: 80, edits: [] });
    expect(recipe.sourceHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const preview = readPng(`${base}.trace.png`);
    expect([preview.width, preview.height]).toEqual([320, 240]);
    expect(out).toMatch(/red\s+#e02020/);
    expect(out).toMatch(/regions/);
    expect(out).toMatch(/flat\.vector\.json/);
    expect(existsSync(`${base}.trace.overlay.png`)).toBe(false);
  });

  test("--json prints one object and nothing else on stdout", () => {
    const out = cli("trace", src, "--out", base, "--colors", COLORS, "--json");
    const got = JSON.parse(out);
    expect(Object.keys(got).sort()).toEqual(["files", "palette", "recipe", "regions", "skipped", "totals", "warnings"]);
    expect(got.files).toEqual({ vector: `${base}.vector.json`, recipe: `${base}.trace.json`, preview: `${base}.trace.png` });
    expect(got.palette.map((c) => c.name)).toEqual(["red", "white", "blue", "grey"]);
    expect(got.regions[0]).toMatchObject({ id: 1, color: "grey" });
    expect(got.labelMap).toBeUndefined();
  });

  test("--json reports a failure as one object, exit 1", () => {
    const r = run("trace", src, "--out", base, "--colors", "red=#e02020", "--json");
    expect(r.status).toBe(1);
    const got = JSON.parse(r.stdout);
    expect(got.ok).toBe(false);
    expect(got.error.message).toMatch(/^trace: --colors .*2 to 8 colours/);
  });

  test("warnings go to stderr", () => {
    const r = run("trace", src, "--out", base, "--colors", `${COLORS},green=#00c040`);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/warning: colour "green" has no regions/);
  });

  test("a JPEG is refused naming the file and PNG", () => {
    const jpg = join(dir, "photo.jpg");
    writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
    const r = run("trace", jpg, "--out", base, "--colors", COLORS);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/image\/jpeg/);
    expect(r.stderr).toContain(jpg);
    expect(r.stderr).toMatch(/PNG/);
    expect(existsSync(`${base}.vector.json`)).toBe(false);
  });

  test("--recipe makes the same three files again, byte for byte", () => {
    cli("trace", src, "--out", base, "--colors", COLORS);
    const before = FILES.map((f) => readFileSync(`${base}.${f}`));
    for (const f of ["vector.json", "trace.png"]) rmSync(`${base}.${f}`);
    cli("trace", "--recipe", `${base}.trace.json`);
    FILES.forEach((f, i) => expect(readFileSync(`${base}.${f}`).equals(before[i]), f).toBe(true));
  });

  test("--recipe with a changed source is refused; --accept-source takes it and updates the hash", () => {
    cli("trace", src, "--out", base, "--colors", COLORS);
    const hash = JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).sourceHash;
    copyFileSync("test/fixtures/trace/blurred.png", src);
    const r = run("trace", "--recipe", `${base}.trace.json`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/flat\.png has changed since this recipe was written.*--accept-source/s);
    expect(JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).sourceHash).toBe(hash);
    cli("trace", "--recipe", `${base}.trace.json`, "--accept-source");
    expect(JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).sourceHash).not.toBe(hash);
  });

  test("--recipe with a missing source names the file", () => {
    cli("trace", src, "--out", base, "--colors", COLORS);
    rmSync(src);
    const r = run("trace", "--recipe", `${base}.trace.json`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/cannot read the source image .*flat\.png/);
  });

  test("--recipe --width 40 halves the document's size and keeps the edits list", () => {
    cli("trace", src, "--out", base, "--colors", COLORS, "--width", "80", "--min-feature", "1");
    const width = () => {
      const doc = JSON.parse(readFileSync(`${base}.vector.json`, "utf8"));
      const xs = doc.shapes.silhouette.regions.flatMap((r) => r.outer.points.map((p) => p[0]));
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(width()).toBe(80);
    cli("trace", "--recipe", `${base}.trace.json`, "--width", "40");
    expect(width()).toBe(40);
    const recipe = JSON.parse(readFileSync(`${base}.trace.json`, "utf8"));
    expect(recipe).toMatchObject({ widthMm: 40, minFeatureMm: 1, edits: [] });
    expect(recipe.colors).toHaveLength(4);
  });

  test("an outline subject is kept in the recipe, and --no-refine with it", () => {
    cli("trace", src, "--out", base, "--colors", COLORS, "--subject", "0.2,0.2:0.8,0.2:0.8,0.8:0.2,0.8", "--no-refine");
    const recipe = JSON.parse(readFileSync(`${base}.trace.json`, "utf8"));
    expect(recipe.subject).toEqual({ outline: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]], refine: false });
  });

  test("a mask subject is read, and kept relative to the recipe", () => {
    copyFileSync("test/fixtures/trace/flat.mask.png", join(dir, "m.png"));
    const out = JSON.parse(cli("trace", src, "--out", base, "--colors", "red=#e02020,white=#ffffff,blue=#2030d0",
      "--subject", `mask:${join(dir, "m.png")}`, "--json"));
    expect(out.recipe.subject).toEqual({ mask: "../m.png" });
    expect(out.recipe.maskHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(out.palette.map((c) => c.regions)).toEqual([1, 1, 1]);
    cli("trace", "--recipe", `${base}.trace.json`);
  });

  test("--recipe with a changed mask is refused; --accept-source takes it and updates the hash", () => {
    copyFileSync("test/fixtures/trace/flat.mask.png", join(dir, "m.png"));
    cli("trace", src, "--out", base, "--colors", "red=#e02020,white=#ffffff,blue=#2030d0", "--subject", `mask:${join(dir, "m.png")}`);
    const hash = JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).maskHash;
    copyFileSync("test/fixtures/trace/shared.mask.png", join(dir, "m.png"));
    const r = run("trace", "--recipe", `${base}.trace.json`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/m\.png has changed since this recipe was written.*--accept-source/s);
    cli("trace", "--recipe", `${base}.trace.json`, "--accept-source");
    expect(JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).maskHash).not.toBe(hash);
    // A subject that is no longer a mask drops the hash.
    cli("trace", "--recipe", `${base}.trace.json`, "--subject", "all", "--colors", COLORS);
    expect(JSON.parse(readFileSync(`${base}.trace.json`, "utf8")).maskHash).toBeUndefined();
  });

  test("no temporary file is left beside the outputs", () => {
    cli("trace", src, "--out", base, "--colors", COLORS);
    expect(readdirSync(join(dir, "out")).sort()).toEqual(["flat.trace.json", "flat.trace.png", "flat.vector.json"]);
  });

  test("a point outside 0..1 is clamped; a bad --subject point is refused naming the point", () => {
    cli("trace", src, "--out", base, "--colors", COLORS, "--subject", "0.1,0.1:0.5,1.7:0.9,0.1", "--no-refine");
    const r = run("trace", src, "--out", base, "--colors", COLORS, "--subject", "0.1,0.1:0.5;0.2:0.9,0.1");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--subject point 2 is "0\.5;0\.2"/);
  });

  test("--preview-overlay writes the overlay too", () => {
    cli("trace", src, "--out", base, "--colors", COLORS, "--preview-overlay");
    const overlay = readPng(`${base}.trace.overlay.png`);
    expect([overlay.width, overlay.height]).toEqual([320, 240]);
  });

  test("--out is required, and so is --colors", () => {
    const a = run("trace", src, "--colors", COLORS);
    expect(a.status).toBe(1);
    expect(a.stderr).toMatch(/--out/);
    const b = run("trace", src, "--out", base);
    expect(b.status).toBe(1);
    expect(b.stderr).toMatch(/--colors/);
  });
});
