// The worker's `fit` job: partforge/oracle's fitPhotos, answered as one `fit-report` message.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { FIT_BUDGET_MAX_MS, handle } from "../src/framework/jobs.js";
import { FIT_BUDGET_MS, FIT_MAX_PHOTOS, fitPhotos } from "../src/framework/oracle/fit.js";
import part, { table } from "./fixtures/fit-part.js";
import { fitPhoto } from "./helpers/fit-photo.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });
afterEach(() => vi.restoreAllMocks());

const data = () => table;
const photos = [
  fitPhoto(part, { a: 1.2, b: -0.8, c: 0.4 }, data, { id: "front" }),
  fitPhoto(part, { a: 1.2, b: -0.8, c: 0.8 }, data, { id: "side", turn: -30 }),
];
const runJobFor = async (msg, p = part) => {
  const posts = [];
  await handle(kernel, p, { type: "fit", ...msg }, (m) => posts.push(m));
  return posts;
};
const answerOf = (posts) => posts.filter((m) => m.type !== "progress");

describe("fit job", () => {
  it("answers one fit-report with what fitPhotos finds, reading the part's data file", async () => {
    const direct = fitPhotos(part, { photos, data });
    expect(direct.values.a).toBeCloseTo(1.2, 0);
    expect(answerOf(await runJobFor({ jobId: 7, photos }))).toEqual([{ type: "fit-report", jobId: 7, ...direct }]);
  });

  it("builds nothing", async () => {
    const build = vi.fn();
    const watched = { ...part, parts: { block: { ...part.parts.block, build } } };
    expect(answerOf(await runJobFor({ photos }, watched))[0].photos).toHaveLength(2);
    expect(build).not.toHaveBeenCalled();
  });

  it("takes values for the parameters the fit does not solve", async () => {
    const seen = new Set();
    const watched = { ...part, defaults: { ...part.defaults, other: 1 },
      fit: { ...part.fit, points: (p, d) => { seen.add(p.other); return part.fit.points(p, d); } } };
    await runJobFor({ photos, params: { other: 5 } }, watched);
    expect([...seen]).toEqual([5]);
  });

  it("answers a part with no fit with an error report, not an error", async () => {
    const plain = { ...part, fit: undefined };
    expect(answerOf(await runJobFor({ jobId: 8, photos }, plain)))
      .toEqual([{ type: "fit-report", jobId: 8, error: "the part declares no fit" }]);
  });

  it.each([["none", undefined], ["null", null], ["one photo, not a list", photos[0]]])(
    "answers a message whose photos are %s with an error report", async (_, given) => {
      expect(answerOf(await runJobFor({ jobId: 9, photos: given })))
        .toEqual([{ type: "fit-report", jobId: 9, error: "the message holds no `photos` list" }]);
    });

  it("answers more photos than a fit takes with an error report", async () => {
    const many = (n) => Array.from({ length: n }, () => photos[0]);
    expect(answerOf(await runJobFor({ jobId: 11, photos: many(FIT_MAX_PHOTOS + 1) })))
      .toEqual([{ type: "fit-report", jobId: 11, error: "17 photos were given; a fit takes at most 16" }]);
    const [report] = answerOf(await runJobFor({ jobId: 12, photos: many(FIT_MAX_PHOTOS), budgetMs: 0 }));
    expect(report.error).toBeUndefined();
    expect(report.photos).toHaveLength(FIT_MAX_PHOTOS);
  });

  it("names the data file the part does not declare", async () => {
    const [report] = answerOf(await runJobFor({ jobId: 10, photos }, { ...part, data: undefined }));
    expect(report).toMatchObject({ type: "fit-report", jobId: 10 });
    expect(report.error).toMatch(/fit\.points threw: data: unknown data "table" — declare it in the part's `data` field/);
  });

  it("stops at once on a budget of 0, with the start values", async () => {
    const [report] = answerOf(await runJobFor({ photos, budgetMs: 0 }));
    expect(report).toMatchObject({ stopped: "timeout", iterations: 0, values: { a: 0.5, b: 0.5 } });
  });

  // The clock moves once, by a known time, in the first call of `points`: before the solver
  // first reads it. So a fit is cut exactly when that time reaches its budget.
  it.each([
    ["no budget", undefined, FIT_BUDGET_MS],
    ["a budget that is not a number", "5000", FIT_BUDGET_MS],
    ["an infinite budget", Infinity, FIT_BUDGET_MS],
    ["a budget past the most allowed", 1e9, 60000],
    ["a budget in range", 5000, 5000],
    ["a budget below 0", -5, 0],
  ])("%s gives the fit the right deadline", async (_, budgetMs, expected) => {
    expect(FIT_BUDGET_MAX_MS).toBe(60000);
    const stoppedWhen = async (spent) => {
      let t = 1_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => t);
      let first = true;
      const slow = { ...part, fit: { ...part.fit, points: (p, d) => {
        if (first) { first = false; t += spent; }
        return part.fit.points(p, d);
      } } };
      return answerOf(await runJobFor({ photos, budgetMs }, slow))[0].stopped;
    };
    expect(await stoppedWhen(expected)).toBe("timeout");
    if (expected > 0) expect(await stoppedWhen(expected - 1)).toBeUndefined();
  });

  it("counts the budget from the job's start, the loading of its files included", async () => {
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const bytes = part.data.table();
    const slowFile = { ...part, data: { table: () => { t += 3000; return bytes; } } };
    expect(answerOf(await runJobFor({ photos, budgetMs: 3000 }, slowFile))[0].stopped).toBe("timeout");
  });
});
