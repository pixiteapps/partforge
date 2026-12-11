import { describe, it, expect, vi } from "vitest";

// mount() needs a DOM + workers; assert the handle SHAPE by checking the exported
// factory wires captureViews to viewer.captureCanonicalViews. We test the small
// delegation via a helper export to avoid booting WASM here.
import { makeHandle } from "../src/framework/mount.js";

describe("mount handle captureViews", () => {
  it("delegates to viewer.captureCanonicalViews", () => {
    const viewer = { captureCanonicalViews: vi.fn(() => [{ view: "iso", dataUrl: "d" }]) };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer });
    const out = handle.captureViews(["iso"]);
    expect(viewer.captureCanonicalViews).toHaveBeenCalledWith(["iso"], undefined);
    expect(out).toEqual([{ view: "iso", dataUrl: "d" }]);
  });

  it("passes the per-capture cutaway choice through, from captureViews and renderViews", async () => {
    const viewer = { captureCanonicalViews: vi.fn(() => []) };
    const renderViews = vi.fn(async () => []);
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer, renderViews });
    handle.captureViews(["iso"], { cutaway: true });
    expect(viewer.captureCanonicalViews).toHaveBeenCalledWith(["iso"], { cutaway: true });
    await handle.renderViews(["iso"], { renderMode: "realistic", cutaway: true });
    expect(renderViews).toHaveBeenCalledWith(["iso"], { renderMode: "realistic", cutaway: true });
    // A handle with no renderViews of its own (a preview) falls back to the CAD capture.
    await makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer }).renderViews(["top"], { cutaway: true });
    expect(viewer.captureCanonicalViews).toHaveBeenLastCalledWith(["top"], { cutaway: true });
  });

  it("delegates captureCurrent to viewer.captureCurrent", () => {
    const viewer = {
      captureCanonicalViews: vi.fn(),
      captureCurrent: vi.fn(() => "data:image/jpeg;base64,AAAA"),
    };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer });
    const out = handle.captureCurrent({ size: 2048 });
    expect(viewer.captureCurrent).toHaveBeenCalledWith({ size: 2048 });
    expect(out).toBe("data:image/jpeg;base64,AAAA");
  });

  it("passes recenter through to viewer.captureCurrent when no dimensions are pinned", () => {
    const viewer = { captureCanonicalViews: vi.fn(), captureCurrent: vi.fn(() => "d") };
    const measure = { isEnabled: () => true, setEnabled: () => {}, clearPins: () => {}, pinCount: () => 0 };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer, measure });
    handle.captureCurrent({ size: 2048, recenter: true });
    expect(viewer.captureCurrent).toHaveBeenCalledWith({ size: 2048, recenter: true });
    // No measure wired at all: same pass-through.
    makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer }).captureCurrent({ recenter: true });
    expect(viewer.captureCurrent).toHaveBeenLastCalledWith({ recenter: true });
  });

  it("withholds recenter while measurement dimensions are on screen", () => {
    const viewer = { captureCanonicalViews: vi.fn(), captureCurrent: vi.fn(() => "d") };
    const measure = { isEnabled: () => true, setEnabled: () => {}, clearPins: () => {}, pinCount: () => 2 };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer, measure });
    handle.captureCurrent({ size: 2048, recenter: true });
    expect(viewer.captureCurrent).toHaveBeenCalledWith({ size: 2048, recenter: false });
  });

  it("delegates setActive to viewer.setActive", () => {
    const viewer = { captureCanonicalViews: vi.fn(), setActive: vi.fn() };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer });
    handle.setActive(false);
    expect(viewer.setActive).toHaveBeenCalledWith(false);
  });

  it("delegates onContextLost and hands back the viewer's unsubscribe", () => {
    const off = vi.fn();
    const viewer = { captureCanonicalViews: vi.fn(), onContextLost: vi.fn(() => off) };
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer });
    const listener = vi.fn();
    expect(handle.onContextLost(listener)).toBe(off);
    expect(viewer.onContextLost).toHaveBeenCalledWith(listener);
  });

  it("exposes setParams straight through to the caller", () => {
    const viewer = { captureCanonicalViews: vi.fn() };
    const setParams = vi.fn();
    const handle = makeHandle({ ready: Promise.resolve(), dispose: () => {}, viewer, setParams });
    handle.setParams({ openAngle: 45 });
    expect(setParams).toHaveBeenCalledWith({ openAngle: 45 });
  });
});
