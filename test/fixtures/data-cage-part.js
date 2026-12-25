// A part that declares numeric data and builds from it: a cube cage whose corners move out
// along stored offsets. The regression rig for registering `data` before a build, in the
// job loop, the Node boots and the CLI.
//
// data-cage.safetensors was written by these lines, run from the repo root with
// `node --input-type=module`:
//
//   import { writeFileSync } from "node:fs";
//   import { writeSafetensors } from "./test/helpers/safetensors.js";
//   const signs = [-1,-1,-1, 1,-1,-1, 1,1,-1, -1,1,-1, -1,-1,1, 1,-1,1, 1,1,1, -1,1,1];
//   const faces = [0,3,2,1, 4,5,6,7, 0,1,5,4, 1,2,6,5, 2,3,7,6, 3,0,4,7];
//   writeFileSync("test/fixtures/data-cage.safetensors", Buffer.from(writeSafetensors({
//     points: { dtype: "F32", shape: [8, 3], data: signs.map((s) => 10 * s) },
//     faces: { dtype: "U16", shape: [6, 4], data: faces },
//     bulge: { dtype: "I16", shape: [8, 3], data: signs },
//   })));

/** A two-dimensional array as a list of plain rows, the form k.cage takes. */
const rows = ({ data, shape: [count, width] }) =>
  Array.from({ length: count }, (_, i) => Array.from(data.subarray(i * width, (i + 1) * width)));

export default {
  meta: { title: "Data cage", units: "mm" },
  data: { cage: new URL("./data-cage.safetensors", import.meta.url) },
  parameters: [
    { id: "shape", title: "Shape", controls: [
      { key: "bulge", type: "slider", label: "Bulge", min: 0, max: 5, step: 0.5, unit: "mm" },
    ] },
  ],
  defaults: { bulge: 0 },
  parts: {
    body: {
      views: ["v"],
      build(k, p) {
        const { points, faces, bulge } = k.data("cage");
        const offsets = rows(bulge);
        const moved = rows(points).map((point, i) => point.map((v, axis) => v + p.bulge * offsets[i][axis]));
        return k.subdiv(k.cage({ mesh: { points: moved, faces: rows(faces) } }));
      },
    },
  },
  views: { v: { label: "V" } },
  probes: { firstX: (k) => k.data("cage").points.data[0] },
};
