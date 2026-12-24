// A part's `data` reaches the kernel the CLI and partforge/testing boot. Manifold only: the
// two WASM kernels never boot in one process (data-kernel-occt.test.js has the OCCT boot).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { measure } from "../src/framework/oracle/measure.js";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import part from "./fixtures/data-cage-part.js";

const CLI = fileURLToPath(new URL("../bin/cli.js", import.meta.url));
const PART = fileURLToPath(new URL("./fixtures/data-cage-part.js", import.meta.url));
// execFileSync throws on a non-zero exit, so a returned string is also an exit of 0.
// --no-lint: these tests are about the real kernel, and lint runs the build without one.
const cliMeasure = (...flags) => execFileSync("node", [CLI, "measure", PART, "--no-lint", ...flags], { encoding: "utf8" });

test("partforge measure builds a part from its data file", () => {
  expect(cliMeasure()).toContain("watertight");
});

test("a declared probe reads the data file", () => {
  expect(JSON.parse(cliMeasure("--json")).probes.firstX).toBe(-10);
});

test("bootManifoldKernel({ data }) registers a file: URL, and a param moves the stored points", async () => {
  const kernel = await bootManifoldKernel({ data: part.data });
  const volumeAt = (bulge) => measure(kernel, part, "v", { bulge }).subparts[0].volume;
  expect(volumeAt(3)).toBeGreaterThan(volumeAt(0));
});
