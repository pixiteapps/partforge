// The photo fit's answers to the last bit, recorded before its camera code moved to
// solve/camera-pose.js: sharing that code must not move one of them. The clock stands
// still, so no answer depends on the machine's speed.
//
// Re-record only for a change that is meant to move the fit's answers:
//   PARTFORGE_RECORD_FIT_GOLDEN=1 npx vitest run test/fit-golden.test.js
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fitPhotos } from "../src/framework/oracle/fit.js";
import part, { table } from "./fixtures/fit-part.js";
import { fitPhoto } from "./helpers/fit-photo.js";

const FILE = new URL("./fixtures/fit-golden.json", import.meta.url);
const RECORD = process.env.PARTFORGE_RECORD_FIT_GOLDEN === "1";
const data = () => table;

/** The photo with every point moved by up to `px` each way, the same on every run. */
function noisy(photo, px) {
  let n = 0;
  const points = Object.fromEntries(Object.entries(photo.points).map(([name, [x, y, sigma]]) => {
    n++;
    return [name, [x + px * Math.sin(12.9 * n), y + px * Math.sin(78.2 * n), sigma]];
  }));
  return { ...photo, points };
}

const front = fitPhoto(part, { a: 1.2, b: -0.8, c: 0.4 }, data, { id: "front" });
const side = fitPhoto(part, { a: 1.2, b: -0.8, c: 0.8 }, data, { id: "side", turn: 70, away: 300, width: 1200, height: 900 });
const inputs = {
  "one photo": { photos: [front] },
  "two photos": { photos: [front, side] },
  "one photo with noise": { photos: [noisy(front, 2)] },
};

describe("fitPhotos' recorded answers", () => {
  const got = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [
    name, JSON.parse(JSON.stringify(fitPhotos(part, { ...input, data, now: () => 0 }))),
  ]));
  if (RECORD) writeFileSync(FILE, `${JSON.stringify(got, null, 2)}\n`);
  const golden = JSON.parse(readFileSync(FILE, "utf8"));

  it.each(Object.keys(inputs))("%s", (name) => {
    expect(got[name]).toEqual(golden[name]); // exact, no tolerance
  });
});
