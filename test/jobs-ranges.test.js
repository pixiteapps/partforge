// The worker's `ranges` job: the sweep `partforge measure --ranges` runs, answered as one
// `ranges-report` message.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { handle, RANGES_BUDGET_MAX_MS, RANGES_BUDGET_MS, RANGES_COUNT_MAX } from "../src/framework/jobs.js";
import { fullCoreLoaded, setFullCoreForTesting } from "../src/framework/core/core.js";
import { KernelCapabilityError } from "../src/framework/geometry/errors.js";
import { sweepRanges } from "../src/framework/oracle/ranges.js";
import part from "./fixtures/ranges-part.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });
afterEach(() => vi.restoreAllMocks());
afterAll(() => setFullCoreForTesting(true));

const runJobFor = async (msg, p = part) => {
  const posts = [];
  await handle(kernel, p, msg, (m) => posts.push(m));
  return posts;
};
const reportOf = (posts) => posts.find((m) => m.type === "ranges-report");

// A clock that moves `step` ms each time it is read, so a budget runs out after a known
// number of builds however fast the machine is.
const tickingClock = (step) => {
  let t = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => (t += step));
};

describe("ranges job", () => {
  it("answers a ranges job with the sweep's report", async () => {
    const posts = await runJobFor({ type: "ranges", jobId: 7, random: 2 });
    const r = reportOf(posts);
    expect(r.jobId).toBe(7);
    expect(r.view).toBe("main");
    expect(r.strata.some((s) => s.stratum === "two")).toBe(true);   // ends on by default
    expect(r.failed.some((f) => f.needs)).toBe(true);               // reduction on by default
    expect(r).not.toHaveProperty("stopped");
    expect(posts.some((m) => m.type === "error")).toBe(false);
  });

  it("reports what the CLI's sweep reports, on the CLI's defaults", async () => {
    const { type, jobId, ...r } = reportOf(await runJobFor({ type: "ranges", jobId: 1 }));
    expect([type, jobId]).toEqual(["ranges-report", 1]);
    expect(r).toEqual(sweepRanges(kernel, part, "main", { random: 24, seed: 1, ends: 12, reduce: 3 }));
  });

  it("takes the message's counts, and the defaults for ones that are not whole numbers of 0 or more", async () => {
    const poses = async (msg) => reportOf(await runJobFor({ type: "ranges", ...msg })).poses;
    const none = await poses({ random: 0, ends: 0 });
    expect(none).toBe(9); // the defaults, three controls at each end, all min, all max
    const all = await poses({});
    for (const bad of [-1, 1.5, "3", null, NaN, Infinity]) {
      expect(await poses({ random: bad, ends: bad, seed: bad })).toBe(all);
    }
    const failed = async (seed) => reportOf(await runJobFor({ type: "ranges", ends: 0, seed })).failed;
    expect(await failed(2)).not.toEqual(await failed(1));

    // Past the cap, a count takes the cap. Ten controls give 3360 choices of four at an end,
    // so `ends` would show there without it. The clock stops the sweep before it builds.
    const wide = { ...part, defaults: {}, parameters: [{ id: "s", title: "Size", controls:
      Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, label: `C${i}`, min: 0, max: 1 })) }] };
    tickingClock(RANGES_BUDGET_MAX_MS);
    const listed = async (msg) => reportOf(await runJobFor({ type: "ranges", ...msg }, wide)).poses;
    expect(RANGES_COUNT_MAX).toBe(1000);
    expect(await listed({ ends: 0, random: 1001 })).toBe(23 + 1000);
    expect(await listed({ ends: 5000, random: 0 })).toBe(23 + 180 + 960 + 1000);
  });

  it("stops inside its budget and says so", async () => {
    tickingClock(100);
    const posts = await runJobFor({ type: "ranges", jobId: 8, random: 500, budgetMs: 1 });
    const r = reportOf(posts);
    expect(r.stopped).toBe("timeout");
    expect(r.built).toBeLessThan(r.poses);
    expect(r.built).toBe(9); // the 1000 ms floor, one clock read before each build
  });

  it.each([
    ["no budget", undefined, 45000],
    ["a budget that is not a number", "5000", RANGES_BUDGET_MS],
    ["an infinite budget", Infinity, RANGES_BUDGET_MS],
    ["a budget past the most allowed", 1e9, RANGES_BUDGET_MAX_MS],
    ["a budget in range", 5000, 5000],
  ])("%s gives the sweep the right time", async (_, budgetMs, expected) => {
    tickingClock(1000);
    const r = reportOf(await runJobFor({ type: "ranges", random: 500, budgetMs }));
    expect(r.stopped).toBe("timeout");
    expect(r.built).toBe(expected / 1000 - 1);
  });

  it("posts an error for a view the part does not have", async () => {
    const posts = await runJobFor({ type: "ranges", jobId: 9, view: "nope" });
    const error = posts.find((m) => m.type === "error");
    expect(error.message).toMatch(/no view "nope"; the part's views are main/);
    expect(error.jobId).toBe(9);
    expect(reportOf(posts)).toBeUndefined();
  });

  // Routing signals, as for `inspect`: the host answers them, so they are not a fact about
  // the values. Only the w = max poses throw, after others have built.
  it.each([
    ["needs-occt", () => new KernelCapabilityError("fillet")],
    ["needs-import-mesh", () => Object.assign(new Error("no mesh yet"), { code: "NEEDS_IMPORT_MESH" })],
  ])("posts %s, as inspect does, when a pose needs it", async (type, error) => {
    const needy = {
      ...part,
      parts: { body: { views: { main: true }, build: (k, p) => {
        if (p.w === 50) throw error();
        return k.box({ size: [p.w, 5, 5] });
      } } },
    };
    const posts = await runJobFor({ type: "ranges", jobId: 11, random: 0, ends: 0 }, needy);
    const inspected = await runJobFor({ type: "inspect", jobId: 11, params: { w: 50 } }, needy);
    expect(posts).toEqual([{ type, jobId: 11, subparts: undefined }]);
    expect(posts).toEqual(inspected);
  });

  // The sweep starts from the defaults, so its assets are the defaults' whatever the host's
  // params say.
  it("declares its assets from the defaults, never from the message's params", async () => {
    const seen = [];
    const fonted = { ...part, fonts: (p) => { seen.push(p.w); return {}; } };
    await runJobFor({ type: "ranges", random: 0, ends: 0, params: { w: 44 } }, fonted);
    expect(seen).toEqual([part.defaults.w]);
  });

  it("lists the defaults as a failed pose when derive throws there, as the sweep does", async () => {
    const shy = { ...part, derive: (p) => { if (p.w === part.defaults.w) throw new Error("default derive fails"); return {}; } };
    const posts = await runJobFor({ type: "ranges", jobId: 13, random: 0, ends: 0 }, shy);
    const { type, jobId, ...r } = reportOf(posts);
    expect(posts.filter((m) => m.type === "error")).toEqual([]);
    expect(r).toEqual(sweepRanges(kernel, shy, "main", { random: 0, ends: 0, reduce: 3 }));
    expect(r.failed.map((f) => f.name)).toContain("defaults");
    expect(r.built).toBe(r.poses);
  });

  // The loader ran and the build still asks: that is the job's error, not a fact about the pose.
  it("posts an error when a pose asks for the mesh field builder again after it loaded", async () => {
    const asking = {
      ...part,
      parts: { body: { views: { main: true }, build: () => { throw Object.assign(new Error("still needs field"), { code: "NEEDS_MESH_FIELD" }); } } },
    };
    const posts = await runJobFor({ type: "ranges", jobId: 14, random: 0, ends: 0 }, asking);
    expect(posts).toEqual([{ type: "error", jobId: 14, message: "still needs field" }]);
  });

  // The rerun after a load keeps the first run's deadline.
  it("keeps one budget across a rerun", async () => {
    await setFullCoreForTesting(false);
    tickingClock(100);
    let asked = false;
    const late = {
      ...part,
      parts: { body: { views: { main: true }, build: (k, p) => {
        if (p.w === 50 && !asked) { asked = true; throw Object.assign(new Error("needs core"), { code: "NEEDS_FULL_CORE" }); }
        return k.box({ size: [p.w, 5, 5] });
      } } },
    };
    const r = reportOf(await runJobFor({ type: "ranges", random: 500, ends: 0, budgetMs: 1000 }, late));
    expect(r.stopped).toBe("timeout");
    // Ten reads of the clock fit in the budget, and the first run spent some of them.
    expect(r.built).toBeLessThan(9);
  });

  // A trap leaves the kernel corrupt, so the poses after it would fail falsely.
  it("posts an error, as inspect does, when a pose traps the kernel", async () => {
    const trapping = {
      ...part,
      parts: { body: { views: { main: true }, build: (k, p) => {
        if (p.w === 50) throw new WebAssembly.RuntimeError("memory access out of bounds");
        return k.box({ size: [p.w, 5, 5] });
      } } },
    };
    const posts = await runJobFor({ type: "ranges", jobId: 12, random: 0, ends: 0 }, trapping);
    const inspected = await runJobFor({ type: "inspect", jobId: 12, params: { w: 50 } }, trapping);
    expect(posts).toEqual([{ type: "error", jobId: 12, message: "memory access out of bounds" }]);
    expect(posts).toEqual(inspected);
  });

  // Only the r = max pose calls k.implicit, so the error comes from inside the sweep.
  it("loads the full core for a pose that needs it and runs the job again", async () => {
    await setFullCoreForTesting(false);
    const organicPastSix = {
      parameters: [{ id: "s", title: "Size", controls: [{ key: "r", label: "Radius", min: 4, max: 7.125, step: 0.125 }] }],
      defaults: { r: 5 },
      views: { v: { label: "V" } },
      parts: { grip: { views: ["v"], build: (k, p) => (p.r > 6
        ? k.implicit({ root: { kind: "sphere", r: p.r }, preview: 1 })
        : k.box({ size: [p.r, p.r, p.r] })) } },
    };
    const posts = await runJobFor({ type: "ranges", jobId: 10, random: 0, ends: 0 }, organicPastSix);
    expect(posts.filter((m) => m.type === "error")).toEqual([]);
    expect(posts.filter((m) => m.type === "ranges-report")).toHaveLength(1);
    expect(reportOf(posts).failed).toEqual([]);
    expect(reportOf(posts).built).toBe(5);
    expect(fullCoreLoaded()).toBe(true);
  });
});
