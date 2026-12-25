// The numeric data asset as an author meets it: the guide's section names every number type
// the parser reads, the parser is public, and the refusals are findable by their own text.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import * as geometry from "../src/framework/geometry/polygon.js";
import { DATA_DTYPES, parseDataFile } from "../src/framework/geometry/data-format.js";
import { createDataStore } from "../src/framework/geometry/data-store.js";
import { matchPattern, parsePatterns } from "../src/testing/error-patterns.js";

const doc = (name) => readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");
const guide = doc("AUTHORING-PARTS.md");
const patterns = doc("ERROR-PATTERNS.md");
const section = guide.split(/^## /m).find((s) => s.startsWith("Numeric data\n")) ?? "";
const thrown = (fn) => { try { fn(); } catch (e) { return e.message; } return null; };

describe("the authoring guide", () => {
  test("has a Numeric data section naming every number type", () => {
    expect(section).not.toBe("");
    for (const dtype of Object.keys(DATA_DTYPES)) expect(section, dtype).toContain(`\`${dtype}\``);
  });

  test("lists k.data in the kernel API", () => {
    expect(guide).toMatch(/^\| `k\.data\(name\)` \|/m);
  });
});

test("partforge/geometry exports parseDataFile", () => {
  expect(geometry.parseDataFile).toBe(parseDataFile);
});

describe("ERROR-PATTERNS.md", () => {
  const live = parsePatterns(patterns);

  test("carries the unknown-name message in full", () => {
    const message = thrown(() => createDataStore().read("<name>"));
    expect(message).toBe('data: unknown data "<name>" — declare it in the part\'s `data` field');
    expect(patterns).toContain(message);
  });

  test.each([
    ["data-unknown-name", () => createDataStore().read("face")],
    ["data-file-refused", () => parseDataFile(new Uint8Array(3))],
    ["data-step-needs-occt", () => { throw new Error("needs OCCT backend"); }], // export-controller.js
  ])("%s matches the error thrown", (id, fn) => {
    expect(matchPattern(thrown(fn), live)).toEqual(expect.objectContaining({ id }));
  });

  test("explains a faceted STEP", () => {
    const entry = patterns.split(/^## /m).find((s) => s.startsWith("data-step-faceted\n")) ?? "";
    expect(entry).toContain("The geometry-free dry run has no data files, so the export cannot tell whether");
    expect(entry).toContain('set `meta.backend: "occt"`: the export then builds it exactly.');
  });
});
