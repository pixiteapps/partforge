// src/framework/probe-data.js's memo of the live build probe, shared by the pose fast path and
// the skin: one dry run per change, and never an answer from another moment. What it does with
// a part's data is in test/mount-cage-drag.test.js.
import { expect, test, vi } from "vitest";
import { createProbeData } from "../src/framework/probe-data.js";
import { twoCageBytes } from "./fixtures/two-cage-data.js";

function setup({ data } = {}) {
  const build = vi.fn((k, p) => k.box([p.size, 1, data ? k.data("cages").bigPoints.data.length : 1]));
  const part = {
    meta: { title: "P" }, defaults: { size: 1 }, parameters: [], ...(data ? { data: { cages: data } } : {}),
    views: { v: { label: "V" }, w: { label: "W" } }, parts: { body: { views: ["v", "w"], build } },
  };
  const params = { ...part.defaults };
  let version = 0, ready;
  const arrived = new Promise((done) => { ready = done; });
  const pd = createProbeData(part, { params, getParamsVersion: () => version, onReady: ready });
  const runs = (f) => { build.mockClear(); f(); return build.mock.calls.length; };
  const live = (view = "v") => pd.probe(part, view, params, { scope: "build" });
  return { part, params, pd, runs, live, arrived, bump: () => { version++; } };
}
const hash = (map) => map.get("body").baseHash;

test("the live build is probed once per params version and view", () => {
  const { params, runs, live, bump } = setup();
  let first;
  expect(runs(() => { first = live(); })).toBe(1);
  expect(runs(() => expect(live()).toBe(first))).toBe(0);
  params.size = 2; bump();
  expect(runs(() => expect(hash(live())).not.toBe(hash(first)))).toBe(1);
  expect(runs(() => live("w"))).toBe(1);
});

test("a write the version has not caught up with is seen", () => {
  const { params, runs, live } = setup();
  const first = live();
  params.size = 2;
  expect(runs(() => expect(hash(live())).not.toBe(hash(first)))).toBe(1);
  params.extra = 1;
  expect(runs(live)).toBe(1);
  delete params.extra;
  expect(runs(live)).toBe(1);
});

test("a probe of other params, another scope or another purpose neither reads nor replaces it", () => {
  const { part, params, pd, runs, live } = setup();
  const first = live();
  for (const [at, opts] of [
    [{ ...params }, { scope: "build" }], [{ size: 5 }, { scope: "build" }],
    [params, { scope: "full" }], [params, {}], [params, { scope: "build", purpose: "export" }],
  ]) expect(runs(() => expect(pd.probe(part, "v", at, opts)).not.toBe(first))).toBe(1);
  expect(runs(() => pd.probe(part, "v", params, { scope: "place" }))).toBe(0);
  expect(runs(() => expect(live()).toBe(first))).toBe(0);
});

test("it is dropped when the data is taken up, and on dispose", async () => {
  const { pd, runs, live, arrived } = setup({ data: twoCageBytes() });
  expect(live().get("body")).toMatchObject({ trusted: false, dataRefused: true });
  await arrived;
  expect(runs(live)).toBe(0);
  expect(pd.take()).toBe(true);
  expect(runs(() => expect(live().get("body").trusted).toBe(true))).toBe(1);
  pd.dispose();
  expect(runs(live)).toBe(1);
  expect(runs(live)).toBe(1);   // nothing is kept after it
});
