import { formatLength } from "../units.js";

const finite = Number.isFinite;
const operations = {
  shape2d: "Builds a flat profile from contours.",
  outline: "Defines the boundary of a flat profile.",
  text2d: "Creates planar outlines from text.",
  vector2d: "Converts vector artwork into a flat profile.",
  union: "Combines the inputs into one result, merging overlapping regions.",
  intersect: "Keeps only the region shared by the inputs.",
  hull: "Wraps the inputs in their smallest convex envelope.",
  hullChain: "Joins successive inputs with convex hulls.",
  loft: "Connects a series of cross sections to form a solid.",
  loftSmooth: "Interpolates smoothly between cross sections.",
  sweep: "Carries a profile along a path.",
  screwSweep: "Sweeps a profile along a helix.",
  revolve: "Turns a profile around an axis to form a solid.",
  fillet: "Rounds the selected corners or edges.",
  chamfer: "Bevels the selected corners or edges.",
  mirror: "Reflects the input across the specified axis or plane.",
  offset: "Shifts the boundary of the input by a specified distance.",
  shell: "Hollows the input to form walls.",
  scale: "Resizes the input about a reference point.",
  import: "Loads external geometry for use in this part.",
  implicit: "Builds a surface from a field of distances.",
  subdiv: "Smooths a control cage by subdivision.",
  heightfield: "Creates relief from height values.",
  output: "This is the completed geometry of the selected sub-part.",
};

export function describe(node, byId, units) {
  const length = (v) => formatLength(v, units) + " " + units;
  const [a] = node.args;
  const diameter = (arg) => (finite(arg?.d) ? arg.d : finite(arg?.r) ? 2 * arg.r : null);
  switch (node.op) {
    case "screwHole":
      return (node.hole.through ? "Through" : "Blind") + " " + node.hole.type +
        " cutter, entering at the origin along −Z.";
    case "profile":
      return node.profile?.radial
        ? "Radial cross-section. Distance from the dashed Z axis sets the radius. Vertical position sets the height."
        : "A flat cross-section. The filled area defines the material carried into the next operation.";
    case "revolve":
      return "Rotates the cross-section " + (node.degrees ?? 360) + "° around the Z axis.";
    case "sphere":
    case "cylinder": {
      const d = diameter(a);
      const height = node.op === "cylinder" && finite(a?.h) ? " and " + length(a.h) + " high" : "";
      return "Creates a " + node.op + (d == null ? "" : " " + length(d) + " across") + height + ".";
    }
    case "box": {
      const dims =
        Array.isArray(a?.min) && Array.isArray(a.max) ? a.max.map((v, i) => v - a.min[i]) : a?.size;
      return Array.isArray(dims) && dims.length === 3 && dims.every(finite)
        ? "Creates a box measuring " + dims.map(length).join(" × ") + "."
        : "Creates a rectangular solid.";
    }
    case "extrude": {
      const h = a?.h ?? a;
      if (a?.plane || a?.offset != null) {
        const plane = a.plane ?? "XY";
        const direction = { XY: "+Z", XZ: "−Y", YZ: "+X" }[plane];
        return `Extends the ${plane} profile from ${direction[1]} = ${length(a.offset ?? 0)} by ${length(h)} along ${direction}.`;
      }
      return "Extends a flat profile" + (finite(h) ? " by " + length(h) : "") + " to make a solid.";
    }
    case "at":
    case "translate":
      return Array.isArray(a) && a.length <= 3 && a.every(finite)
        ? "Moves the input by " + a.map((v, i) => "XYZ"[i] + " " + length(v)).join(", ") + "."
        : "Moves the input to a new position.";
    case "rotate":
      return "Rotates the input" + (finite(a) ? " by " + a + "°" : "") + ".";
    case "cut":
    case "cutAll": {
      const body = node.inputs.find((i) => i.role === "body");
      const tools = node.inputs.filter((i) => i.role === "tool");
      let tool = tools.length === 1 && byId.get(tools[0].id);
      while (tool && ["translate", "rotate", "at", "mirror"].includes(tool.op)) {
        tool = byId.get(tool.inputs.find((i) => i.role === "body")?.id);
      }
      const d = tool?.op === "cylinder" && diameter(tool.args[0]);
      const what =
        node.op === "cutAll"
          ? "the cutting tools"
          : finite(d)
            ? "a cylindrical tool " + length(d) + " across"
            : "the cutting tool";
      return "Removes material where " + (body ? "body #" + body.id : "the body") + " overlaps " + what + ".";
    }
    default:
      return (
        operations[node.op] ??
        "Applies the " +
          node.op +
          " operation" +
          (node.inputs.length ? " to " + node.inputs.map((i) => "#" + i.id).join(", ") : "") +
          "."
      );
  }
}
