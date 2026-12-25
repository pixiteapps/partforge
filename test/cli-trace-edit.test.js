import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = (...args) =>
  execFileSync("node", ["bin/cli.js", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const run = (...args) => spawnSync("node", ["bin/cli.js", ...args], { encoding: "utf8" });

const COLORS = "red=#e02020,white=#ffffff,blue=#2030d0,grey=#808080";
const FILES = ["vector.json", "trace.json", "trace.png"];

describe("partforge trace-edit", () => {
  let dir, base;
  const files = () => FILES.map((f) => readFileSync(`${base}.${f}`));
  const recipe = () => JSON.parse(readFileSync(`${base}.trace.json`, "utf8"));
  const shapes = () => Object.keys(JSON.parse(readFileSync(`${base}.vector.json`, "utf8")).shapes);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pf-trace-edit-"));
    copyFileSync("test/fixtures/trace/flat.png", join(dir, "flat.png"));
    base = join(dir, "flat");
    cli("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS, "--width", "80");
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("recolor --at changes the document and adds one entry to the recipe", () => {
    const out = cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    expect(shapes()).toEqual(["silhouette", "red", "blue", "grey"]);
    expect(recipe().edits).toEqual([{ op: "recolor", at: [0.5, 0.5], to: "blue" }]);
    expect(out).toMatch(/changed: 1592 px; regions: 4 → 4/);
    expect(out).toMatch(/palette/);
  });

  test("the recipe file may be named instead of the base", () => {
    cli("trace-edit", `${base}.trace.json`, "erase", "--at", "0.5,0.5");
    expect(recipe().edits).toEqual([{ op: "erase", at: [0.5, 0.5] }]);
  });

  test("each op's flags reach the recipe", () => {
    cli("trace-edit", base, "erase", "--within", "0.45,0.45:0.55,0.45:0.55,0.55:0.45,0.55");
    cli("trace-edit", base, "fill", "--at", "0.5,0.5", "--to", "white");
    cli("trace-edit", base, "smooth", "--by", "1.5");
    cli("trace-edit", base, "merge", "--from", "white", "--to", "red");
    expect(recipe().edits).toEqual([
      { op: "erase", within: [[0.45, 0.45], [0.55, 0.45], [0.55, 0.55], [0.45, 0.55]] },
      { op: "fill", at: [0.5, 0.5], to: "white" },
      { op: "smooth", byMm: 1.5 },
      { op: "merge", from: "white", to: "red" },
    ]);
    expect(shapes()).toEqual(["silhouette", "red", "blue", "grey"]);
  });

  test("undo restores the previous three files byte for byte", () => {
    const before = files();
    cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    expect(files()[0].equals(before[0])).toBe(false);
    const out = cli("trace-edit", base, "undo");
    files().forEach((f, i) => expect(f.equals(before[i]), FILES[i]).toBe(true));
    expect(out).toMatch(/undone: recolor/);
  });

  test("a skipped edit exits 1 and leaves the files untouched", () => {
    const before = files();
    const r = run("trace-edit", base, "despeckle", "--below", "0.5");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/despeckle changed nothing: no region is narrower than 0\.5 mm/);
    files().forEach((f, i) => expect(f.equals(before[i]), FILES[i]).toBe(true));
  });

  test("undo with no edits is refused", () => {
    const r = run("trace-edit", base, "undo");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/nothing to undo/);
  });

  test("recolor without --to is refused naming recolor's flags", () => {
    const r = run("trace-edit", base, "recolor", "--at", "0.5,0.5");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/recolor needs --to.*recolor takes --at or --within, and --to/s);
  });

  test("a flag of another op is refused naming the op and its flags", () => {
    const r = run("trace-edit", base, "erase", "--at", "0.5,0.5", "--below", "2");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/erase does not take --below.*erase takes --at or --within/s);
    const both = run("trace-edit", base, "erase", "--at", "0.5,0.5", "--within", "0,0:1,0:1,1");
    expect(both.stderr).toMatch(/--at or --within, not both/);
  });

  test("an unknown op and an unknown colour are refused", () => {
    expect(run("trace-edit", base, "paint").stderr).toMatch(/there is no edit "paint"; the edits are recolor, erase, fill, despeckle, smooth, merge, undo/);
    const r = run("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "pink");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/there is no colour "pink"; the colours are red, white, blue, grey/);
    expect(recipe().edits).toEqual([]);
  });

  test("a changed source is refused, naming how to accept it", () => {
    copyFileSync("test/fixtures/trace/blurred.png", join(dir, "flat.png"));
    const r = run("trace-edit", base, "erase", "--at", "0.5,0.5");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/has changed since this recipe was written.*partforge trace --recipe .*--accept-source/s);
  });

  test("tracing the image again over a trace keeps its edits and says so; --reset drops them", () => {
    cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    const again = run("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS, "--width", "80", "--min-feature", "1.2");
    expect(again.status).toBe(0);
    expect(recipe()).toMatchObject({ minFeatureMm: 1.2, edits: [{ op: "recolor", at: [0.5, 0.5], to: "blue" }] });
    expect(shapes()).toEqual(["silhouette", "red", "blue", "grey"]);
    expect(again.stderr).toMatch(/kept 1 edit from .*flat\.trace\.json; pass --reset to drop/);
    const json = JSON.parse(cli("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS, "--json"));
    expect(json.recipe.edits).toHaveLength(1);
    cli("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS, "--reset");
    expect(recipe().edits).toEqual([]);
    expect(shapes()).toEqual(["silhouette", "red", "white", "blue", "grey"]);
  });

  test("tracing ANOTHER image over a trace with edits is refused; --reset or --accept-source decides", () => {
    cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    const before = files();
    const other = join(dir, "other.png");
    copyFileSync("test/fixtures/trace/blurred.png", other);
    const r = run("trace", other, "--out", base, "--colors", COLORS);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/flat\.trace\.json is a trace of another image and has 1 edit.*--reset.*--accept-source/s);
    files().forEach((f, i) => expect(f.equals(before[i]), FILES[i]).toBe(true));
    cli("trace", other, "--out", base, "--colors", COLORS, "--accept-source");
    expect(recipe()).toMatchObject({ source: "other.png", edits: [{ op: "recolor" }] });
    copyFileSync("test/fixtures/trace/flat.png", other);
    cli("trace", other, "--out", base, "--colors", COLORS, "--reset");
    expect(recipe().edits).toEqual([]);
  });

  test("an overlay already beside the trace is made again by an edit; none is made where there was none", () => {
    const overlay = `${base}.trace.overlay.png`;
    cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    expect(existsSync(overlay)).toBe(false);
    cli("trace", "--recipe", `${base}.trace.json`, "--preview-overlay");
    const before = readFileSync(overlay);
    const got = JSON.parse(cli("trace-edit", base, "undo", "--json"));
    expect(got.files.overlay).toBe(overlay);
    expect(readFileSync(overlay).equals(before)).toBe(false);
  });

  test("tracing over a recipe that cannot be read is refused, not overwritten; --reset replaces it", () => {
    cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "blue");
    const broken = `<<<<<<< HEAD\n${readFileSync(`${base}.trace.json`, "utf8")}`;
    writeFileSync(`${base}.trace.json`, broken);
    const r = run("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/flat\.trace\.json cannot be read.*--reset/s);
    expect(readFileSync(`${base}.trace.json`, "utf8")).toBe(broken);
    cli("trace", join(dir, "flat.png"), "--out", base, "--colors", COLORS, "--reset");
    expect(recipe().edits).toEqual([]);
  });

  test("--recipe with --out takes the new recipe's file name as well as its base", () => {
    cli("trace", "--recipe", `${base}.trace.json`, "--out", join(dir, "copy.trace.json"));
    expect(existsSync(join(dir, "copy.vector.json"))).toBe(true);
    expect(existsSync(join(dir, "copy.trace.json.trace.json"))).toBe(false);
  });

  test("--json prints one object with changed, regionsBefore, regionsAfter", () => {
    const got = JSON.parse(cli("trace-edit", base, "recolor", "--at", "0.5,0.5", "--to", "red", "--json"));
    expect(got).toMatchObject({ changed: 1592, regionsBefore: 4, regionsAfter: 3 });
    expect(got.recipe.edits).toHaveLength(1);
    expect(got.files.vector).toBe(`${base}.vector.json`);
    const bad = run("trace-edit", base, "undo", "--json");
    expect(JSON.parse(bad.stdout).undone).toEqual({ op: "recolor", at: [0.5, 0.5], to: "red" });
    const none = run("trace-edit", base, "undo", "--json");
    expect(none.status).toBe(1);
    expect(JSON.parse(none.stdout)).toMatchObject({ ok: false, error: { message: "trace-edit: nothing to undo" } });
  });
});
