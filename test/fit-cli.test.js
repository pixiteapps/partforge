// `partforge measure <part> --fit <photos.json>`: fitPhotos from the command line.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIT_MAX_PHOTOS, fitPhotos } from "../src/framework/oracle/fit.js";
import part, { table } from "./fixtures/fit-part.js";
import { fitPhoto } from "./helpers/fit-photo.js";

const CLI = fileURLToPath(new URL("../bin/cli.js", import.meta.url));
const PART = fileURLToPath(new URL("./fixtures/fit-part.js", import.meta.url));
const NO_FIT = fileURLToPath(new URL("../src/parts/demo.js", import.meta.url));

const data = () => table;
const few = fitPhoto(part, {}, data, { id: "few" });
few.points = Object.fromEntries(Object.entries(few.points).slice(0, 5));
const photos = [fitPhoto(part, { a: 1.2, b: -0.8, c: 0.4 }, data, { id: "front" }), few];
const direct = fitPhotos(part, { photos, data });

let dir;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "partforge-fit-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const file = (name, content) => {
  const path = join(dir, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
};
const measure = (...args) => spawnSync("node", [CLI, "measure", ...args], { encoding: "utf8" });

describe("partforge measure --fit", () => {
  it("prints the fit as JSON and exits 0, from { photos } or the list itself", () => {
    for (const path of [file("photos.json", { photos }), file("list.json", photos)]) {
      const run = measure(PART, "--fit", path, "--json");
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual(direct);
    }
  });

  it("prints the shared values, a line for each photo and the overall error, and writes --out", () => {
    const out = join(dir, "deep", "fit.json");
    const run = measure(PART, "--fit", file("photos.json", { photos }), "--out", out);
    expect(run.status, run.stderr).toBe(0);
    const px = `${direct.rmsPx.toFixed(2)} px`;
    expect(run.stdout.split("\n").slice(0, 4)).toEqual([
      `shared  a=${direct.values.a} b=${direct.values.b}`,
      `front   c=${direct.photos[0].values.c}  40 points, error ${px}`,
      "few     skipped: it has 5 usable points; a fit needs 12",
      `error   ${px} over 1 of 2 photos`,
    ]);
    expect(run.stdout).toContain(`wrote ${out}`);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(direct);
  });

  it("says so when no photo could be used, and exits 0", () => {
    const run = measure(PART, "--fit", file("few.json", [{ ...few, id: undefined }]));
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("photo 1  skipped: ");
    expect(run.stdout).toContain("no photo could be used: these are the values the fit starts from");
  });

  it("exits 1 when the part declares no fit", () => {
    const path = file("photos.json", { photos });
    const plain = measure(NO_FIT, "--fit", path);
    expect(plain.status).toBe(1);
    expect(plain.stdout).toContain("the part declares no fit");
    const json = measure(NO_FIT, "--fit", path, "--json");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({ error: "the part declares no fit" });
  });

  it("exits 1 when the part gives no points", () => {
    const bare = file("bare.js", `import part from ${JSON.stringify(pathToFileURL(PART).href)};
export default { ...part, fit: { ...part.fit, points: () => ({}) } };`);
    const run = measure(bare, "--fit", file("photos.json", { photos }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("fit: ✗ fit.points returned no points");
  });

  it("exits 1 on more photos than a fit takes", () => {
    const many = (n) => file(`many-${n}.json`, Array.from({ length: n }, () => few));
    const over = measure(PART, "--fit", many(FIT_MAX_PHOTOS + 1));
    expect(over.status).toBe(1);
    expect(over.stdout).toContain("fit: ✗ 17 photos were given; a fit takes at most 16");
    const most = measure(PART, "--fit", many(FIT_MAX_PHOTOS));
    expect(most.status, most.stderr).toBe(0);
  });

  it.each([
    ["a file that is not there", null, /cannot read .*nowhere\.json/],
    ["a file that is not JSON", "{ photos", /bad\.json" is not JSON/],
    ["a file with no photos", { pictures: [] }, /bad\.json" holds no photos/],
    ["photos that are no list", { photos: { front: {} } }, /bad\.json" holds no photos/],
    ["null", "null", /bad\.json" holds no photos/],
  ])("refuses %s, naming it", (_, content, message) => {
    const run = measure(PART, "--fit", content === null ? join(dir, "nowhere.json") : file("bad.json", content));
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(message);
  });

  it.each([
    ["--ranges", ["--ranges"]],
    ["--drag", ["--drag", "tip", "--turn", "5"]],
    ["--process", ["--process", "fdm-pla"]],
    ["--no-verify", ["--no-verify"]],
    ["--no-lint", ["--no-lint"]],
    ["a view", ["block"]],
  ])("refuses %s, with the usage", (_, extra) => {
    const run = measure(PART, "--fit", "photos.json", ...extra);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/does not apply with --fit/);
    expect(run.stderr).toMatch(/usage: partforge measure[\s\S]*--fit <photos\.json>/);
  });
});
