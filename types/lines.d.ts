// partforge/lines — a flexible line (rope, cord, belt) laid taut over anchors and drums, as a
// line source a part's `lines` block reads. Worker-safe: plain maths, no geometry built.

import type { Point3 } from "./geometry.js";
import type { MechanismLines, MechanismPoints } from "./mechanisms.js";

/** The rope's numbers; explicit `mu`, `EA` and `minBendRatio` win over the preset's. */
export interface LineRope {
  /** The rope's diameter, mm. */
  d: number;
  /** A preset name (see `LINE_ROPE_MATERIALS`). */
  material?: string;
  /** Friction coefficient. */
  mu?: number;
  /** Axial stiffness, N. */
  EA?: number;
  /** The least drum-diameter over rope-diameter the rope allows. */
  minBendRatio?: number;
}

/** A fixed point the line passes through. */
export interface LineAnchor {
  kind: "anchor";
  at: Point3;
  /** Keys the handle point `<name>`: no ".", and used by one element of `through` only. */
  name?: string;
}

/** A cylinder the line wraps. Radii are the groove radii the rope sits on. */
export interface LineDrum {
  kind: "drum";
  /** Keys the handle point `<name>.center` and the axis `<name>`: no ".", and used by one element of `through` only. */
  name?: string;
  center: Point3;
  /** Default [0, 0, 1]. Drums may sit on different axes. */
  axis?: Point3;
  radius: number;
  /** The way the rope goes round, seen from the tip of the axis. */
  side: "ccw" | "cw";
  /** Whole extra turns of rope on a drum in the middle of the line, 0 or more (default 0). */
  turns?: number;
  /** The helix's axial advance per turn, signed along the axis in the direction of travel (default 0). */
  lead?: number;
  /** The axial position where the rope first meets the drum (a terminated drum: where its termination sits); default the centre's. */
  w?: number;
  /** A drum at either end of an open line holds the rope's termination: the degrees of rope on it at this pose. */
  fixed?: { wrap: number };
}

export type LineElement = LineAnchor | LineDrum;

export interface LineSpan {
  /** The element's name, or null for an unnamed one. */
  from: string | null;
  to: string | null;
  length: number;
  /** The larger of the two end angles off the plane across each drum's axis, degrees. */
  fleet: number;
  fleetFrom: number;
  fleetTo: number;
}

export interface LineWrap {
  on: string | null;
  /** Degrees of rope on the drum. */
  angle: number;
  turns: number;
  /** Drum diameter over rope diameter. */
  bendRatio: number;
  runOff: boolean;
}

export interface LineReport {
  length: number;
  spans: LineSpan[];
  wraps: LineWrap[];
  bend: { min: number | null; required?: number; ok?: boolean };
}

export interface Line {
  /** The centreline, under the line's name. */
  lineInfo(): MechanismLines;
  /** What the line is doing; a probe can return it unchanged. */
  report(): LineReport;
  /** `<drum>.center` and `<anchor>` for the named elements, an axis per named drum. */
  handleInfo(): MechanismPoints;
}

/**
 * Lays a taut line over `through`. Throws a SpecError starting `line:` on a bad declaration,
 * among them an element name holding "." or naming two elements (field `through[i].name`).
 */
export function line(def: {
  rope: LineRope;
  through: LineElement[];
  closed?: boolean;
  /** The line's key in `lineInfo()`, default "line". */
  name?: string;
}): Line;

/** The rope presets `rope.material` names. */
export const LINE_ROPE_MATERIALS: readonly string[];
