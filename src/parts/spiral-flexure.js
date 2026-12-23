// Reference part for stroked profiles (docs/AUTHORING-PARTS.md "A centreline with a
// width"): a flat spiral flexure — a square frame, a hub, and two interleaved spiral arms
// joining them. Each arm is a centreline drawn with pathProfile (a straight run out of
// the hub, spiralTo, then a straight run into the frame) and given its width with
// stroke(armW); the arms, hub and frame are unioned as Shape2Ds and the joins filleted
// with Shape2D.fillet.
//
// The probes show the 2-D checking loop: `armGap` measures the gap between the two arms
// with Shape2D.distanceTo and `verify.expect._probes` holds it to a printable minimum;
// `arms` returns the flat shapes themselves, which are drawn as a profile drawing.
import { pathProfile, circleProfile } from "partforge/geometry";

// One arm's centreline radii and the pitch that keeps the arms `gap` apart. The spiral
// starts `gap` clear of the hub: an arm that grew straight out of the hub's edge would
// leave it at the spiral's shallow lead angle, a sliver no fillet fits, so each arm
// leaves the hub square, along a radius, and turns onto the spiral there. Two arms
// interleave, so neighbouring turns are pitch/2 apart radially; across the turns (square
// to the arms) they are closer than that by cos α, where tan α = (pitch/2π)/r is the
// spiral's lead angle. α is largest at the innermost radius, so the pitch is widened
// until the square-on spacing there is armW + gap:
//   (P/2)·r/√(r² + (P/2π)²) = s   ⇒   P = 2·s·r / √(r² − (s/π)²),   s = armW + gap.
// The sweep is cut back, if needed, so the last turn clears the frame by `gap`.
export function flexureGeometry(p) {
  const h = p.size / 2 - p.wall;                 // half-width of the frame's opening
  const r0 = p.hubR + p.armW / 2 + p.gap;        // where the spiral starts
  const s = p.armW + p.gap;
  const pitch = (2 * s * r0) / Math.sqrt(r0 * r0 - (s / Math.PI) ** 2);
  const fitSweep = (360 * (h - p.armW / 2 - p.gap - r0)) / pitch;
  const sweep = Math.max(180, Math.min(p.sweep, fitSweep));
  const rEnd = r0 + (pitch * sweep) / 360;
  const filletR = Math.min(p.armW, p.wall) / 2;
  return { h, r0, pitch, sweep, rEnd, filletR };
}

// One arm at `phaseDeg`: a straight run out of the hub, a spiral out to rEnd, then a
// straight run into the middle of the frame's wall, stroked armW wide. A Shape2D.
const arm = (k, p, d, phaseDeg) => {
  const end = (d.sweep * Math.PI) / 180;
  const c = Math.cos(end), s = Math.sin(end);
  const reach = (d.h + p.wall / 2) / Math.max(Math.abs(c), Math.abs(s));   // to the wall's centreline
  const region = pathProfile([p.hubR / 2, 0])
    .lineTo([d.r0, 0])
    .spiralTo([0, 0], { sweep: d.sweep, pitch: d.pitch })
    .lineTo([reach * c, reach * s])
    .stroke(p.armW);
  return k.shape2d(region).rotate(phaseDeg);
};

const frameShape = (k, p, d) => {
  const o = p.size / 2, i = d.h;
  return k.shape2d({
    outer: [[-o, -o], [o, -o], [o, o], [-o, o]],
    holes: [[[-i, -i], [-i, i], [i, i], [i, -i]]],
  });
};

const hubShape = (k, p) => k.shape2d(circleProfile(p.hubR));

export default {
  meta: { title: "Spiral Flexure", units: "mm" },
  parameters: [
    {
      id: "flexure",
      title: "Spiral flexure",
      description: "A flat spring: a hub held in a square frame by two interleaved spiral arms. " +
        "Each arm is a `pathProfile` centreline (`spiralTo`, then a straight run into the frame) " +
        "given its width with `stroke`. The pitch is worked out so the arms stay **Gap** apart.",
      controls: [
        { key: "size", label: "Frame size", unit: "mm", min: 30, max: 80, step: 1,
          description: "Outside width of the square frame." },
        { key: "wall", label: "Frame wall", unit: "mm", min: 2, max: 6, step: 0.5,
          description: "Width of the frame's wall." },
        { key: "hubR", label: "Hub radius", unit: "mm", min: 3, max: 10, step: 0.5,
          description: "Radius of the central hub the arms start from." },
        { key: "armW", label: "Arm width", unit: "mm", min: 0.8, max: 3, step: 0.1,
          description: "Width of each spiral arm: the stroke width." },
        { key: "gap", label: "Gap", unit: "mm", min: 0.4, max: 2, step: 0.1,
          description: "Clearance between neighbouring arm turns, measured square to the arms. The pitch is derived from it." },
        { key: "sweep", label: "Sweep", unit: "°", min: 180, max: 1080, step: 30,
          description: "How far each arm turns around the hub. Cut back automatically when the last turn would not clear the frame by Gap. " +
            "At the smallest sweeps an arm can crowd the frame." },
        { key: "t", label: "Thickness", unit: "mm", min: 1, max: 6, step: 0.5,
          description: "Plate thickness (the extrusion height)." },
      ],
    },
  ],
  defaults: { size: 40, wall: 3, hubR: 5, armW: 1.6, gap: 0.6, sweep: 720, t: 3 },
  derive: (p) => flexureGeometry(p),
  parts: {
    flexure: {
      label: "Flexure",
      views: ["flexure"],
      export: { name: "spiral-flexure" },
      build: (k, p, d) => {
        const flat = frameShape(k, p, d)
          .union(hubShape(k, p))
          .union(arm(k, p, d, 0))
          .union(arm(k, p, d, 180));
        // Round the joins: every corner on the hub's edge and on the frame's opening, which
        // takes the opening's own four corners too. The inside of each arm's bends is left
        // sharp: a fillet there would have to fit inside the gap.
        const joins = flat.corners().filter(({ point: [x, y] }) =>
          Math.abs(Math.hypot(x, y) - p.hubR) < 1e-3 || Math.abs(Math.max(Math.abs(x), Math.abs(y)) - d.h) < 1e-3);
        return flat.fillet(d.filletR, { corners: { indices: joins.map((c) => c.position) } }).extrude({ h: p.t });
      },
    },
  },
  views: { flexure: { label: "Flexure" } },
  probes: {
    // The flat shapes, for a profile drawing.
    arms: (k, p, d) => ({ a: arm(k, p, d, 0), b: arm(k, p, d, 180), frame: frameShape(k, p, d) }),
    // The gap between the two arms, held to a printable minimum below.
    armGap: (k, p, d) => arm(k, p, d, 0).distanceTo(arm(k, p, d, 180)),
  },
  verify: {
    process: "fdm-pla",
    expect: {
      flexure: { watertight: true },
      _probes: { "armGap.distance": ">=0.3", "armGap.overlap": false },
    },
  },
};
