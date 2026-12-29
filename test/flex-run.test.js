// Which way a flexing member runs (oracle/flex-root.js "THE RUN"): `tilt` and `length`
// follow it from the member's root, not along its longest dimension. Agent-filed
// feedback #319: a C-shaped cable clip that bends within every layer read 90° "standing"
// once it was extruded taller than it is across.
import { beforeAll, describe, expect, it, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { verify } from "../src/framework/oracle/verify.js";
import { buildView } from "../src/framework/oracle/build.js";
import { flexRoot } from "../src/framework/oracle/flex-root.js";
import { FLEX_SHAPES, clip } from "./fixtures/flex-shapes.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

const forge = (build, verifyBlock) => ({
  meta: { title: "Clip", units: "mm" }, defaults: {}, views: { v: { label: "V" } },
  parts: { clip: { views: ["v"], build } }, ...(verifyBlock ? { verify: verifyBlock } : {}),
});
const read = (build, opts) => flexRoot(buildView(kernel, forge(build), "v")[0].mesh, ["Arm"], opts);
const rows = (v, metric) => v.cases.flatMap((c) => c.checks).filter((c) => c.metric === metric);

describe("flexRoot follows the member from its root", () => {
  it.each(FLEX_SHAPES)("%s", (_name, build, tilt, length) => {
    const r = read(build);
    expect(r.attached).toBe(true);
    expect(Math.abs(r.tilt - tilt)).toBeLessThan(3);
    expect(Math.abs(r.length - length)).toBeLessThan(0.1);
  });

  it("reads the same whatever way the part is modelled, given its print pose", () => {
    // Rx(40) then Rz(25) in the display pose; the print matrix is its inverse.
    const [a, b] = [40, 25].map((d) => (d * Math.PI) / 180);
    const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
    const back = [cb, -sb * ca, sb * sa, 0, sb, cb * ca, -cb * sa, 0, 0, sa, ca, 0, 0, 0, 0, 1];
    for (const [name, build, tilt] of FLEX_SHAPES) {
      const r = read((k) => build(k).rotateX(40).rotateZ(25), { printMatrix: back });
      expect(Math.abs(r.tilt - tilt), name).toBeLessThan(3);
    }
  });

  it("a member bending round in a leaning plane reads the plane's lean", () => {
    expect(read((k) => clip(k, 12).rotateX(30)).tilt).toBeCloseTo(30, 0);
  });

  it("known limit: a body under half the member's width leaves it its longest axis", () => {
    expect(read((k) => clip(k, 12, { baseH: 4 })).tilt).toBeGreaterThan(45);
  });
});

describe("through verify", () => {
  test("the tall clip is no standing cost, and the same clip on edge still is", () => {
    const block = { process: "fdm-pla", flex: ["Arm"] };
    const flat = verify(kernel, forge((k) => clip(k, 12), block));
    expect(rows(flat, "flexTilt")).toEqual([expect.objectContaining({ status: "pass", actual: 0 })]);
    const edge = verify(kernel, forge((k) => clip(k, 12).rotate(90, [0, 0, 0], [1, 0, 0]), block));
    expect(rows(edge, "flexTilt")).toEqual([expect.objectContaining({ status: "cost", actual: 90 })]);
  });

  test("a wide tab's strain is read over its reach, not its width", () => {
    // 4 mm of reach, 2 thick, flexed 0.1: 1.5 · 2 · 0.1 / 4² = 1.875%. Over its 20 mm
    // width that read 0.075%, a pass at 25 times less than the strain it sees.
    const tab = FLEX_SHAPES.find(([name]) => name === "a wide tab lying flat")[1];
    const v = verify(kernel, forge(tab, { process: "fdm-pla", flex: [{ feature: "Arm", deflection: 0.1 }] }));
    const [c] = rows(v, "flexStrain");
    expect(c.status).toBe("warn");
    expect(c.actual).toBeCloseTo(1.88, 1);
  });
});
