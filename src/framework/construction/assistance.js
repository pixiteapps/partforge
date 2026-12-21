import { namingTarget, savedName } from "./fold-labels.js";
import { graphContext } from "./context.js";

const initial = "Explain how this operation works and why it may be here.";
function button(parent, label, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.onclick = (e) => {
    if (e.isTrusted) fn();
  };
  parent.append(b);
  return b;
}
function input(label, limit) {
  const field = document.createElement("input");
  field.placeholder = label;
  field.setAttribute("aria-label", label);
  field.maxLength = limit;
  return field;
}

export function assistance(editor, refresh) {
  const { request, part, source, parameters } = editor;
  let records,
    labels = new Map(),
    selected,
    thread,
    generation = 0;
  // A redraw after a slider change must not retry a billable request.
  const attempted = new Set();
  const jobs = new Map();
  function cancel(which) {
    jobs.get(which)?.abort();
    jobs.delete(which);
  }
  function invalidate() {
    generation++;
    for (const key of jobs.keys()) cancel(key);
    if (thread) thread.root.inert = true;
  }
  async function run(group, payload, accept, fail) {
    cancel(group);
    const controller = new AbortController();
    jobs.set(group, controller);
    try {
      const result = await request({ part, ...payload }, controller.signal);
      if (controller.signal.aborted) return false;
      accept(result);
      return true;
    } catch (e) {
      if (!controller.signal.aborted) fail(e.message || "Request failed. Try again.");
      return false;
    } finally {
      if (jobs.get(group) === controller) jobs.delete(group);
    }
  }
  function draw(nodes, cards) {
    invalidate();
    records = graphContext(nodes, part, source, parameters());
    const valid = new Set([...records.values()].map((r) => r.key));
    labels = new Map([...labels].filter(([key]) => valid.has(key)));
    if (thread) thread.root.inert = false;
    if (!valid.size) return;
    run(
      "load",
      { action: "load", keys: [...valid] },
      (result) => {
        labels = new Map(result.labels.map((l) => [l.key, l]));
        refresh();
        const missing = [...records.values()].filter(r =>
          r.op !== "screwHole" && !cards.get(r.id)?.label && !labels.has(r.key) && !attempted.has(r.key));
        nameMissing(missing);
      },
      namingError,
    );
  }
  const lookup = n => labels.get(records?.get(n.id)?.key);
  function label(n) {
    return savedName(n, lookup);
  }
  function namingError(error) {
    console.warn("Could not load or generate construction names", error);
  }
  function nameRequest(nodes, force) {
    return {
      action: "name", nodes, force,
      neighbors: neighbors(nodes).map(({ id, op, label }) => ({ id, op, label })),
    };
  }
  function applyNames(result) {
    for (const l of result.labels) {
      if (l.name) labels.set(l.key, l);
      else labels.delete(l.key);
    }
    refresh();
  }
  async function nameMissing(list) {
    const version = generation;
    for (let i = 0; i < list.length && version === generation; i += 24) {
      const batch = list.slice(i, i + 24);
      for (const r of batch) attempted.add(r.key);
      if (!await run("name", nameRequest(batch, false), applyNames, namingError)) break;
    }
  }
  function neighbors(list) {
    const ids = new Set(list.flatMap((r) => [...r.inputs.map((i) => i.id), ...r.usedBy]));
    // Include primitives behind positioned cutting tools in the explanation.
    for (const id of ids) {
      if (ids.size >= 16) break;
      const parent = records.get(id);
      if (parent && ["translate", "rotate", "at", "mirror"].includes(parent.op))
        for (const input of parent.inputs) ids.add(input.id);
    }
    for (const r of list) ids.delete(r.id);
    return [...ids]
      .slice(0, 16)
      .map((id) => records.get(id))
      .filter(Boolean);
  }
  function show(node, root) {
    if (!node?.id) {
      cancel("ask");
      thread = null;
      selected = null;
      return;
    }
    const r = records.get(node.id);
    const context = { node: r, neighbors: neighbors([r]), units: editor.units.get() };
    const value = JSON.stringify(context);
    if (selected === r.key && thread?.root === root) {
      if (thread.value !== value || thread.generation !== generation) {
        cancel("ask");
        thread.restore(context, thread.value !== value);
        thread.value = value;
        thread.generation = generation;
      }
      return;
    }
    cancel("ask");
    selected = r.key;
    root.replaceChildren();
    const actions = document.createElement("div");
    actions.className = "node-actions";
    const edit = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Edit name";
    const field = input("Node name", 60);
    edit.append(summary, field);
    edit.ontoggle = () => {
      if (edit.open) field.value = savedName(node, lookup) ?? node.label ?? node.hole?.title ?? "";
    };
    const info = document.createElement("span");
    info.setAttribute("aria-live", "polite");
    function name(manual) {
      if (jobs.has("load") || jobs.has("name")) {
        info.textContent = "Names are still updating. Try again shortly.";
        return;
      }
      const target = records.get(namingTarget(node, lookup).id);
      attempted.add(target.key);
      info.textContent = manual === undefined ? "Naming…" : "Saving…";
      run(
        "name",
        manual === undefined ? nameRequest([target], true) : { action: "rename", key: target.key, name: manual },
        (result) => {
          applyNames(result);
          info.textContent = "";
          edit.open = false;
        },
        (error) => { info.textContent = error; },
      );
    }
    const save = () => {
      if (field.value.trim()) name(field.value.trim());
    };
    button(edit, "Save", save);
    field.onkeydown = (e) => {
      if (e.key === "Enter" && e.isTrusted) save();
    };
    button(edit, "Reset", () => name(""));
    if (!node.foldedLabels) button(edit, "✦ Regenerate", () => {
      if (labels.get(r.key)?.manual) {
        info.textContent = "Reset your custom name first.";
      } else name();
    });
    edit.append(info);
    const box = document.createElement("div");
    box.className = "node-chat";
    box.hidden = true;
    const log = document.createElement("div");
    log.setAttribute("aria-live", "polite");
    const question = input("Ask about this node…", 600);
    const suggestions = document.createElement("div");
    const submit = () => {
      if (question.value.trim()) ask(question.value.trim());
    };
    question.onkeydown = (e) => {
      if (e.key === "Enter" && e.isTrusted && !send.disabled) submit();
    };
    box.append(log, suggestions, question);
    const send = button(box, "Ask", submit);
    const regenerate = button(box, "Regenerate", () => ask(initial, true));
    const stop = button(box, "Cancel", () => {
      cancel("ask");
      busy(false);
      status("Cancelled");
    });
    const statusText = document.createElement("div");
    statusText.setAttribute("aria-live", "polite");
    box.append(statusText);
    function status(text) {
      statusText.textContent = text;
    }
    function busy(on) {
      stop.hidden = !on;
      send.disabled = regenerate.disabled = question.disabled = on;
      suggestions.inert = on;
    }
    let messages = [],
      snapshot = context;
    function paint() {
      log.replaceChildren();
      for (const turn of messages) {
        if (turn.question !== initial) {
          const q = document.createElement("strong");
          q.textContent = turn.question;
          log.append(q);
        }
        const p = document.createElement("p");
        p.textContent = turn.answer;
        log.append(p);
      }
    }
    function ask(text, force = false, lookup = false) {
      busy(true);
      status(lookup ? "Checking saved answer…" : "Thinking…");
      const history = text === initial ? [] : messages.slice(-4);
      run(
        "ask",
        { action: lookup ? "cached" : "ask", context: snapshot, question: text, history, force },
        (result) => {
          busy(false);
          if (!result.answer) {
            status("Values changed. Regenerate for the current dimensions.");
            return;
          }
          messages = [...(text === initial ? [] : messages), { question: text, answer: result.answer }];
          question.value = "";
          paint();
          status(result.cached ? "Saved answer" : "");
        },
        (error) => {
          busy(false);
          status(error + " ");
          button(statusText, "Retry", () => ask(text, force));
        },
      );
    }
    const state = (thread = {
      root,
      value,
      generation,
      open: false,
      restore(next, stale) {
        snapshot = next;
        busy(false);
        if (stale) {
          messages = [];
          paint();
          if (state.open) ask(initial, false, true);
        } else if (!messages.length) status("Select Regenerate to try again.");
      },
    });
    const explain = button(actions, "✦ Explain more", () => {
      state.open = !state.open;
      box.hidden = !state.open;
      explain.textContent = state.open ? "Close explanation" : "✦ Explain more";
      explain.setAttribute("aria-expanded", String(state.open));
      if (!state.open) {
        cancel("ask");
        busy(false);
      } else if (!messages.length) ask(initial);
    });
    explain.title = "Ask about this node without changing the design. Uses your API credits for new answers.";
    explain.setAttribute("aria-expanded", "false");
    actions.append(edit);
    for (const text of [
      node.op.startsWith("cut") ? "What does the tool remove?" : "What controls its shape?",
      "What depends on it?",
    ])
      button(suggestions, text, () => ask(text));
    root.append(actions, box);
  }
  return {
    draw,
    show,
    label,
    invalidate,
    dispose: invalidate,
  };
}
