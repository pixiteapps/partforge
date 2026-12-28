// two-cage.js as a forge that reads its cages from a data file writes it: the points and
// faces come from k.data, the build changes the arrays it was handed in place (each read is
// its own copy), and the body ends in a label. `twoCageData(source)` declares the file as
// `source`, so a test decides when, and whether, it arrives.
import { quadSphere } from "../helpers/quad-sphere.js";
import { writeSafetensors } from "../helpers/safetensors.js";
import twoCage from "./two-cage.js";

const array = (dtype, list) => ({ dtype, shape: [list.length, list[0].length], data: list.flat() });
const big = quadSphere(6, 30), small = quadSphere(4, 10);

/** The data file: both cages' points (the small one's at x = 28) and faces. */
export const twoCageBytes = () => writeSafetensors({
  bigPoints: array("F32", big.points), bigFaces: array("U16", big.faces),
  smallPoints: array("F32", small.points.map(([x, y, z]) => [x + 28, y, z])), smallFaces: array("U16", small.faces),
});

const rows = ({ data, shape: [count, width] }) =>
  Array.from({ length: count }, (_, i) => Array.from(data.subarray(i * width, (i + 1) * width)));

export const twoCageData = (source = twoCageBytes()) => ({
  ...twoCage,
  data: { cages: source },
  defaults: { tall: 1, out: 0 },
  parameters: [{ ...twoCage.parameters[0], controls: twoCage.parameters[0].controls.slice(0, 2) }],
  parts: { body: { ...twoCage.parts.body, build: (k, p) => {
    const { bigPoints, bigFaces, smallPoints, smallFaces } = k.data("cages");
    for (let i = 0; i < bigPoints.data.length; i += 3) bigPoints.data[i + 2] *= p.tall;
    for (let i = 0; i < smallPoints.data.length; i += 3) smallPoints.data[i] += p.out;
    const smooth = (points, faces) => k.subdiv(k.cage({ mesh: { points: rows(points), faces: rows(faces) } }));
    return k.union([smooth(bigPoints, bigFaces), smooth(smallPoints, smallFaces)])
      .cut(k.box({ min: [-200, -200, -200], max: [200, 200, -20] })).label("Head");
  } } },
});
