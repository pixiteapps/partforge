// src/framework/probe-data.js's memo of the live build probe, shared by the pose fast path and
// the skin: one dry run per change, and never an answer from another moment. What it does with
// a part's data is in test/mount-cage-drag.test.js.
import { expect, test, vi } from "vitest";
import { createProbeData, GIVE_UP_MS, SLOW_MS } from "../src/framework/probe-data.js";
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

// Two sub-parts, each reading its own param; `cost(name)` is what its dry run takes on the clock.
function pair(cost = () => 0) {
  let clock = 0, version = 0;
  const ran = [], params = { a: 1, b: 1, list: null };
  const make = (key) => ({ views: ["v"], build(k, p) { ran.push(key); clock += cost(key); return k.box([p[key], 1, p.list ? p.list[0] : 1]); } });
  const part = { meta: { title: "P" }, defaults: { ...params }, parameters: [], views: { v: { label: "V" } }, parts: { a: make("a"), b: make("b") } };
  const pd = createProbeData(part, { params, getParamsVersion: () => version, onReady() {}, now: () => clock });
  const live = (change = {}) => {
    Object.assign(params, change); version++; ran.length = 0;
    const entries = pd.probe(part, "v", params, { scope: "build" });
    return { ran: ran.join(""), entries, fresh: () => createProbeData(part, { params: null, onReady() {} }).probe(part, "v", params, { scope: "build" }) };
  };
  return { part, params, pd, live, ran };
}

test("a change re-runs only the sub-parts that read it, and every answer is a fresh probe's", () => {
  const { live } = pair();
  for (const [change, expected] of [[{}, "ab"], [{ a: 2 }, "a"], [{ b: 3 }, "b"], [{ a: 4, b: 4 }, "ab"], [{ other: 1 }, "ab"], [{ list: [2] }, "ab"]]) {
    const { ran, entries, fresh } = live(change);
    expect(ran).toBe(expected);
    for (const [name, e] of fresh()) expect(entries.get(name).baseHash).toBe(e.baseHash);
  }
});

test("an object param written in place is seen", () => {
  const { params, live } = pair();
  const before = live({ list: [2] }).entries.get("a").baseHash;
  params.list[0] = 5;
  expect(live().entries.get("a").baseHash).not.toBe(before);
});

test("a build too slow for the page is run there once, and its neighbour stays live", () => {
  const { part, pd, live, ran } = pair((name) => (name === "b" ? GIVE_UP_MS : 1));
  expect(live().entries.get("b").trusted).toBe(true);
  const { ran: again, entries } = live({ a: 2, b: 2 });
  expect(again).toBe("a");
  expect(entries.get("a").trusted).toBe(true);
  expect(entries.get("b")).toMatchObject({ trusted: false });
  ran.length = 0;
  pd.probe(part, "v", { a: 9, b: 9 }, { scope: "build" });   // a delivery's own probe
  expect(ran.join("")).toBe("a");
});

test("one slow run is forgiven, two in a row are not", () => {
  const times = [SLOW_MS, 1, SLOW_MS, SLOW_MS], { live } = pair((name) => (name === "b" ? times.shift() ?? 0 : 0));
  for (const b of [1, 2, 3, 4]) expect(live({ b }).ran).toContain("b");
  expect(live({ b: 5 }).ran).toBe("");
});
