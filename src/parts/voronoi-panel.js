// Reference part for flat patterns (docs/AUTHORING-PARTS.md "Flat patterns: Voronoi and
// honeycomb"): a screw-down vent panel whose web is a seeded Voronoi pattern. The holes are
// ordinary contours in the extrude's region, so the panel is one extrusion with no booleans,
// and `voronoiHoles` keeps `rib` mm between them and `rim` mm around every edge, the screw
// holes included. Randomness 0 turns the same part into a honeycomb.
import { circleProfile, profileArea, roundedRectProfile, voronoiHoles } from "partforge/geometry";

// The blank: a rounded plate with a screw hole in each corner, set in by `inset`.
const blank = (p) => {
  const x = p.width / 2 - p.inset, y = p.height / 2 - p.inset;
  return {
    outer: roundedRectProfile(p.width, p.height, p.corner),
    holes: [[-x, -y], [x, -y], [x, y], [-x, y]].map((c) => circleProfile(p.screwD / 2, c)),
  };
};

const web = (p) => voronoiHoles(blank(p), {
  spacing: p.spacing, randomness: p.randomness / 100, seed: p.seed,
  rib: p.rib, rim: p.rim, round: p.round,
});

export default {
  meta: { title: "Voronoi Panel", units: "mm" },
  parameters: [
    {
      id: "pattern",
      title: "Pattern",
      description: "The web of ribs. Its holes come from `voronoiHoles`, one for each seeded point.",
      controls: [
        { key: "spacing", label: "Cell size", unit: "mm", min: 8, max: 25, step: 0.5,
          description: "Average distance between neighbouring cells. Smaller cells build more slowly." },
        { key: "rib", label: "Rib width", unit: "mm", min: 0.8, max: 4, step: 0.1,
          description: "Material between neighbouring holes." },
        { key: "rim", label: "Rim width", unit: "mm", min: 1, max: 8, step: 0.5,
          description: "Material around the panel's edge and around each screw hole." },
        { key: "round", label: "Corner rounding", unit: "mm", min: 0, max: 4, step: 0.1,
          description: "Radius of every hole's corners. 0 leaves them sharp." },
        { key: "randomness", label: "Randomness", unit: "%", min: 0, max: 100, step: 5,
          description: "0 is a regular honeycomb; 100 is the most irregular." },
        { key: "seed", label: "Pattern number", min: 1, max: 100, step: 1,
          description: "Each number gives a different pattern. The same number always gives the same one." },
      ],
    },
    {
      id: "panel",
      title: "Panel",
      controls: [
        { key: "width", label: "Width", unit: "mm", min: 50, max: 160, step: 1, description: "Outside width." },
        { key: "height", label: "Height", unit: "mm", min: 40, max: 120, step: 1, description: "Outside height." },
        { key: "t", label: "Thickness", unit: "mm", min: 1.2, max: 6, step: 0.2, description: "Panel thickness." },
        { key: "corner", label: "Corner radius", unit: "mm", min: 0, max: 15, step: 0.5, description: "Radius of the panel's corners." },
        { key: "screwD", label: "Screw hole", unit: "mm", min: 2, max: 6, step: 0.1, description: "Diameter of the four screw holes." },
        { key: "inset", label: "Screw inset", unit: "mm", min: 5, max: 15, step: 0.5, description: "Distance from the panel's edges to each screw hole's centre." },
      ],
    },
  ],
  defaults: { spacing: 12, rib: 1.8, rim: 3, round: 1.5, randomness: 80, seed: 1, width: 100, height: 70, t: 3, corner: 6, screwD: 3.4, inset: 6 },
  parts: {
    panel: {
      label: "Panel",
      views: ["panel"],
      export: { name: "voronoi-panel" },
      build: (k, p) => {
        const plate = blank(p);
        return k.extrude({ profile: { outer: plate.outer, holes: [...plate.holes, ...web(p)] }, h: p.t });
      },
    },
  },
  views: { panel: { label: "Panel" } },
  probes: {
    // How many holes the pattern has, and how much of the panel is open.
    pattern: (k, p) => {
      const holes = web(p), open = holes.reduce((sum, h) => sum + profileArea(h), 0);
      return { holes: holes.length, openPct: Math.round((1000 * open) / (p.width * p.height)) / 10 };
    },
  },
  verify: {
    process: "fdm-pla",
    expect: { panel: { watertight: true }, _probes: { "pattern.holes": ">=1" } },
  },
};
