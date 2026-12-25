import { expect, test, afterAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { rmSync, existsSync, readFileSync } from "node:fs";

const run = (args) => execFileSync("node", ["bin/cli.js", ...args], { encoding: "utf8" });

// Render into a per-file output dir, not the shared default `render/`. Two CLI test
// files both rendering to (and rmSync-ing) `render/` race under vitest's parallel
// file execution — one file's afterAll deletes it mid-render in the other.
const OUT = "test/.cli-render";

afterAll(() => {
  rmSync(OUT, { recursive: true, force: true });
});

test("CLI measure prints a report and exits 0 — no file unless --out asks for one", () => {
  const out = run(["measure", "src/parts/demo.js"]);
  expect(out).toMatch(/Spacer \/ spacer/);
  expect(out).toMatch(/watertight ✓/);
  expect(existsSync("measure-spacer-spacer.json")).toBe(false); // no droppings in the consumer's cwd
});

test("CLI measure --out writes the JSON report where asked", () => {
  const out = run(["measure", "src/parts/demo.js", "--out", `${OUT}/report.json`]);
  expect(out).toMatch(/wrote test\/\.cli-render\/report\.json/);
  const report = JSON.parse(readFileSync(`${OUT}/report.json`, "utf8"));
  expect(report.ok).toBe(true);
  expect(report.subparts[0].name).toBe("spacer");
});

test("an unknown flag fails loudly instead of being silently ignored", () => {
  let err;
  try { run(["render", "src/parts/demo.js", "spacer", "--viwes", "iso"]); } catch (e) { err = e; }
  expect(err).toBeTruthy();
  expect(`${err.stderr}`).toMatch(/viwes/); // the typo is named, with usage
  expect(`${err.stderr}`).toMatch(/usage: partforge render/);
});

test("--process without a value fails loudly instead of dropping the profile", () => {
  let err;
  try { run(["measure", "src/parts/demo.js", "--process"]); } catch (e) { err = e; }
  expect(err).toBeTruthy();
  expect(`${err.stderr}`).toMatch(/process/);
});

test("CLI render writes a PNG for the requested angle", () => {
  const out = run(["render", "src/parts/demo.js", "spacer", "--views", "iso", "--out", OUT]);
  expect(out).toMatch(/wrote test\/\.cli-render\/spacer-spacer-iso\.png/);
  expect(existsSync(`${OUT}/spacer-spacer-iso.png`)).toBe(true);
});

test("CLI exits non-zero on a bad part path", () => {
  expect(() => run(["measure", "src/parts/does-not-exist.js"])).toThrow();
});

const runFail = (args) => {
  try { run(args); } catch (e) { return e; }
  throw new Error("expected non-zero exit");
};

test("measure --json crash contract: structured JSON on stdout, exit 1", () => {
  const err = runFail(["measure", "test/fixtures/no-such-part.js", "--json"]);
  const payload = JSON.parse(`${err.stdout}`);   // stdout is PURE JSON on the crash path
  expect(payload.ok).toBe(false);
  expect(payload.error.message).toMatch(/cannot load part/);
});

test("measure crash without --json keeps the human message on stderr", () => {
  const err = runFail(["measure", "test/fixtures/no-such-part.js"]);
  expect(`${err.stderr}`).toMatch(/measure failed: cannot load part/);
});

test("failing verify checks carry hints in the written report", () => {
  runFail(["measure", "test/fixtures/bad-verify-part.js", "--out", `${OUT}/bad.json`]);
  const report = JSON.parse(readFileSync(`${OUT}/bad.json`, "utf8"));
  expect(report.verify.failures.length).toBeGreaterThan(0);
  for (const f of report.verify.failures) expect(f.hint, `${f.metric} lacks a hint`).toBeTruthy();
});

test("human verify output appends hint lines on failures", () => {
  const err = runFail(["measure", "test/fixtures/bad-verify-part.js"]);
  expect(`${err.stdout}`).toMatch(/hint: /);
});

test("CLI measure prints near-misses (report-only — exit stays 0)", () => {
  const out = run(["measure", "test/fixtures/gap-part.js"]);
  expect(out).toMatch(/near-misses: left×right \(0\.20mm at \[/);
});

test("measure preloads a part's declared fonts before building", () => {
  // Regression: bootKernel ignored part.fonts, so a part using a named font
  // built in the browser but died headlessly with `unknown font "heading"`.
  const out = run(["measure", "test/fixtures/font-part.js"]);
  expect(out).toMatch(/FontRig \/ v/);
  expect(out).toMatch(/watertight ✓/);
});

test("CLI measure prints 'near-misses: none' on a clean part", () => {
  const out = run(["measure", "src/parts/demo.js"]);
  expect(out).toMatch(/near-misses: none/);
});

test("CLI measure prints each limb's bone lengths and the body's size at each joint", () => {
  const out = run(["measure", "src/parts/cage-hand.js", "--no-verify"]);
  expect(out).toMatch(/\n {2}limbs:\n/);
  expect(out).toMatch(/\n {4}index {2}mcp \d+\.\d mm {2}\(hand: \d+\.\d × \d+\.\d\) {3}close \d+\.\d mm {2}\(hand: \d+\.\d × \d+\.\d\) {3}pip \d+\.\d mm/);
  expect(out).toMatch(/\n {4}thumb {2}abduct /);
  expect(run(["measure", "src/parts/demo.js"])).not.toMatch(/limbs:/);
});

test("--out writes the measure half even when a later verify throw crashes the run", () => {
  // unknown-metric-part.js's defect (a bad metric name in a *static* verify.expect)
  // is now caught statically by the `verify-unknown-metric` lint rule, before the
  // kernel even boots — so with lint on, `measure` never reaches the late-throw
  // path this test exists to cover. unknown-metric-in-case-part.js instead makes
  // `verify.expect` a function of (p, d) that only names the bad metric for a
  // non-default preset case; the lint gate only resolves `expect` once, against
  // the part's defaults (see resolveExpectOnce/lintContext), so it sees a clean
  // `{ holes: 1 }` and passes, while verify() itself still expands every case
  // (src/framework/oracle/cases.js) and re-resolves `expect` per case, hitting the bad
  // metric name — after measure() has already printed and `--out` has already
  // been written once. This keeps the test on a real lint-enabled production path
  // instead of requiring --no-lint.
  const err = runFail(["measure", "test/fixtures/unknown-metric-in-case-part.js", "--json", "--out", `${OUT}/um.json`]);
  // A throw after printMeasure appends the crash JSON after the human lines, so
  // stdout is not pure JSON — parse the trailing JSON object (pretty-printed).
  const payload = JSON.parse(`${err.stdout}`.match(/\{[\s\S]*\}\s*$/)[0]);
  expect(payload.ok).toBe(false);
  expect(payload.error.message).toMatch(/unknown subpart metric/);
  // The measure half landed on disk before the verify throw; no `verify` key.
  const report = JSON.parse(readFileSync(`${OUT}/um.json`, "utf8"));
  expect(report.subparts).toBeTruthy();
  expect(report.verify).toBeUndefined();
});

test("CLI measure --drag plays a handle drag without a kernel and prints the result", () => {
  const r = JSON.parse(run(["measure", "src/parts/gearbox.js", "--drag", "gear1", "--turn", "90", "--json"]));
  expect(r.handle).toBe("gear1");
  expect(r.drag).toBe("rotary");
  expect(r.values.driveAngle).toBeCloseTo(90, 0);
  expect(r.verify).toBeUndefined(); // no measure, no verify
  const human = run(["measure", "src/parts/gearbox.js", "--drag", "gear1", "--turn", "90"]);
  expect(human).toMatch(/driveAngle: 0 → 90/);
});

test("CLI measure --drag names its flags in a missing-target error", () => {
  const turn = runFail(["measure", "src/parts/gearbox.js", "--drag", "gear1", "--json"]);
  expect(JSON.parse(`${turn.stdout}`).error).toMatch(/--turn <deg>/);
  const to = runFail(["measure", "src/parts/robot-arm.js", "--drag", "tool"]);
  expect(`${to.stdout}`).toMatch(/--to x,y,z/);
  const both = runFail(["measure", "src/parts/robot-arm.js", "--drag", "tool", "--to", "0,0,0", "--turn", "9"]);
  expect(`${both.stdout}`).toMatch(/takes --to, not --turn/);
});

test("CLI measure --drag refuses the measure-only flags", () => {
  for (const extra of [["--process", "fdm-pla"], ["--no-verify"]]) {
    const err = runFail(["measure", "src/parts/gearbox.js", "--drag", "gear1", "--turn", "90", ...extra]);
    expect(`${err.stderr}`).toMatch(new RegExp(`${extra[0]}.*--drag`));
    expect(`${err.stderr}`).toMatch(/usage: partforge measure/);
  }
});

test("CLI measure --drag with no view names a view that shows the handle", () => {
  const err = runFail(["measure", "test/fixtures/drag-views-part.js", "--drag", "slide", "--to", "20,0,0"]);
  expect(`${err.stdout}`).toMatch(/view "print" does not show handle "slide"/);
  expect(`${err.stdout}`).toMatch(/assembly/);
  const ok = JSON.parse(run(["measure", "test/fixtures/drag-views-part.js", "assembly", "--drag", "slide", "--to", "20,0,0", "--json"]));
  expect(ok.values.x).toBeCloseTo(20, 1);
});

test("CLI measure --drag exits 1 with the error on a bad request", () => {
  const err = runFail(["measure", "src/parts/gearbox.js", "--drag", "nope", "--turn", "90", "--json"]);
  expect(JSON.parse(`${err.stdout}`).error).toMatch(/unknown handle/);
  expect(`${runFail(["measure", "src/parts/gearbox.js", "--turn", "90"]).stderr}`).toMatch(/require --drag/);
});

test("CLI measure --ranges lists the poses that do not build, with the faces named", () => {
  const r = JSON.parse(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--ends", "0", "--random", "4", "--json"]));
  expect(r.view).toBe("main");
  expect(r.poses).toBe(1 + 2 * 3 + 2 + 4);
  expect(r.failed.map((f) => f.name)).toEqual(expect.arrayContaining(["w=max", "h=max", "all max"]));
  for (const f of r.failed) expect(f.error).toMatch(/passes through itself/);
  const threw = r.failed.filter((f) => f.kind === "error"), warned = r.failed.filter((f) => f.kind === "warning");
  expect(threw.length + warned.length).toBe(r.failed.length);
  expect(r.failed.find((f) => f.name === "h=max").kind).toBe("warning");
  expect(r.failed.find((f) => f.name === "w=max").kind).toBe("error");
  expect(r.faces).toEqual(expect.arrayContaining([{ id: "top", count: threw.length }, { id: "lid.s0", count: warned.length }]));
  expect(r.verify).toBeUndefined(); // no measure, no verify
  const out = spawnSync("node", ["bin/cli.js", "measure", "test/fixtures/ranges-part.js", "--ranges", "--ends", "0", "--random", "4", "--out", `${OUT}/ranges.json`], { encoding: "utf8" });
  const human = out.stdout;
  expect(out.status).toBe(0);
  expect(out.stderr).not.toMatch(/passes through itself/); // reported, so not also printed
  expect(human).toMatch(/^w=max {2}w=50 {2}→ {2}error: subdiv: the body passes through itself/m);
  expect(human).toMatch(/^h=max {2}h=8 {2}→ {2}warning: subdiv: the body passes through itself: lid\.s0/m);
  expect(human).toMatch(new RegExp(`${r.failed.length} of 13 poses did not build cleanly \\(view main\\): ${threw.length} threw, ${warned.length} passed through themselves`));
  expect(human).toMatch(/faces {2}.*top ×\d+/);
  expect(JSON.parse(readFileSync(`${OUT}/ranges.json`, "utf8"))).toEqual(r);
});

test("CLI measure --ranges repeats with one seed and says so when every pose builds", () => {
  const a = run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--seed", "5", "--json"]);
  expect(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--seed", "5", "--json"])).toBe(a);
  const ok = run(["measure", "src/parts/demo.js", "--ranges", "--random", "2"]);
  expect(ok).toMatch(/0 of \d+ poses did not build cleanly \(view spacer\): 0 threw, 0 passed through themselves/);
  // Clean counts of one and two digits: they are right-aligned, so "of" is in one column.
  const rows = ok.split("\n").filter((l) => / at an end +\d+ of \d+|^random +\d+ of \d+/.test(l));
  expect(new Set(rows.map((l) => l.match(/\d+(?= of )/)[0].length))).toEqual(new Set([1, 2]));
  expect(new Set(rows.map((l) => l.indexOf(" of "))).size).toBe(1);
});

test("CLI measure --ranges adds poses with a few controls at an end, a table by kind and what a failing pose needs", () => {
  const r = JSON.parse(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--random", "0", "--json"]));
  expect(r.strata.map((s) => s.stratum)).toEqual(["defaults", "one", "two", "three", "all"]);
  expect(r.failed.some((f) => f.stratum === "two" && f.needs)).toBe(true);
  const human = run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--random", "0"]);
  expect(human).toMatch(/^one at an end +\d+ of 6 built cleanly$/m);
  expect(human).toMatch(/^two at an end +\d+ of \d+$/m);
  expect(human).toMatch(/^ {11}builds again if .+ goes back to its default$/m);
  expect(human).toMatch(/^ {11}no single control going back to its default fixes it$/m);
  // The clean counts are right-aligned, so "of" is in one column.
  const rows = human.split("\n").filter((l) => /^(one|two|three|all) at an end /.test(l));
  expect(rows).toHaveLength(4);
  expect(new Set(rows.map((l) => l.indexOf(" of "))).size).toBe(1);
  expect(human).toMatch(/poses did not build cleanly \(view main\): \d+ threw, \d+ passed through themselves/);
});

test("CLI measure --ranges gives the defaults a row when they do not build", () => {
  const human = run(["measure", "test/fixtures/ranges-broken-defaults-part.js", "--ranges", "--random", "0"]);
  expect(human).toMatch(/^defaults +0 of 1 built cleanly$/m);
  expect(human).toMatch(/^one at an end +1 of 2$/m);
});

test("CLI measure --ranges --ends 0 gives the list without them", () => {
  const r = JSON.parse(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--ends", "0", "--random", "4", "--json"]));
  expect(r.poses).toBe(1 + 2 * 3 + 2 + 4);
  expect(r.failed.some((f) => f.name.startsWith("ends"))).toBe(false);
  expect(`${runFail(["measure", "test/fixtures/ranges-part.js", "--ends", "3"]).stderr}`).toMatch(/require --ranges/);
});

// A trap leaves the kernel corrupt, so the poses after it would fail falsely.
test("CLI measure --ranges fails at a kernel trap instead of listing the pose", () => {
  const args = ["measure", "test/fixtures/ranges-trap-part.js", "--ranges", "--random", "0"];
  const err = runFail(args);
  expect(err.status).toBe(1);
  expect(`${err.stderr}`).toMatch(/^measure failed: memory access out of bounds$/m);
  expect(`${err.stdout}`).not.toMatch(/poses did not build cleanly/);
  const json = runFail([...args, "--json"]);
  expect(json.status).toBe(1);
  expect(JSON.parse(json.stdout)).toMatchObject({ ok: false, error: { message: "memory access out of bounds" } });
});

test("CLI measure --ranges refuses the flags that do not apply", () => {
  for (const extra of [["--process", "fdm-pla"], ["--no-verify"], ["--no-lint"], ["--drag", "x"]]) {
    const err = runFail(["measure", "test/fixtures/ranges-part.js", "--ranges", ...extra]);
    expect(`${err.stderr}`).toMatch(new RegExp(`${extra[0]}.*--ranges`));
    expect(`${err.stderr}`).toMatch(/usage: partforge measure/);
  }
  expect(`${runFail(["measure", "test/fixtures/ranges-part.js", "--random", "3"]).stderr}`).toMatch(/require --ranges/);
  expect(`${runFail(["measure", "test/fixtures/ranges-part.js", "--ranges", "--random", "x"]).stderr}`).toMatch(/--random takes/);
  const view = runFail(["measure", "test/fixtures/ranges-part.js", "nope", "--ranges"]);
  expect(view.status).toBe(1);
  expect(`${view.stderr}`).toMatch(/no view "nope"; the part's views are main/);
});
