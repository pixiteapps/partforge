// The main thread's side of `runtime.photoView`: one worker job per request, answered on the
// caller's promise and never on mount's own message switch.
import { describe, expect, it, vi } from "vitest";
import { createPhotoViewRequest, paramsDiffer } from "../src/framework/photo-view-request.js";

const REQUEST = { name: "front", maxWidth: 100, maxHeight: 100 };
const CLOSED = { ok: false, error: "the viewer was closed" };

function setup({ backend = "manifold", differs = false } = {}) {
  const sent = [];
  const live = { differs };
  const channel = createPhotoViewRequest({
    send: (msg, to) => sent.push({ msg, to }),
    backendFor: () => backend,
    liveDiffers: () => live.differs,
  });
  const reply = (type, more) => channel.handleMessage({ type, jobId: sent.at(-1).msg.jobId, ...more });
  return { channel, sent, live, reply };
}

describe("a photo view request", () => {
  it("sends one job and answers with the report, less its envelope", async () => {
    const { channel, sent, reply } = setup();
    const answer = channel.request(REQUEST);
    expect(sent).toEqual([{ msg: { type: "photo-view", jobId: expect.stringMatching(/^photo-\d+-1$/), request: REQUEST }, to: "manifold" }]);
    expect(reply("photo-view-report", { ok: true, view: "assembly", image: "data:x" })).toBe(true);
    expect(await answer).toEqual({ ok: true, view: "assembly", image: "data:x" });
  });

  it("says when the user's sliders differ from the ones drawn, as they are at the answer", async () => {
    const { channel, live, reply } = setup();
    const answer = channel.request(REQUEST);
    live.differs = true;
    reply("photo-view-report", { ok: true, image: "data:x" });
    expect(await answer).toEqual({ ok: true, image: "data:x", liveDiffers: true });
    const refused = channel.request(REQUEST);
    reply("photo-view-report", { ok: false, error: "no" });
    expect(await refused).toEqual({ ok: false, error: "no" });
  });

  it("claims its job's progress and goes on waiting", async () => {
    const { channel, reply } = setup();
    const answer = channel.request(REQUEST);
    expect(reply("progress", { phase: "resolving fonts" })).toBe(true);
    reply("photo-view-report", { ok: true });
    expect(await answer).toEqual({ ok: true });
  });

  it("answers two requests out of order, each with its own report", async () => {
    const { channel, sent } = setup();
    const [a, b] = [channel.request(REQUEST), channel.request(REQUEST)];
    const [first, second] = sent.map(({ msg }) => msg.jobId);
    channel.handleMessage({ type: "photo-view-report", jobId: second, ok: true, image: "b" });
    channel.handleMessage({ type: "photo-view-report", jobId: first, ok: true, image: "a" });
    expect([(await a).image, (await b).image]).toEqual(["a", "b"]);
  });
});

describe("a job that failed", () => {
  // A STEP import's triangles come from the live build, which may never ask for them; occt
  // reads the file itself.
  it.each(["needs-occt", "needs-import-mesh"])("goes once to the occt worker on %s", async (needs) => {
    const { channel, sent, reply } = setup();
    const answer = channel.request(REQUEST);
    expect(reply(needs)).toBe(true);
    expect(sent.map(({ to }) => to)).toEqual(["manifold", "occt"]);
    expect(sent[1].msg).toMatchObject({ type: "photo-view", request: REQUEST });
    reply("photo-view-report", { ok: true, image: "exact" });
    expect(await answer).toEqual({ ok: true, image: "exact" });
  });

  it.each([
    ["manifold", "needs-occt", 2], ["occt", "needs-occt", 1],
    ["manifold", "needs-import-mesh", 2], ["occt", "needs-import-mesh", 1],
  ])("answers plainly when occt cannot do it either, starting on %s with %s", async (backend, needs, sends) => {
    const { channel, sent, reply } = setup({ backend });
    const answer = channel.request(REQUEST);
    for (let i = 0; i < sends; i++) reply(needs);
    expect(await answer).toEqual({ ok: false, error: "neither geometry kernel can build this view of the part" });
    expect(sent).toHaveLength(sends);
  });

  // occt's refusals of the pieces only the mesh kernel builds; photo-view-occt.test.js runs the real ones.
  const REFUSALS = [
    "implicit: OCCT cannot build k.implicit (it is mesh-native)",
    "subdiv: OCCT cannot build k.subdiv (it is mesh-native)",
    'import "logo": STL/3MF imports need the Manifold backend',
  ];
  const ONCE_ON_SCREEN = /show this view on screen once/;
  const refusedAfter = async (needs, error) => {
    const { channel, sent, reply } = setup();
    const answer = channel.request(REQUEST);
    reply(needs);
    reply("photo-view-report", { ok: false, error });
    expect(sent).toHaveLength(2);
    return answer;
  };

  it.each(REFUSALS)("says the view mixes kernels when occt answers %s", async (refusal) => {
    const { ok, error } = await refusedAfter("needs-occt", `${refusal}; set \`meta.backend: "manifold"\``);
    expect(ok).toBe(false);
    expect(error).toMatch(/^this view mixes pieces.*a fillet or chamfer the mesh kernel cannot make.*does not mix them\.$/);
    expect(error).not.toMatch(/meta\.backend/);
    expect(error).not.toMatch(ONCE_ON_SCREEN);
    expect((await refusedAfter("needs-import-mesh", `${refusal}; meta.backend`)).error).toMatch(ONCE_ON_SCREEN);
  });

  it("adds occt's own words when they do not name meta.backend", async () => {
    const { error } = await refusedAfter("needs-occt", REFUSALS[0]);
    expect(error).toMatch(/^this view mixes pieces/);
    expect(error.endsWith(`The exact kernel's words: ${REFUSALS[0]}`)).toBe(true);
  });

  it.each(["needs-occt", "needs-import-mesh"])("passes on a failed offset as occt words it, after %s", async (needs) => {
    const error = "offset-failed: offset(-3) produced no valid solid on the OCCT backend; the Manifold backend's offset handles both (meta.backend: \"manifold\")";
    expect(await refusedAfter(needs, error)).toEqual({ ok: false, error });
  });

  it("keeps occt's own words for any other failure, and for a part that started there", async () => {
    const resent = setup();
    const other = resent.channel.request(REQUEST);
    resent.reply("needs-import-mesh");
    resent.reply("photo-view-report", { ok: false, error: "photos.front is not declared" });
    expect(await other).toEqual({ ok: false, error: "photos.front is not declared" });
    const pinned = setup({ backend: "occt" });
    const refused = pinned.channel.request(REQUEST);
    pinned.reply("photo-view-report", { ok: false, error: REFUSALS[0] });
    expect(await refused).toEqual({ ok: false, error: REFUSALS[0] });
  });

  it("answers an error", async () => {
    const { channel, reply } = setup();
    const failing = channel.request(REQUEST);
    expect(reply("error", { message: "out of memory" })).toBe(true);
    expect(await failing).toEqual({ ok: false, error: "out of memory" });
  });

  const refuse = () => { throw new Error("could not be cloned"); };
  it.each([["sent", { send: refuse, backendFor: () => "manifold" }], ["routed", { send: () => {}, backendFor: refuse }]])(
    "answers when the job cannot be %s", async (_, given) => {
      const channel = createPhotoViewRequest({ ...given, liveDiffers: () => false });
      expect(await channel.request(REQUEST)).toEqual({ ok: false, error: "the photo view could not be asked for: could not be cloned" });
    });
});

describe("after dispose", () => {
  it("a waiting request and a new one both answer that the viewer was closed", async () => {
    const { channel, sent } = setup();
    const waiting = channel.request(REQUEST);
    channel.dispose();
    expect(await waiting).toEqual(CLOSED);
    expect(await channel.request(REQUEST)).toEqual(CLOSED);
    expect(sent).toHaveLength(1);
  });

  // A host that keeps its worker across mounts: the old mount's job still answers, to the
  // mount listening now.
  it.each(["photo-view-report", "error", "needs-occt", "needs-import-mesh", "progress"])(
    "a late %s for the old mount is claimed by the next one and settles nothing", async (type) => {
      const old = setup();
      old.channel.request(REQUEST);
      old.channel.dispose();
      const next = setup();
      const settled = vi.fn();
      next.channel.request(REQUEST).then(settled);
      expect(next.channel.handleMessage({ type, jobId: old.sent[0].msg.jobId, ok: true, message: "stale" })).toBe(true);
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      expect(next.sent).toHaveLength(1);
    });
});

it("leaves every other channel's messages alone", () => {
  const { channel } = setup();
  expect(channel.handleMessage({ type: "meshes", meshes: [] })).toBe(false);
  for (const jobId of ["cap-1-1", "export-1-1", "warm-1-1", "tess-1", 1]) {
    expect(channel.handleMessage({ type: "error", message: "x", jobId })).toBe(false);
  }
});

describe("paramsDiffer", () => {
  const bytes = (...b) => new Uint8Array(b);
  it.each([
    ["equal numbers", 1, 1, false],
    ["different numbers", 1, 2, true],
    ["a number and its text", 1, "1", true],
    ["equal JSON values", { a: [1, { b: 2 }], c: null }, { c: null, a: [1, { b: 2 }] }, false],
    ["a changed value deep inside", { a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }, true],
    ["a longer list", [1], [1, 2], true],
    ["a list and an object", [], {}, true],
    ["an extra key", { a: 1 }, { a: 1, b: 2 }, true],
    ["a key in place of another", { a: undefined }, { b: undefined }, true],
    ["equal bytes in another buffer", bytes(1, 2), bytes(1, 2).buffer, false],
    ["different bytes", bytes(1, 2), bytes(1, 3), true],
    ["bytes and an empty object", bytes(1), {}, true],
  ])("%s", (_, a, b, differs) => {
    expect(paramsDiffer({ x: a }, { x: b })).toBe(differs);
    expect(paramsDiffer({ x: b }, { x: a })).toBe(differs);
  });

  it("looks at declared parameters only", () => {
    expect(paramsDiffer({ x: 1 }, { x: 1, extra: 5 })).toBe(false);
    expect(paramsDiffer({ x: 1 }, {})).toBe(true);
    expect(paramsDiffer(undefined, { x: 1 })).toBe(false);
  });
});
