import { describe, expect, test } from "vitest";
import { SECONDS } from "../src/framework/morph/constants.js";
import { createTimeline } from "../src/framework/morph/timeline.js";

const DT = 1 / 60;
const FRAMES = (seconds) => Math.round(seconds / DT);
const PHASES = ["rest", "grow", "color", "hold", "return", "settle", "endGrow", "endColor", "crossFade", "fade"];
const A = { name: "Gear" }, B = { name: "Vase" }, MINE = { name: "Mine" };

const run = (line, seconds) => Array.from({ length: FRAMES(seconds) }, () => line.step(DT));

// Steps until `done(state)`, offering nothing; returns every state seen.
function until(line, done, limit = 60) {
  const seen = [];
  for (let i = 0; i < FRAMES(limit); i++) {
    seen.push(line.step(DT));
    if (done(seen.at(-1))) return seen;
  }
  throw new Error(`still in ${seen.at(-1).phase} after ${limit} s`);
}

// A timeline halfway through `phase`, with the state shown there.
function middleOf(phase) {
  const line = createTimeline();
  line.offer(A);
  if (phase === "settle") {
    until(line, (s) => s.phase === "color");
    line.settle();
  }
  if (phase.startsWith("end") || phase === "crossFade") line.become(MINE);
  if (phase === "fade") line.finish();
  const length = SECONDS[phase === "return" ? "ret" : phase];
  until(line, (s) => s.phase === phase);
  const state = run(line, length / 2).at(-1);
  expect(state.phase).toBe(phase);
  return { line, state };
}

// [phase, frames] for each run of one phase.
function lengths(states) {
  const out = [];
  for (const { phase } of states) {
    if (out.at(-1)?.[0] === phase) out.at(-1)[1]++;
    else out.push([phase, 1]);
  }
  return out;
}

const withinAFrame = (frames, seconds) => expect(Math.abs(frames - seconds / DT)).toBeLessThanOrEqual(1 + 1e-9);

describe("the cycle", () => {
  test("rest, grow, color, hold, return and rest again, each for its own time", () => {
    const line = createTimeline();
    line.offer(A);
    const seen = [...until(line, (s) => s.phase === "return"), ...until(line, (s) => s.phase === "rest")];
    const runs = lengths(seen);
    expect(runs.map((r) => r[0])).toEqual(["rest", "grow", "color", "hold", "return", "rest"]);
    ["rest", "grow", "color", "hold", "ret"].forEach((key, i) => withinAFrame(runs[i][1], SECONDS[key]));
  });

  test("grow and color run linearly, and color comes in only on the grown shape", () => {
    const line = createTimeline();
    line.offer(A);
    const seen = [...until(line, (s) => s.phase === "return"), ...until(line, (s) => s.phase === "rest")];
    for (const s of seen) {
      if (s.color > 0) expect(s.grow).toBe(1);
      expect(s.opacity).toBe(1);
      expect(s.blend).toBe(0);
    }
    expect(middleOf("grow").state.grow).toBeCloseTo(0.5, 1);
    expect(middleOf("color").state.color).toBeCloseTo(0.5, 1);
    expect(middleOf("hold").state).toMatchObject({ grow: 1, color: 1 });
  });

  test("return takes the color off first, then shrinks, in the proportion of the two", () => {
    const line = createTimeline();
    line.offer(A);
    until(line, (s) => s.phase === "return");
    const fall = SECONDS.ret * SECONDS.color / (SECONDS.color + SECONDS.grow);
    const coloring = run(line, fall / 2).at(-1);
    expect(coloring.grow).toBe(1);
    expect(coloring.color).toBeCloseTo(0.5, 1);
    const shrinking = run(line, fall / 2 + (SECONDS.ret - fall) / 2).at(-1);
    expect(shrinking.color).toBe(0);
    expect(shrinking.grow).toBeCloseTo(0.5, 1);
  });

  test("shape and name: the name shows from color to the end of hold", () => {
    const line = createTimeline();
    line.offer(A);
    const seen = [...until(line, (s) => s.phase === "return"), ...until(line, (s) => s.phase === "rest")];
    for (const s of seen) {
      expect(s.name).toBe(s.phase === "color" || s.phase === "hold" ? A.name : null);
      expect(s.shape).toBe(s.phase === "rest" ? null : A);
    }
  });

  test("with no shape offered it stays in rest and wants one", () => {
    const line = createTimeline();
    for (const s of run(line, 10)) expect(s).toMatchObject({ phase: "rest", wantsShape: true, shape: null, grow: 0, color: 0 });
  });

  test("a shape offered after the rest time starts growing on the next step", () => {
    const line = createTimeline();
    run(line, 5);
    line.offer(A);
    const s = line.step(DT);
    expect(s.phase).toBe("grow");
    expect(s.grow).toBeCloseTo(DT / SECONDS.grow);
  });

  test("wantsShape comes back at hold and drops at the offer; that shape waits for the next rest", () => {
    const line = createTimeline();
    line.offer(A);
    for (const s of until(line, (s) => s.phase === "hold").slice(0, -1)) {
      if (s.phase !== "rest") expect(s.wantsShape).toBe(false);
    }
    expect(line.step(DT).wantsShape).toBe(true);
    line.offer(B);
    line.offer(MINE); // one is already waiting
    expect(line.step(DT)).toMatchObject({ phase: "hold", shape: A, wantsShape: false });
    until(line, (s) => s.phase === "rest");
    const seen = until(line, (s) => s.phase === "grow");
    withinAFrame(seen.length, SECONDS.rest);
    expect(seen.at(-1).shape).toBe(B);
  });

  test("time left over carries into the next phase", () => {
    const line = createTimeline();
    line.offer(A);
    const dt = 0.045;
    let time = 0, state;
    while (time < 4) state = line.step(dt), time += dt;
    const start = SECONDS.rest + SECONDS.grow + SECONDS.color;
    expect(state.phase).toBe("hold");
    while (state.phase === "hold") state = line.step(dt), time += dt;
    const into = time - (start + SECONDS.hold);
    expect(state.color).toBeCloseTo(1 - into / (SECONDS.ret * SECONDS.color / (SECONDS.color + SECONDS.grow)));
  });

  test("dt is capped at 0.05, and a bad dt counts as nothing", () => {
    const line = createTimeline();
    line.offer(A);
    run(line, SECONDS.rest + SECONDS.grow / 2);
    const before = line.step(0);
    for (const dt of [-1, NaN, Infinity, undefined]) expect(line.step(dt)).toEqual(before);
    const after = line.step(5);
    expect(after.phase).toBe("grow");
    expect(after.grow - before.grow).toBeCloseTo(0.05 / SECONDS.grow);
  });
});

describe("settle and resume", () => {
  test.each(PHASES.filter((p) => !p.startsWith("end") && p !== "crossFade" && p !== "fade"))(
    "settle from the middle of %s reaches the ball within its time, without jumping", (phase) => {
      const { line, state } = middleOf(phase);
      line.settle();
      const seen = run(line, SECONDS.settle);
      let last = state.grow + state.color;
      for (const s of seen) {
        expect(s.phase).toBe("settle");
        expect(Math.abs(s.grow + s.color - last)).toBeLessThanOrEqual(0.15);
        expect(s.wantsShape).toBe(false);
        expect(s.name).toBeNull();
        last = s.grow + s.color;
      }
      expect(seen.at(-1)).toMatchObject({ grow: 0, color: 0, shape: null, opacity: 1 });
      for (const s of run(line, 3)) expect(s).toMatchObject({ phase: "settle", grow: 0, color: 0, wantsShape: false });
    });

  test("grow and color go down together, and the melting shape stays", () => {
    const { line, state } = middleOf("color");
    line.settle();
    const half = run(line, SECONDS.settle / 2).at(-1);
    expect(half.shape).toBe(A);
    expect(half.grow).toBeCloseTo(state.grow / 2);
    expect(half.color).toBeCloseTo(state.color / 2);
  });

  test("a second settle does not start it again", () => {
    const { line } = middleOf("hold");
    line.settle();
    run(line, SECONDS.settle / 2);
    line.settle();
    expect(run(line, SECONDS.settle / 2).at(-1)).toMatchObject({ grow: 0, color: 0 });
  });

  test("on a ball it enters settle at once, and drops a waiting shape", () => {
    const line = createTimeline();
    line.offer(A);
    line.settle();
    expect(line.step(DT)).toMatchObject({ phase: "settle", grow: 0, color: 0, shape: null });
    line.resume();
    for (const s of run(line, 3)) expect(s).toMatchObject({ phase: "rest", wantsShape: true });
  });

  test("a shape offered after settle is ignored until resume", () => {
    const { line } = middleOf("grow");
    line.settle();
    line.offer(B);
    run(line, 1);
    line.offer(B);
    line.resume();
    expect(line.step(DT)).toMatchObject({ phase: "rest", wantsShape: true });
    line.offer(B);
    expect(until(line, (s) => s.phase === "grow").at(-1).shape).toBe(B);
  });

  test("resume during the melt finishes melting first", () => {
    const { line } = middleOf("hold");
    line.settle();
    run(line, SECONDS.settle / 4);
    line.resume();
    const seen = until(line, (s) => s.phase !== "settle");
    withinAFrame(seen.length, SECONDS.settle * 3 / 4);
    expect(seen.at(-1)).toMatchObject({ phase: "rest", grow: 0, color: 0, wantsShape: true });
  });

  test("settle takes back a resume that is still waiting", () => {
    const { line } = middleOf("hold");
    line.settle();
    line.resume();
    line.settle();
    expect(run(line, 2).at(-1).phase).toBe("settle");
  });

  test("resume does nothing when never settled", () => {
    const { line, state } = middleOf("hold");
    line.resume();
    expect(line.step(0)).toEqual(state);
  });
});

describe("become", () => {
  const ending = (seen) => {
    const runs = lengths(seen.filter((s) => s.phase !== "settle"));
    expect(runs.map((r) => r[0])).toEqual(["endGrow", "endColor", "crossFade", "done"]);
    ["endGrow", "endColor", "crossFade"].forEach((key, i) => withinAFrame(runs[i][1], SECONDS[key]));
  };

  test("during a settle it waits for the ball, then runs the ending to done", () => {
    const { line } = middleOf("color");
    line.settle();
    run(line, SECONDS.settle / 4);
    line.become(MINE);
    const seen = until(line, (s) => s.phase === "done");
    withinAFrame(seen.filter((s) => s.phase === "settle").length, SECONDS.settle * 3 / 4);
    ending(seen);
    for (const s of seen) {
      expect(s.shape).toBe(s.phase === "settle" ? A : MINE);
      expect(s.name).toBeNull();
      expect(s.wantsShape).toBe(false);
      if (s.phase === "crossFade") expect(s.opacity).toBeLessThanOrEqual(1 + 1e-9);
      else expect(s.opacity).toBe(s.phase === "done" ? 0 : 1);
    }
  });

  test("from a shape it melts to the ball first", () => {
    const { line } = middleOf("hold");
    line.become(MINE);
    const seen = until(line, (s) => s.phase === "done");
    withinAFrame(seen.filter((s) => s.phase === "settle").length, SECONDS.settle);
    ending(seen);
  });

  test("on a ball the ending starts at once", () => {
    const line = createTimeline();
    line.become(MINE);
    const seen = until(line, (s) => s.phase === "done");
    expect(seen[0]).toMatchObject({ phase: "endGrow", shape: MINE });
    ending(seen);
  });

  test("after a settle that has finished, too", () => {
    const { line } = middleOf("grow");
    line.settle();
    run(line, 1);
    line.become(MINE);
    expect(line.step(DT).phase).toBe("endGrow");
  });

  test("grow, color, blend and opacity each run in their own phase", () => {
    const grown = middleOf("endGrow").state;
    expect(grown.grow).toBeCloseTo(0.5, 1);
    expect(grown).toMatchObject({ color: 0, blend: grown.grow, opacity: 1 });
    const colored = middleOf("endColor").state;
    expect(colored.color).toBeCloseTo(0.5, 1);
    expect(colored).toMatchObject({ grow: 1, blend: 1, opacity: 1 });
    const fading = middleOf("crossFade").state;
    expect(fading.opacity).toBeCloseTo(0.5, 1);
    expect(fading).toMatchObject({ grow: 1, color: 1, blend: 1 });
  });

  test("settle, resume, offer and a second become leave the ending alone", () => {
    const { line, state } = middleOf("endColor");
    line.settle();
    line.resume();
    line.offer(B);
    line.become(B);
    expect(line.step(0)).toEqual(state);
    expect(until(line, (s) => s.phase === "done").every((s) => s.shape === MINE)).toBe(true);
  });
});

describe("finish", () => {
  test.each(PHASES)("from the middle of %s it keeps the pose and fades out", (phase) => {
    const { line, state } = middleOf(phase);
    line.finish();
    const seen = until(line, (s) => s.phase === "done");
    if (phase !== "fade") withinAFrame(seen.length, SECONDS.fade);
    let last = state.opacity;
    for (const s of seen) {
      expect(s).toMatchObject({ grow: state.grow, color: state.color, blend: state.blend, shape: state.shape, name: null, wantsShape: false });
      expect(s.opacity).toBeLessThanOrEqual(last);
      last = s.opacity;
    }
    for (const s of run(line, 1)) expect(s).toMatchObject({ phase: "done", opacity: 0 });
  });

  test("settle, resume and become after it do nothing", () => {
    const { line } = middleOf("hold");
    line.finish();
    run(line, SECONDS.fade / 2);
    line.settle();
    line.resume();
    line.offer(B);
    line.become(MINE);
    line.finish(); // nor does a second finish start the fade again
    const seen = run(line, SECONDS.fade / 2);
    expect(seen.at(-1)).toMatchObject({ phase: "done", opacity: 0, shape: A });
    line.become(MINE);
    expect(line.step(DT).phase).toBe("done");
  });
});

describe("setBallOnly", () => {
  test.each(["grow", "color", "hold", "return"])("in %s the current shape finishes, then only the ball", (phase) => {
    const { line } = middleOf(phase);
    line.setBallOnly();
    for (const s of until(line, (s) => s.phase === "rest")) expect(s.wantsShape).toBe(false);
    line.offer(B);
    for (const s of run(line, 3)) expect(s).toMatchObject({ phase: "rest", wantsShape: false, shape: null });
  });

  test("drops a shape that was waiting", () => {
    const { line } = middleOf("hold");
    line.offer(B);
    line.setBallOnly();
    until(line, (s) => s.phase === "rest");
    expect(run(line, 3).at(-1).phase).toBe("rest");
  });
});
