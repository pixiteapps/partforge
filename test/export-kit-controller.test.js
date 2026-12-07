// exportKit: one `export-kit` worker job per call, its `kit` reply handed to the host's
// onKit sink (deliverKit) once, and the job's id claimed like every other export's.
import { expect, test, vi } from "vitest";
import { createExportController } from "../src/framework/export-controller.js";

function setup(overrides = {}) {
  const sent = [];
  const ctl = createExportController({
    send: (msg, backend) => sent.push({ msg, backend }),
    currentView: () => "all",
    title: () => "My Part",
    defaultBackend: () => "manifold",
    currentParams: () => ({ t: 3 }),
    ...overrides,
  });
  return { ctl, sent };
}

const entries = [
  { path: "print/a.stl", kind: "model-stl", data: new Uint8Array([1]) },
  { path: "README.txt", kind: "text", data: new Uint8Array([2]) },
];

test("exportKit sends one export-kit message on the default backend", () => {
  const { ctl, sent } = setup();
  const sections = { "3d": { parts: ["a"], options: { format: "stl" } } };
  ctl.exportKit({ sections, sets: 2, onProgress: vi.fn() });
  expect(sent).toHaveLength(1);
  expect(sent[0].backend).toBe("manifold");
  expect(sent[0].msg).toEqual({ type: "export-kit", jobId: sent[0].msg.jobId, sections, sets: 2,
    view: "all", params: { t: 3 }, name: "My Part", quality: "print" });
  expect(sent[0].msg.jobId).toMatch(/^export-\d+-\d+$/);
});

test("a STEP 3D section routes the whole kit to occt", () => {
  const { ctl, sent } = setup();
  ctl.exportKit({ sections: { laser: { parts: ["p"] }, "3d": { parts: ["a"], options: { format: "step" } } } });
  expect(sent[0].backend).toBe("occt");
  ctl.exportKit({ sections: { laser: { parts: ["p"] } } });
  expect(sent[1].backend).toBe("manifold");
});

test("a kit reply calls the sink once and resolves; progress reaches onProgress", async () => {
  const { ctl, sent } = setup();
  const onProgress = vi.fn();
  const onKit = vi.fn();
  const onDownload = vi.fn();
  const done = ctl.exportKit({ sections: { "3d": { parts: ["a"] } }, onProgress });
  const { jobId } = sent[0].msg;
  expect(ctl.handleMessage({ type: "progress", phase: "building A", jobId }, onDownload, onKit)).toBe(true);
  expect(onProgress).toHaveBeenCalledWith("building A");
  expect(ctl.handleMessage({ type: "kit", jobId, name: "my-part", entries }, onDownload, onKit)).toBe(true);
  await expect(done).resolves.toEqual({ notes: [] });
  expect(onKit).toHaveBeenCalledTimes(1);
  expect(onKit).toHaveBeenCalledWith({ entries, name: "my-part" });
  expect(onDownload).not.toHaveBeenCalled();
});

test("an error reply rejects the kit", async () => {
  const { ctl, sent } = setup();
  const done = ctl.exportKit({ sections: { "3d": { parts: ["a"] } } });
  ctl.handleMessage({ type: "error", jobId: sent[0].msg.jobId, message: "cut kit options: no" }, vi.fn(), vi.fn());
  await expect(done).rejects.toThrow("cut kit options: no");
});

test("a kit reply for a controller job id nobody is waiting on is claimed and dropped", () => {
  const { ctl } = setup();
  const onKit = vi.fn();
  expect(ctl.handleMessage({ type: "kit", jobId: "export-999-1", name: "x", entries }, vi.fn(), onKit)).toBe(true);
  expect(onKit).not.toHaveBeenCalled();
});

test("dispose rejects a pending kit", async () => {
  const { ctl } = setup();
  const done = ctl.exportKit({ sections: { "3d": { parts: ["a"] } } });
  ctl.dispose("viewer disposed");
  await expect(done).rejects.toThrow("viewer disposed");
});

test("a kit that cannot be delivered rejects the export instead of hanging", async () => {
  const { ctl, sent } = setup();
  const done = ctl.exportKit({ sections: { "3d": { parts: ["a"] } } });
  const onKit = vi.fn(() => { throw new Error("sink failed"); });
  expect(ctl.handleMessage({ type: "kit", jobId: sent[0].msg.jobId, name: "x", entries }, vi.fn(), onKit)).toBe(true);
  await expect(done).rejects.toThrow("sink failed");
});

// A STEP 3D section with exact sub-parts: the kit message carries `exact` beside `meshes`,
// and the kit reply's notes resolve the export.
const MESH = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2) };
const NOTE = { part: "whale", kind: "tolerance", message: "Whale is within 0.05 mm of the preview" };
const flush = () => new Promise((r) => setTimeout(r, 0));
const STEP_SECTIONS = { "3d": { parts: ["whale"], options: { format: "step" } } };

async function stepKit(overrides) {
  const { ctl, sent } = setup({ organicFor: () => ["whale"], ...overrides });
  const done = ctl.exportKit({ sections: STEP_SECTIONS });
  ctl.handleMessage({ type: "subpart-meshes", jobId: sent[0].msg.jobId, meshes: { whale: MESH } }, vi.fn(), vi.fn());
  await flush();
  return { ctl, sent, done };
}

test("a STEP kit carries exactFor's names as exact; the default carries no exact key", async () => {
  const exactFor = vi.fn(() => ["whale"]);
  const { sent } = await stepKit({ exactFor });
  expect(sent[1].msg).toMatchObject({ type: "export-kit", meshes: { whale: MESH }, exact: ["whale"] });
  expect(exactFor).toHaveBeenCalledWith({ view: "all", params: { t: 3 }, parts: ["whale"] });
  const { sent: plain } = await stepKit({});
  expect(plain[1].msg.type).toBe("export-kit");
  expect("exact" in plain[1].msg).toBe(false);
});

test("a kit reply's notes resolve the kit; without notes it resolves { notes: [] }", async () => {
  const { ctl, sent, done } = await stepKit({ exactFor: () => ["whale"] });
  ctl.handleMessage({ type: "kit", jobId: sent[1].msg.jobId, name: "x", entries, notes: [NOTE] }, vi.fn(), vi.fn());
  await expect(done).resolves.toEqual({ notes: [NOTE] });
  const second = await stepKit({ exactFor: () => ["whale"] });
  second.ctl.handleMessage({ type: "kit", jobId: second.sent[1].msg.jobId, name: "x", entries }, vi.fn(), vi.fn());
  await expect(second.done).resolves.toEqual({ notes: [] });
});

test("a non-STEP kit never asks exactFor and never carries exact", () => {
  const exactFor = vi.fn(() => ["whale"]);
  const { ctl, sent } = setup({ organicFor: () => ["whale"], exactFor });
  ctl.exportKit({ sections: { "3d": { parts: ["whale"], options: { format: "stl" } } } });
  expect(exactFor).not.toHaveBeenCalled();
  expect("exact" in sent[0].msg).toBe(false);
});
