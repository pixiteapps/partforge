// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { attachPreview } from "../src/framework/construction/preview.js";

function fixture() {
  const stage = document.createElement("div");
  const panel = document.createElement("section");
  const scene = { show: vi.fn(() => true), clear: vi.fn(), dispose: vi.fn() };
  const requests = [];
  const preview = attachPreview(stage, panel, {
    beginInspection: () => scene, onLayout() {}, onExit() {},
    send(jobId, name, at, target) { requests.push({jobId, name, target}); },
  });
  const current = { name: "plate", delivery: { at: {}, frame: "canonical" } };
  const choose = id => preview.choose(current, {id,op:"box"}, "signature");
  const reply = (i, msg) => preview.receive({jobId:requests[i].jobId, ...msg});
  return { stage, panel, preview, scene, requests, choose, reply };
}

test("rapid changes drop stale geometry and queue only the latest node", () => {
  const { preview, requests, choose, reply, scene } = fixture();
  choose(1); choose(2); choose(3);
  expect(requests).toHaveLength(1);
  reply(0, {type:"progress"});
  expect(requests).toHaveLength(1);
  reply(0, {preview:{positions:new Float32Array(3)}});
  expect(scene.show).not.toHaveBeenCalled();
  expect(requests[1].target.id).toBe(3);
  reply(1, {preview:{positions:new Float32Array(9)}});
  expect(scene.show).toHaveBeenCalledTimes(1);
  choose(0);
  expect(scene.dispose).toHaveBeenCalledTimes(1);
  expect(preview.active()).toBe(false);
});

test("late errors stay private, current errors restore the assembly, disposal frees the overlay", () => {
  const { panel, stage, preview, choose, reply, scene } = fixture();
  choose(1);
  preview.invalidate(true);
  choose(1);
  reply(0, {type:"error",message:"stale"});
  expect(panel.textContent).toBe("");
  reply(1, {type:"error",message:"failed"});
  expect(panel.textContent).toBe("failed");
  expect(preview.active()).toBe(false);
  choose(2);
  preview.dispose();
  reply(2, {preview:{positions:new Float32Array(9)}});
  expect(stage.childElementCount).toBe(0);
  expect(scene.show).not.toHaveBeenCalled();
});

test("editing retains the last scene while invalidating the cached mesh", () => {
  const { preview, requests, stage, choose, reply, scene } = fixture();
  choose(1);
  reply(0,{preview:{positions:new Float32Array(3)}});
  scene.clear.mockClear();
  preview.invalidate(true);
  expect(stage.textContent).toContain("Updating");
  choose(1);
  expect(requests).toHaveLength(2);
  expect(scene.clear).not.toHaveBeenCalled();
  reply(1,{preview:{positions:new Float32Array(6)}});
  expect(scene.show).toHaveBeenCalledTimes(2);
  preview.dispose();
});
