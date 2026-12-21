// A rope drive with a post by its free span, for the line-clearance tests (oracle, verify,
// lint). A drum and a pulley placed by one `capstan`; the rope declared as a line on it; a
// third piece, `post` (a 4 mm cylinder standing along Z), on the rope's first free span at
// motorAngle 0 when `postIn` is 1, and POST_AWAY_MM off it (away from the other span) when 0.
// The wheels are cylinders a little wider than the rope's groove radius, so the rope's tube
// cuts into them: left out of `allow`, each reads as a contact.
import { capstan } from "../../src/framework/domains/mechanisms/index.js";

export const ROPE_D = 1.2;
export const POST_R = 2;
export const POST_AWAY_MM = 20;

export const makeDrive = (angle) => capstan({
  rope: { d: ROPE_D },
  input: { name: "drum", radius: 6, center: [0, 0, 0], turns: 3 },
  output: { name: "pulley", radius: 30, center: [120, 0, 0] },
  drive: { member: "drum", angle },
});

// The rope's two free spans at motorAngle 0 are its two longest segments; the post stands on
// the first one's midpoint, and steps off along its horizontal normal away from the second.
function postSpot() {
  const pts = makeDrive(0).lineInfo().lines.rope.points;
  const segs = [];
  for (let i = 1; i < pts.length; i++) segs.push({ i, len: Math.hypot(...[0, 1, 2].map((j) => pts[i][j] - pts[i - 1][j])) });
  const [s1, s2] = [...segs].sort((a, b) => b.len - a.len || a.i - b.i).slice(0, 2).sort((a, b) => a.i - b.i);
  const mid = (s) => [0, 1].map((j) => (pts[s.i][j] + pts[s.i - 1][j]) / 2);
  const m1 = mid(s1), m2 = mid(s2);
  const dx = pts[s1.i][0] - pts[s1.i - 1][0], dy = pts[s1.i][1] - pts[s1.i - 1][1];
  const l = Math.hypot(dx, dy);
  let n = [-dy / l, dx / l];
  if (n[0] * (m2[0] - m1[0]) + n[1] * (m2[1] - m1[1]) > 0) n = [-n[0], -n[1]];
  return { at: m1, away: n };
}
export const POST_SPOT = postSpot();

/** The fixture part. `postIn` (1 or 0) is the default; `allow` the rope's; `verify` merged in. */
export function lineContactsPart({ postIn = 1, allow = ["drum", "pulley"], clearance, verify = {} } = {}) {
  const { at, away } = POST_SPOT;
  return {
    meta: { title: "Line contacts", units: "mm" },
    parameters: [{ id: "m", title: "Motor", description: "The drive.", controls: [
      { key: "motorAngle", label: "Motor", unit: "°", min: -200, max: 200, step: 1, description: "Drum angle." },
      { key: "postIn", label: "Post in", min: 0, max: 1, step: 1, description: "Whether the post stands on the rope." },
    ] }],
    defaults: { motorAngle: 0, postIn },
    derive: (p) => ({ drive: makeDrive(p.motorAngle) }),
    parts: {
      drum: { label: "Drum", build: (k) => k.cylinder({ r: 6.5, h: 12, center: true }),
        views: { assembly: (s, p, d) => d.drive.place("drum", s) } },
      pulley: { label: "Pulley", build: (k) => k.cylinder({ r: 30.5, h: 12, center: true }),
        views: { assembly: (s, p, d) => d.drive.place("pulley", s) } },
      post: { label: "Post", build: (k) => k.cylinder({ r: POST_R, h: 20, center: true }),
        views: { assembly: (s, p) => {
          const off = p.postIn ? 0 : POST_AWAY_MM;
          return s.translate([at[0] + away[0] * off, at[1] + away[1] * off, 0]);
        } } },
    },
    views: { assembly: { label: "Assembly" } },
    lines: { rope: { on: "drive", allow, ...(clearance != null ? { clearance } : {}) } },
    verify: { sweeps: { drive: { param: "motorAngle" } }, ...verify },
  };
}
export default lineContactsPart();
