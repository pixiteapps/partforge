import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { pathProfile, circleProfile } from "partforge/geometry";
import { recordConstruction } from "../src/framework/construction/record.js";
import { graphSignature, previewBuffers } from "../src/framework/construction/signature.js";
import { handle } from "../src/framework/jobs.js";
import vase from "../src/parts/faceted-vase.js";
import bottle from "../src/parts/lofted-bottle.js";
import propeller from "../src/parts/propeller.js";
import gasket from "../src/parts/gasket.js";
import screw from "../src/parts/screw.js";

let k;
beforeAll(async () => {
  k = await bootManifoldKernel();
});
function trace(build, p = {}) {
  const { graph, solid } = recordConstruction(k, build, p);
  const preview = (id = graph.output) =>
    recordConstruction(k, build, p, {}, { id, signature: graphSignature(graph) }).preview;
  return { nodes: graph.nodes, preview, solid };
}

test("inline radial paths preserve the kernel result and draw the selected section", () => {
  const build = (k, p) =>
    k.revolve({
      profile: pathProfile([0, 0])
        .lineTo([p.radius - 1, 0])
        .arcTo([p.radius, 1], [p.radius - 0.293, 0.293])
        .lineTo([p.radius, 36])
        .lineTo([52.5, 36])
        .lineTo([52.5, 40])
        .lineTo([0, 40])
        .close(),
      degrees: 135,
    });
  const p = { radius: 60 };
  const { nodes, preview, solid } = trace(build, p);
  expect(nodes.map((n) => n.op)).toEqual(["profile", "revolve"]);
  expect(nodes[0].profile.radial).toBe(true);
  expect(nodes[0].profile.max[0]).toBeCloseTo(60);
  expect(nodes[0].profile.max[1]).toBe(40);
  expect(nodes[1].inputs).toEqual([{ id: 1, role: "profile" }]);
  expect(nodes[0].parameterKeys).toEqual(["radius"]);
  expect(nodes[1].parameterKeys).toEqual(["radius"]);
  expect(nodes[1].degrees).toBe(135);
  expect(trace(build, { radius: 65 }).nodes[0].profile.max[0]).toBeCloseTo(65);
  expect(solid.toMesh().positions).toEqual(build(k, p).toMesh().positions);
  const data = preview(),
    section = data.overlays[0];
  expect(section.y).toEqual([0, 0, 1]);
  expect(section.regions).toEqual(preview(1).regions);
  expect(previewBuffers(data)).toContain(section.regions[0][0].buffer);
});

test("shared profiles, holes, Shape2D receivers and changed points", () => {
  const { nodes, preview } = trace((k) => {
    const a = { outer: circleProfile(5), holes: [circleProfile(2)] };
    const b = k.extrude({ profile: a, h: 3 });
    return b.union(k.extrude({ profile: a, h: 4 }));
  });
  expect(nodes.filter((n) => n.op === "profile")).toHaveLength(1);
  expect(preview(1).regions[0]).toHaveLength(2);
  expect(preview(2).overlays[0].regions[0]).toHaveLength(2);
  const shape = trace((k) =>
    k
      .shape2d([
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ])
      .revolve(),
  );
  expect(shape.nodes.map((n) => n.op)).toEqual(["shape2d", "revolve"]);
  expect(shape.nodes[0].profile.radial).toBe(true);
  expect(shape.preview().overlays[0].degrees).toBe(360);
  const edited = trace((k) => {
    const points = [
      [0, 0],
      [3, 0],
      [3, 2],
    ];
    const a = k.extrude({ profile: points, h: 2 });
    points[2][1] = 4;
    return a.union(k.extrude({ profile: points, h: 1 }));
  });
  expect(edited.nodes[0].profile.rings[0][2][1]).toBe(2);
  expect(edited.nodes.filter((n) => n.op === "profile").map((n) => n.profile.max[1])).toEqual([2, 4]);
});

test("sweep planes and transformed loft stations retain author coordinates", () => {
  const triangle = [
    [0, 0],
    [1, 0],
    [1, 1],
  ];
  const swept = trace((k) =>
    k.sweep({
      profile: triangle,
      path: [
        [1, 2, 3],
        [9, 2, 3],
      ],
    }),
  );
  const [plane] = swept.preview().overlays;
  expect(plane.origin).toEqual([1, 2, 3]);
  expect(plane.x[2]).toBeCloseTo(1);
  expect(plane.y[1]).toBeCloseTo(-1);
  const loft = trace((k) =>
    k.loft({
      rings: [
        { polygon: triangle, z: 0 },
        { polygon: triangle, z: 7, scale: 2, rotate: 30 },
      ],
    }),
  );
  expect(loft.nodes.map((n) => n.op)).toEqual(["profile", "loft"]);
  expect(loft.nodes[1].inputs.map((i) => i.id)).toEqual([1, 1]);
  const second = loft.preview().overlays[1];
  expect(second.origin).toEqual([0, 0, 7]);
  expect(second.x[1]).toBeCloseTo(1);
});

for (const [part, op] of [
  [vase, "loft"],
  [bottle, "loft"],
  [propeller, "loftSmooth"],
  [gasket, "extrude"],
  [screw, "screwSweep"],
]) {
  test(part.meta.title + " exposes " + op + " inputs and transfers its preview", async () => {
    const msg = { name: Object.keys(part.parts)[0], params: part.defaults, view: Object.keys(part.views)[0] };
    const run = async (type, target) => {
      let reply;
      await handle(k, part, { ...msg, type, target }, (m, transfer) => {
        reply = structuredClone(m, { transfer });
      });
      expect(reply.type, reply.message).toBe(type);
      return reply;
    };
    const { graph } = await run("construction-graph");
    const consumer = graph.nodes.find((n) => n.op === op);
    expect(consumer, graph.nodes.map((n) => n.op).join(",")).toBeTruthy();
    expect(consumer.note).toBeUndefined();
    for (const input of consumer.inputs)
      expect(graph.nodes.find((n) => n.id === input.id).profile).toBeTruthy();
    const { preview } = await run("construction-preview", {
      id: consumer.id,
      signature: graphSignature(graph),
    });
    expect(preview.overlays).toHaveLength(consumer.sectionCount ?? 1);
    expect(preview.overlays[0].regions[0][0].length).toBeGreaterThan(4);
  });
}

test("the clipped cavity and blank are separate, named radial inputs", () => {
  const { nodes, preview } = trace((k) => {
    const outer = k.revolve({
      profile: [
        [0, 0],
        [60, 0],
        [60, 36],
        [52.5, 36],
        [52.5, 40],
        [0, 40],
      ],
    });
    const tool = k.revolve({
      profile: [
        [0, 2.4],
        [57.6, 2.4],
        [57.6, 24.8],
        [48, 34.4],
        [50.5, 34.4],
        [50.5, 41],
        [0, 41],
      ],
    });
    return outer.cut(tool.intersect(k.box({ min: [-61, -56.6, 0], max: [61, 56.6, 42] })));
  });
  const profiles = nodes.filter((n) => n.op === "profile");
  expect(profiles.map((n) => n.label)).toEqual(["Outer profile", "Cavity profile"]);
  expect(profiles[1].profile.min).toEqual([0, 2.4]);
  expect(preview(profiles[1].id).regions[0][0][1]).toBe(2.4);
  expect(preview().ghosts).toHaveLength(1);
});

test("bounded summaries never truncate detailed inspection", () => {
  const ring = Array.from({ length: 500 }, (_, i) => [
    Math.cos((i * Math.PI) / 250),
    Math.sin((i * Math.PI) / 250),
  ]);
  const { nodes, preview } = trace((k) => k.extrude({ profile: ring, h: 3 }));
  expect(nodes[0].profile.rings[0].length).toBeLessThanOrEqual(256);
  expect(preview(1).regions[0][0]).toHaveLength(1000);
});

test("a legacy revolve and its source site keep the same meaning", async () => {
  const { sourceLinks, sourceIndex } = await import("../src/framework/construction/source-map.js");
  const source = "export default {parts:{a:{build:k=>k.revolve([[0,0],[4,0],[4,3]],{degrees:90})}}}";
  const { nodes } = trace((k) =>
    k.revolve(
      [
        [0, 0],
        [4, 0],
        [4, 3],
      ],
      { degrees: 90 },
    ),
  );
  expect(nodes[1].degrees).toBe(90);
  const links = sourceLinks(sourceIndex(source)("a"), nodes);
  expect(links.get(nodes[1].id)).toBe(source.indexOf("revolve"));
  expect(links.has(nodes[0].id)).toBe(false);
});

test("precomputed shell controls survive a derived spread without claiming every derived read", () => {
  const build = (k, p, d) => {
    const { r, h, floor } = { ...d, h: p.h, floor: p.floor };
    const a = k.revolve({ profile: [[0, 0], [r, 0], [r, h], [0, h]] });
    return a.cut(k.revolve({ profile: [[0, floor], [r-1, floor], [r-1, h+1], [0, h+1]] }));
  };
  const { graph } = recordConstruction(k, build, {h: 12, floor: 2}, {r: 20, other: 123});
  for (const n of graph.nodes.filter(n => n.op === "profile")) {
    expect(n.sharedShell).toBe(true);
    expect(n.parameterKeys).toEqual(["h","floor"]);
  }
});

test.each([
  ["XY", [0, 0, -5], [1, 0, 0], [0, 1, 0], [1, 2, -5], [4, 6, 2]],
  ["XZ", [0, -5, 0], [1, 0, 0], [0, 0, 1], [1, -12, 2], [4, -5, 6]],
  ["YZ", [-5, 0, 0], [0, 1, 0], [0, 0, 1], [-5, 1, 2], [2, 4, 6]],
])("%s extrusion places the profile overlay and solid in one step", (plane, origin, x, y, min, max) => {
  const profile = [[1, 2], [4, 2], [1, 6]];
  const { nodes, solid, preview } = trace(
    (k, p) => k.extrude({ profile, h: 7, plane, offset: p.start }), { start: -5 },
  );
  expect(nodes.map(n => n.op)).toEqual(["profile", "extrude"]);
  expect(nodes[1].parameterKeys).toContain("start");
  expect(solid.boundingBox()).toMatchObject({ min, max });
  expect(preview().overlays[0]).toMatchObject({ origin, x, y });
});

test("Shape2D places a beveled extrusion after machining its local rims", () => {
  const profile = [[0, 0], [8, 0], [8, 6], [0, 6]];
  const opts = { h: 3, bevel: { top: 1 } };
  const placed = k.shape2d(profile).extrude({ ...opts, plane: "XZ", offset: 5 });
  const manual = k.shape2d(profile).extrude(opts).rotateX(90).at([0, 5, 0]);
  expect(placed.toMesh().positions).toEqual(manual.toMesh().positions);
  for (const bad of [{ plane: "ZX" }, { offset: NaN }, { offset: "2", bevel: 1 }])
    expect(() => k.extrude({ profile, h: 3, ...bad })).toThrow(/extrude: (plane|offset)/);
});
