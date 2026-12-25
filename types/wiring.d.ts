// partforge/wiring — electrical cables routed through a part: clips, connectors and the runs
// between them, computed in derive. A harness is a line source for a part's `lines` block and
// a point source for handles. Worker-safe: plain maths, no geometry built.

import type { Point3, RotateStep } from "./geometry.js";
import type { LineLimit, MechanismLines, MechanismPoints } from "./mechanisms.js";

/** One frame: where it sits in its parent (the part, when absent), and how it is turned. */
export interface HarnessFrame {
  parent?: string;
  at?: Point3;
  /** Steps, each about the CURRENT axes. */
  rotate?: RotateStep | RotateStep[];
}

/** What a point's `frame` names: frames by name, a posed limb (its `.frames`), or a list of them, later ones winning. */
export type HarnessFrames =
  | Record<string, HarnessFrame>
  | { frames: Record<string, HarnessFrame> }
  | HarnessFrames[];

/** A cable, by the numbers on its data sheet. */
export interface HarnessCable {
  /** Diameter, mm. */
  d: number;
  /** The least bend radius at rest, mm, to the centreline. Corners of a run are rounded to it. */
  minBend: number;
  /** The least bend radius where the cable flexes, mm. Default `minBend`. */
  minBendMoving?: number;
  /** The most twist, degrees per metre. */
  maxTwist?: number;
}

/** A connector: where a cable starts or ends. */
export interface HarnessPort {
  /** The frame the port rides on; absent for part coordinates. */
  frame?: string;
  at: Point3;
  /** Out of the connector, along its cable. A run ending here travels against it. */
  dir: Point3;
  /** The straight room a mating plug needs along `dir`, mm. */
  access?: number;
}

/** A point that holds a cable on its way. */
export interface HarnessClip {
  /** The frame the clip rides on; absent for part coordinates. */
  frame?: string;
  at: Point3;
  /** The way the cable goes through; read reversed when that is the nearer fit. */
  dir?: Point3;
}

/** How a cable gets from one piece to another that moves against it. */
export interface Crossing {
  crossing: string;
}

export interface HarnessRun {
  /** A key of `cables`. */
  cable: string;
  /** Ports and clips by name, in order. A port can only be first or last. */
  path: Array<string | Crossing>;
}

/** A stretch of a run on one piece: straight legs and rounded corners. */
export interface HarnessSegment {
  kind: "fixed";
  from: string;
  to: string;
  length: number;
  /** Null when it is straight. */
  minBend: number | null;
}

export interface HarnessRunReport {
  cable: string;
  /** mm. */
  length: number;
  segments: HarnessSegment[];
  /** The run's smallest bend radius, mm; null when it is straight. */
  minBend: number | null;
  /** The point whose `dir` the cable meets worst, and by how many degrees; null when no point has a `dir`. */
  kink: { at: string; angle: number } | null;
  /** At most one of each `what`. A straight run has no "bend" limit. */
  limits: LineLimit[];
}

export interface HarnessReport {
  runs: Record<string, HarnessRunReport>;
}

/** The harness as declared, plain JSON. */
export interface HarnessInfo {
  kind: "partforge.harness";
  /** `at` and `dir` (a unit vector) in the port's own frame. */
  ports: Record<string, { frame: string | null; at: Point3; dir: Point3; access: number | null }>;
  runs: Record<string, { cable: string; path: Array<string | Crossing> }>;
}

export interface Harness {
  /** One slack line per run, keyed by the run's name. */
  lineInfo(): MechanismLines;
  /** What each cable is doing at this pose; a probe can return it unchanged. */
  report(): HarnessReport;
  /** A point per port and clip, in part coordinates. */
  handleInfo(): MechanismPoints;
  harnessInfo(): HarnessInfo;
}

/**
 * The cables of a part at this pose. Consecutive points of a run sit on one frame, or have a
 * crossing between them. Throws a SpecError starting `harness:` and naming the field: an
 * unknown cable, point or frame, a name with a "." in it, a corner with no room for the
 * cable's `minBend`.
 */
export function harness(def: {
  cables: Record<string, HarnessCable>;
  ports?: Record<string, HarnessPort>;
  clips?: Record<string, HarnessClip>;
  runs: Record<string, HarnessRun>;
}, frames?: HarnessFrames): Harness;
