// The Photos section as an author meets it: its example lints clean, builds the traced shape
// where the photo shows it, and is drawn from its own camera.
import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { projectPoint } from "../src/framework/geometry/photo-camera.js";
import { photoView } from "../src/framework/oracle/photo-view.js";
import { lintPart } from "../src/lint.js";
import { bootManifoldKernel, measure } from "../src/testing.js";

const guide = readFileSync(new URL("../docs/AUTHORING-PARTS.md", import.meta.url), "utf8");
const section = guide.split(/^## /m).find((s) => s.startsWith("Photos\n")) ?? "";

let k, part;
beforeAll(async () => {
  k = await bootManifoldKernel();
  const geometry = new URL("../src/framework/geometry/polygon.js", import.meta.url).href;
  const source = section.match(/```js\n([\s\S]*?)```/)[1].replace('"partforge/geometry"', JSON.stringify(geometry));
  ({ default: part } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`));
});

test("the example lints clean", () => {
  const { errors, warnings } = lintPart(part);
  expect([...errors, ...warnings]).toEqual([]);
});

test("the traced leaf stands on the tile's top face, where the photo shows it", () => {
  const { camera, lines } = part.photos.tile;
  const row = measure(k, part, "tile").subparts[0];
  expect(row.bbox).toEqual([60, 40, 8]);
  // The leaf was traced from these points of the top face, to 3 decimals of the photo.
  const traced = [[14, 20], [22, 11], [34, 10], [46, 20], [34, 30], [22, 29]];
  const area = traced.reduce((sum, [x, y], i) => { const [a, b] = traced[(i + 1) % 6]; return sum + (x * b - a * y) / 2; }, 0);
  expect(Math.abs(row.volume - (60 * 40 * 6 + 2 * area))).toBeLessThan(15);
  traced.forEach((p, i) => projectPoint(camera, [...p, 6]).forEach((c, n) => expect(c).toBeCloseTo(lines.leaf[i][n], 3)));
});

test("the part is drawn from the example's camera", async () => {
  expect(await photoView(k, part, { name: "tile", maxWidth: 120, maxHeight: 120 })).toMatchObject({ ok: true, ref: "a3f2c1d9", view: "tile" });
});

test("the section stays short, and the rule catalog leads to it", () => {
  expect(section.replace(/\s*---\s*$/, "").split("\n").length).toBeLessThanOrEqual(40);
  expect(guide).toMatch(/^\*\*Photos\*\*[\s\S]*?See "Photos"/m);
});
