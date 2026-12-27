// What the morph animation shows at each moment. A state machine with no clock
// of its own: the caller passes the seconds since the last frame to step().
//
// The cycle is rest (the ball), grow, color, hold, return. settle() melts back
// to the ball and stays; become(shape) settles, then runs endGrow, endColor and
// crossFade; finish() fades from wherever it is. A shape is any object with a
// `name`; this file only passes it through.
//
// step() returns a new object:
//   grow, color  0..1, linear in time (easing is the scene's)
//   opacity      the whole layer's
//   shape        what is drawn, null when only the ball shows
//   name         the shape's title from color to the end of hold, else null
//   wantsShape   true when offer() should be called
//   blend        0..1 over endGrow: the move to the real camera
import { SECONDS } from "./constants.js";

export const MAX_DT = 0.05; // the longest step taken, in seconds, however late a frame is
const EPSILON = 1e-9; // so frame times that add up to a length end that phase

// How much of the return takes the color off; the rest shrinks to the ball.
const UNCOLOR = SECONDS.ret * SECONDS.color / (SECONDS.color + SECONDS.grow);

const LENGTH = {
  rest: SECONDS.rest, grow: SECONDS.grow, color: SECONDS.color, hold: SECONDS.hold,
  return: SECONDS.ret, settle: SECONDS.settle, endGrow: SECONDS.endGrow,
  endColor: SECONDS.endColor, crossFade: SECONDS.crossFade, fade: SECONDS.fade,
};

export function createTimeline() {
  let phase = "rest";
  let t = 0; // seconds into the phase
  let shape = null; // what is drawn
  let waiting = null; // offered, to grow after the next rest
  let target = null; // become()'s shape
  let resuming = false; // resume() came while still melting
  let ballOnly = false;
  let held = null; // the pose a settle melts from, or a fade keeps

  const ending = () => target !== null || phase === "fade" || phase === "done";
  const enter = (next) => { phase = next; t = 0; };
  // Settled: the melt is over and only the ball shows, until resume() or become().
  const atBall = () => phase === "settle" && t === SECONDS.settle;

  function pose() {
    const p = { grow: 0, color: 0, opacity: 1, blend: 0 };
    const k = t / LENGTH[phase]; // how far through the phase
    switch (phase) {
      case "grow": p.grow = k; break;
      case "color": p.grow = 1; p.color = k; break;
      case "hold": p.grow = 1; p.color = 1; break;
      case "return":
        p.grow = t < UNCOLOR ? 1 : 1 - (t - UNCOLOR) / (SECONDS.ret - UNCOLOR);
        p.color = t < UNCOLOR ? 1 - t / UNCOLOR : 0;
        break;
      case "settle": p.grow = held.grow * (1 - k); p.color = held.color * (1 - k); break;
      case "endGrow": p.grow = k; p.blend = k; break;
      case "endColor": p.grow = 1; p.color = k; p.blend = 1; break;
      case "crossFade": p.grow = 1; p.color = 1; p.blend = 1; p.opacity = 1 - k; break;
      case "fade": return { ...held, opacity: held.opacity * (1 - k) };
      case "done": return { ...held, opacity: 0 };
    }
    return p;
  }

  function startEnding() {
    shape = target;
    enter("endGrow");
  }

  function settle() {
    if (ending()) return;
    waiting = null;
    resuming = false;
    if (phase === "settle") return;
    held = pose();
    enter("settle");
    if (held.grow === 0 && held.color === 0) { t = SECONDS.settle; shape = null; }
  }

  // Moves on from a phase whose time is up. False where the timeline waits.
  function advance() {
    switch (phase) {
      case "rest":
        if (!waiting) return false;
        shape = waiting;
        waiting = null;
        enter("grow");
        return true;
      case "grow": enter("color"); return true;
      case "color": enter("hold"); return true;
      case "hold": enter("return"); return true;
      case "return": shape = null; enter("rest"); return true;
      case "settle":
        shape = null;
        if (target) startEnding();
        else if (resuming) { resuming = false; enter("rest"); }
        else return false;
        return true;
      case "endGrow": enter("endColor"); return true;
      case "endColor": enter("crossFade"); return true;
      default: // crossFade, fade
        held = pose();
        enter("done");
        return true;
    }
  }

  return {
    step(dt) {
      let left = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_DT) : 0;
      // What is left at the end of a phase carries into the next.
      while (phase !== "done") {
        const length = LENGTH[phase];
        if (t + left < length - EPSILON) { t += left; break; }
        left = Math.max(0, left - (length - t));
        t = length;
        if (!advance()) break;
      }
      const wants = phase === "rest" || phase === "hold" || phase === "return";
      return {
        phase,
        shape,
        ...pose(),
        name: phase === "color" || phase === "hold" ? shape.name : null,
        wantsShape: wants && !waiting && !ballOnly && !ending(),
      };
    },

    offer(next) {
      if (waiting || ballOnly || ending() || phase === "settle") return;
      waiting = next;
    },

    settle,

    resume() {
      if (ending() || phase !== "settle") return;
      if (atBall()) enter("rest");
      else resuming = true;
    },

    become(next) {
      if (ending()) return;
      settle();
      target = next;
      if (atBall()) startEnding();
    },

    finish() {
      if (phase === "fade" || phase === "done") return;
      held = pose();
      enter("fade");
    },

    setBallOnly() {
      ballOnly = true;
      waiting = null;
    },
  };
}
