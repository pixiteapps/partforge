// The photo fit as an author meets it: the guide's section states the fit's own limits, and
// its example part lints clean and can be fitted.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { FIT_BUDGET_MS, FIT_HUBER, FIT_MAX_PHOTOS, FIT_MIN_POINTS, fitPhotos } from "../src/framework/oracle/fit.js";
import { table } from "./fixtures/fit-part.js";
import { fitPhoto } from "./helpers/fit-photo.js";

const TITLE = "Fitting sliders to points on a photo";
const guide = readFileSync(new URL("../docs/AUTHORING-PARTS.md", import.meta.url), "utf8");
const sections = guide.split(/^## /m);
const at = sections.findIndex((s) => s.startsWith(`${TITLE}\n`));
const section = sections[at] ?? "";

test("the guide has the section, right after Numeric data", () => {
  expect(sections[at - 1]).toMatch(/^Numeric data\n/);
});

test("it states the fit's own limits", () => {
  const prose = section.replace(/\s+/g, " ");
  expect(prose).toContain(`at least ${FIT_MIN_POINTS} `);
  expect(prose).toContain(`at most ${FIT_MAX_PHOTOS} photos`);
  expect(prose).toContain(`${FIT_BUDGET_MS / 1000} seconds`);
  expect(prose).toContain(`${FIT_HUBER} sigmas`);
});

test("the rule catalog and the command list lead to it", () => {
  expect(guide).toMatch(/^\*\*Fits to photos\*\*[\s\S]*?"Fitting sliders to points on a photo"/m);
  expect(sections.find((s) => s.startsWith("Verifying a part headlessly"))).toMatch(/`--fit <photos\.json>`/);
});

// The example runs as it is written, with the fixture's numbers in place of its file.
test("the example part lints clean, and a photo of it gives its sliders back", async () => {
  const source = section.match(/```js\n([\s\S]*?)```/)[1];
  const url = 'new URL("./assets/marks.safetensors", import.meta.url)';
  expect(source).toContain(url);
  const { default: part } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source.replace(url, '"marks"'))}`);
  expect(lintPart(part).errors).toEqual([]);

  const { base } = table;
  const moved = (by) => ({ ...base, data: base.data.map((_, i) => by * Math.sin(7.3 * i * by)) });
  const data = () => ({ base, stretch: moved(8), bulge: moved(6), bend: moved(10) });
  const out = fitPhotos(part, { photos: [fitPhoto(part, { stretch: 0.7, bulge: 0.3, bend: 0.6 }, data)], data });
  expect(out.error).toBeUndefined();
  expect(Math.abs(out.values.stretch - 0.7)).toBeLessThan(0.1);
  expect(Math.abs(out.values.bulge - 0.3)).toBeLessThan(0.1);
  expect(Math.abs(out.photos[0].values.bend - 0.6)).toBeLessThan(0.1);
});
