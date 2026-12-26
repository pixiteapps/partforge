// partforge/wiring — electrical cables routed through a part: clips, connectors and the runs
// between them, computed in derive. A harness is a line source for a part's `lines` block and
// a point source for handles. Worker-safe: plain maths, no geometry built.

import type { Point3, RotateStep } from "./geometry.js";
import type { LineLimit, MechanismLines, MechanismPoints } from "./mechanisms.js";

export type { LineLimit } from "./mechanisms.js";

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
  /** The least bend radius at rest, mm, to the centreline; at least `d / 2`. Corners of a run are rounded to it. */
  minBend: number;
  /** The least bend radius where the cable flexes, mm; at least `d / 2`. Default `minBend`. */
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
  /**
   * The straight room a mating plug needs along `dir` to be pushed on and pulled off, mm. It is
   * the line `access:<port>`: read it from a `hidden` entry of `lines`, with `lineContacts: 0`.
   */
  access?: number;
  /** The plug's diameter there, mm. Default the thickest cable on the port; needed when no run uses the port. */
  accessD?: number;
}

/**
 * A point on a cable's way. With a `dir` it holds the cable: put it on a straight part of the
 * run. Without one it is a bend point: put it at the corner, which the cable rounds on the
 * inside at `minBend` without touching the point.
 */
export interface HarnessClip {
  /** The frame the clip rides on; absent for part coordinates. */
  frame?: string;
  at: Point3;
  /**
   * The way the cable goes through. Either way round while another point on the clip's own piece
   * is beside it in the path: that leg says which. With only a crossing beside it (or the path's
   * end) nothing does, and `dir` must point along the cable's travel, in the order of the path.
   * The clip's kink is the worse of its angles to the cable on both sides, so a clip with a
   * `dir` at a corner fails "kink".
   */
  dir?: Point3;
}

/** What a loop of cable beside a hinge is given; see `serviceLoop`. */
export interface ServiceLoopOptions {
  /**
   * The frame `center`, `axis` and `bulge` are in. It must be the frame one of the loop's two
   * clips rides on; any other is refused, even one fixed to the same piece. Absent means part
   * coordinates, right only when one of the two clips has no frame either.
   */
  frame?: string;
  /** A point on the hinge's axis. */
  center: Point3;
  /** The hinge's axis. */
  axis: Point3;
  /**
   * The joint's angle now, degrees: how far the hinge has turned the path's next point, about
   * `axis`, against the point before the loop. For a path listed from the moving piece to the
   * fixed one, negate the angle and the range, or point `axis` the other way.
   */
  angle: number;
  /** The joint's whole travel, degrees, least first, at most 720° wide. The loop is sized, and its flips looked for, over it alone; a pose outside fails the "range" limit. */
  range: [number, number];
  /** The side the loop hangs out to, judged at the middle of `range`. */
  bulge: Point3;
  /**
   * mm. Absent: the shortest it finds that keeps the cable's `minBendMoving` over the whole range
   * without hanging on the wrong side throughout, at most 3 times the farthest the clips get
   * apart; when it finds none, a long one whose "bend" limit fails. Leave it out while wiring
   * the joint up: a length given is the same at every angle, so `lineDrift` cannot catch a wrong
   * sign of `angle` or a `center` off the axis.
   */
  length?: number;
}

/** A service loop in a run's path, plain data. */
export interface ServiceLoop extends ServiceLoopOptions {
  crossing: "serviceLoop";
}

/** What a cable through a twisting joint is given; see `throughBore`. */
export interface ThroughBoreOptions {
  /**
   * The joint's angle now, degrees: how far the path's next point has turned against the point
   * before the bore, positive about the direction the cable travels (right-hand rule). Listed
   * the other way round, a run keeps the same angle: both the turn and the direction reverse.
   */
  angle: number;
  /** The joint's whole travel, degrees, least first. The twist is 0 at angle 0. */
  range: [number, number];
}

/** A cable through a bore in a run's path, plain data. */
export interface ThroughBore extends ThroughBoreOptions {
  crossing: "throughBore";
}

/** What a flat clock-spring of cable round a hub is given; see `wrap`. */
export interface WrapOptions {
  /** The frame `center` and `axis` are in; absent for part coordinates. */
  frame?: string;
  /** The hub's centre, in the plane the wrap lies in: both clips are in it. */
  center: Point3;
  /** The axis the hub turns about, square to the wrap. */
  axis: Point3;
  /**
   * The joint's angle now, degrees: how far the path's next point has turned about `axis`
   * against the point before the wrap. With the housing listed first that is the hub's own
   * turn. With the hub listed first it is the housing's turn as the hub sees it, so negate the
   * hub's angle and its range.
   */
  angle: number;
  /** The joint's whole travel, degrees, least first. The length is made to serve all of it. */
  range: [number, number];
  /** How far from the axis the hub's clip is, mm. */
  inner: number;
  /** How far from the axis the housing's clip is, mm. */
  outer: number;
  /**
   * The turns wound at joint angle 0, up to 100: positive when the cable goes counterclockwise
   * about `axis` from the inner clip out to the outer one, negative for clockwise, whichever
   * is listed first. The clips' places fix the fraction of a turn, so the nearest count that
   * ends on them is used. Absent, counterclockwise: the fewest that can take up `range` with
   * neighbouring turns at least the cable's `d` apart, or where no number of turns does that,
   * the fewest that can take up `range`. The report's `spacing` says how close they come.
   */
  turns?: number;
}

/** A wrap in a run's path, plain data. */
export interface Wrap extends WrapOptions {
  crossing: "wrap";
}

/** How a cable gets from one piece to another that moves against it: an entry in a run's path, between two points that have a `dir`. */
export type Crossing = ServiceLoop | ThroughBore | Wrap;

export interface HarnessRun {
  /** A key of `cables`. */
  cable: string;
  /** Ports and clips by name, in order, with a crossing between two that move against each other. A port can only be first or last, a crossing neither. */
  path: Array<string | Crossing>;
}

/** A stretch of a run on one piece: straight legs and rounded corners. */
export interface FixedSegment {
  kind: "fixed";
  from: string;
  to: string;
  length: number;
  /** Null when it is straight. */
  minBend: number | null;
}

/** A service loop at this pose, and what it does over the joint's range. */
export interface ServiceLoopSegment {
  kind: "serviceLoop";
  from: string;
  to: string;
  /** mm, the same at every angle. */
  length: number;
  /** The length was worked out, not given. */
  auto: boolean;
  /** The length less the distance between the two clips now, mm. */
  spare: number;
  /** The smallest bend radius now, mm; null when it is straight. */
  minBend: number | null;
  /** The smallest bend radius found over the range, and the joint angle it is at. */
  over: { minBend: number | null; at: number };
  /** The joint angle where the loop snaps through to another shape (the largest such change); null when it never does. */
  flipAt: number | null;
  /** Whether `angle` lies in `range`; the "range" limit fails when it does not. */
  inside: boolean;
}

/** A cable through a twisting joint's bore at this pose. */
export interface ThroughBoreSegment {
  kind: "throughBore";
  from: string;
  to: string;
  /** mm. */
  length: number;
  /** It is straight. */
  minBend: null;
  /** Degrees per metre now, signed as `angle` is. */
  twist: number;
  /** The largest twist over the range, unsigned. */
  over: { twist: number };
  /** Whether `angle` lies in `range`; the "range" limit fails when it does not. */
  inside: boolean;
}

/** A wrap at this pose, and what it does over the joint's range. */
export interface WrapSegment {
  kind: "wrap";
  from: string;
  to: string;
  /** mm, the same at every angle. */
  length: number;
  /** The turns wound now, signed as the option `turns` is. */
  turns: number;
  /** The number of turns was worked out, not given. */
  auto: boolean;
  /** The smallest bend radius now, mm. */
  minBend: number;
  /**
   * The least distance between the centrelines of neighbouring turns now, mm, along a radius;
   * null under one full turn. Less than the cable's `d` means the cable lies on itself. No
   * limit fails for that: make the gap between `inner` and `outer` wider, or the cable thinner.
   */
  spacing: number | null;
  /** The smallest bend radius and the smallest `spacing` found over the range. */
  over: { minBend: number; spacing: number | null };
  /** Whether `angle` lies in `range`; the "range" limit fails when it does not. */
  inside: boolean;
}

export type HarnessSegment = FixedSegment | ServiceLoopSegment | ThroughBoreSegment | WrapSegment;

export interface HarnessRunReport {
  cable: string;
  /** mm. */
  length: number;
  segments: HarnessSegment[];
  /** The bend radius nearest its own limit, mm: often a rounded corner, which is always at its limit. Not always the run's smallest; `segments` has each. Null when it is straight. */
  minBend: number | null;
  /** The point whose `dir` the cable meets worst, and by how many degrees; null when no point has a `dir`. */
  kink: { at: string; angle: number } | null;
  /**
   * At most one of each `what`. "bend" is the segment's nearest its own limit: `minBend` where
   * the run is fixed, `minBendMoving` in a crossing; a straight run has none. "flip" is there
   * when the run has a service loop: how far the cable's direction jumps, degrees, limit 0.
   * "twist" is there when the run has a bore and its cable a `maxTwist`: degrees per metre, unsigned.
   * "range" is there when the run has a crossing: how far `angle` is outside its `range`, degrees, limit 0.
   */
  limits: LineLimit[];
}

export interface HarnessReport {
  runs: Record<string, HarnessRunReport>;
}

/** The harness as declared, plain JSON. */
export interface HarnessInfo {
  kind: "partforge.harness";
  /** `at` and `dir` (a unit vector) in the port's own frame. */
  ports: Record<string, { frame: string | null; at: Point3; dir: Point3; access: number | null; accessD: number | null }>;
  runs: Record<string, { cable: string; path: Array<string | Crossing> }>;
}

export interface Harness {
  /** One slack line per run, keyed by the run's name, and a straight one, `access:<port>`, per port with `access`. */
  lineInfo(): MechanismLines;
  /** What each cable is doing at this pose; a probe can return it unchanged. */
  report(): HarnessReport;
  /** A point per port and clip, in part coordinates. A bend point's is at the corner, not on the cable. */
  handleInfo(): MechanismPoints;
  harnessInfo(): HarnessInfo;
}

/**
 * The cables of a part at this pose. Consecutive points of a run sit on one frame, or have a
 * crossing between them. Throws a SpecError starting `harness:` and naming the field: an
 * unknown cable, point or frame, a name with a "." in it (or a run's with a ":"), a corner with no room for the
 * cable's `minBend`.
 */
export function harness(def: {
  cables: Record<string, HarnessCable>;
  ports?: Record<string, HarnessPort>;
  clips?: Record<string, HarnessClip>;
  runs: Record<string, HarnessRun>;
}, frames?: HarnessFrames): Harness;

/**
 * A flat loop of cable beside a hinge, for a run's `path`. Both ends need a `dir`, square to
 * the axis. The cable should leave the first heading along its arm or a little toward `bulge`,
 * and arrive at the second coming back from the `bulge` side: with `bulge` -Y and a path along
 * +X, `[0.97, -0.26, 0]` and `[0.97, 0.26, 0]`. The other way the loop may flip, and one that would
 * hang on the other side at every angle is refused. Throws a SpecError starting `serviceLoop:`
 * for a bad field.
 */
export function serviceLoop(opts: ServiceLoopOptions): ServiceLoop;

/**
 * A cable straight along a twisting joint's axis, for a run's `path`. The axis is the line
 * between its two ends, and both `dir`s must follow it within 1°. Throws a SpecError starting
 * `throughBore:` for a bad field.
 */
export function throughBore(opts: ThroughBoreOptions): ThroughBore;

/**
 * A flat clock-spring of cable between a clip on a turning hub and one on the housing round it,
 * for a run's `path`. The cable leaves and arrives along the tangent at every angle of the
 * joint, so give both ends a `dir` along it, the way the cable winds; a `dir` that points
 * another way is the run's "kink". Throws a SpecError starting `wrap:` for a bad field.
 */
export function wrap(opts: WrapOptions): Wrap;
