// The pose ladder and a build that reads the part's data (src/framework/probe-data.js): with
// no data the probe is refused and every change rebuilds; once the data is here, a change
// that only moves the finished body is a matrix, for a mesh delivered before it as well.
import { expect, test, vi } from "vitest";
import { createPoseFastPath } from "../src/framework/pose-fast-path.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { resolveData } from "../src/framework/data.js";
import { composePose } from "../src/framework/geometry/pose.js";
import { twoCageBytes, twoCageData } from "./fixtures/two-cage-data.js";

const part = {
  meta: { title: "Data" },
  defaults: { x: 0, size: 1 },
  data: { cages: twoCageBytes() },
  parameters: [],
  views: { v: { label: "V" } },
  parts: { body: { views: ["v"], build: (k, p) => {
    const { bigPoints } = k.data("cages");
    bigPoints.data[0] *= p.size;   // its own copy
    return k.box([p.size, 1, Math.abs(bigPoints.data[0])]).translate([p.x, 0, 0]);
  } } },
};

test("a mesh delivered before the data is re-posed once it arrives, from the params it was built at", async () => {
  const data = await resolveData(part.data);
  const params = { ...part.defaults };
  let version = 0, given, current = true;
  const viewer = { hasSubMesh: () => true, setSubPose: vi.fn() };
  const cache = { isCurrent: () => current, frameOf: () => "canonical", readsOf: () => [], record: vi.fn(() => { current = true; }), forget: () => {} };
  const fast = createPoseFastPath(part, viewer, cache, {
    params, getView: () => "v", getParamsVersion: () => version,
    probe: (p, view, q, opts) => probePoses(p, view, q, given ? { ...opts, data: given } : opts),
  });
  const edit = (patch) => { Object.assign(params, patch); version++; current = false; };
  fast.recordDelivered("body");
  edit({ x: 3 });
  expect(fast.repair()).toEqual([]);
  given = data;
  fast.dataArrived();
  edit({ x: 5 });
  expect(fast.repair()).toEqual(["body"]);
  expect(viewer.setSubPose).toHaveBeenLastCalledWith("body", composePose([{ t: "translate", v: [5, 0, 0] }]));
  edit({ size: 2 });
  expect(fast.repair()).toEqual([]);
});

test("each probe reads its own copy: a build that writes into the arrays gives one hash every time", async () => {
  const forge = twoCageData();
  const data = await resolveData(forge.data);
  const at = () => probePoses(forge, "v", { tall: 1.2, out: 3 }, { scope: "build", data }).get("body");
  const first = at();
  expect(first).toMatchObject({ trusted: true, cagePosable: true });
  expect(at().baseHash).toBe(first.baseHash);
  expect(at().cages).toEqual(first.cages);
});
