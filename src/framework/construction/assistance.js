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

export function assistance(panel, editor, refresh) {
  const { request, part, source, parameters } = editor;
  let records, cards,
    labels = new Map(),
    original = false,
    selected,
    thread,
    generation = 0;
  const toolbar = document.createElement("div");
  toolbar.className = "node-actions";
  panel.querySelector(".zoom-selection").before(toolbar);
  const nameAll = button(toolbar, "✦ Name nodes", () => name());
  nameAll.title = "Use AI to name unnamed operations in this sub-part. Uses your API credits.";
  const toggle = button(toolbar, "Show original names", () => {
    original = !original;
    toggle.textContent = original ? "Show saved names" : "Show original names";
    refresh();
  });
  const info = document.createElement("span");
  info.setAttribute("aria-live", "polite");
  toolbar.append(info);
  const jobs = new Map();
  function cancel(which) {
    jobs.get(which)?.abort();
    jobs.delete(which);
  }
  function invalidate() {
    generation++;
    for (const key of jobs.keys()) cancel(key);
    info.textContent = "";
    toolbar.inert = true;
    if (thread) thread.root.inert = true;
  }
  async function run(group, payload, accept, fail) {
    cancel(group);
    const controller = new AbortController();
    jobs.set(group, controller);
    try {
      const result = await request({ part, ...payload }, controller.signal);
      if (!controller.signal.aborted) accept(result);
    } catch (e) {
      if (!controller.signal.aborted) fail(e.message || "Request failed. Try again.");
    } finally {
      if (jobs.get(group) === controller) jobs.delete(group);
    }
  }
  function draw(nodes, projection) {
    cards = projection;
    invalidate();
    records = graphContext(nodes, part, source, parameters());
    const valid = new Set([...records.values()].map((r) => r.key));
    labels = new Map([...labels].filter(([key]) => valid.has(key)));
    nameAll.textContent = "✦ Name nodes";
    toolbar.inert = false;
    nameAll.disabled = false;
    if (thread) thread.root.inert = false;
    const keys = [...valid];
    if (!keys.length) return;
    nameAll.disabled = true;
    run(
      "load",
      { action: "load", keys },
      (result) => {
        nameAll.disabled = false;
        labels = new Map(result.labels.map((l) => [l.key, l]));
        refresh();
      },
      (error) => {
        nameAll.disabled = false;
        info.textContent = error;
      },
    );
  }
  const lookup = n => labels.get(records?.get(n.id)?.key);
  function label(n) {
    return original ? undefined : savedName(n, lookup);
  }
  function name(node, manual) {
    if (jobs.has("name")) {
      if (node) return;
      cancel("name");
      info.textContent = "Cancelled";
      nameAll.textContent = "✦ Name nodes";
      return;
    }
    if (jobs.has("load")) return;
    const list = node ? [records.get(namingTarget(node, lookup).id)] :
      [...records.values()].filter(r => !cards.get(r.id)?.foldedLabels && !labels.has(r.key));
    if (!list.length) {
      info.textContent = "All nodes named";
      return;
    }
    const version = generation;
    const save = manual !== undefined;
    nameAll.textContent = "Cancel";
    const finish = (text) => {
      info.textContent = text;
      nameAll.textContent = "✦ Name nodes";
    };
    const chunks = [];
    for (let start = 0; start < list.length; start += 24) chunks.push(list.slice(start, start + 24));
    let total = 0,
      processed = 0;
    const next = () => {
      const batch = chunks.shift();
      const start = processed + 1;
      processed += batch.length;
      info.textContent = save ? "Saving…" : "Naming " + start + "–" + processed + " of " + list.length;
      const payload = save
        ? { action: "rename", key: batch[0].key, name: manual }
        : {
            action: "name",
            nodes: batch,
            force: !!node,
            neighbors: neighbors(batch).map(({ id, op, label }) => ({ id, op, label })),
          };
      run(
        "name",
        payload,
        (result) => {
          for (const l of result.labels) {
            if (l.name) {
              labels.set(l.key, l);
              total++;
            } else labels.delete(l.key);
          }
          if (thread && node && selected === records.get(node.id).key) thread.edit.open = false;
          original = false;
          toggle.textContent = "Show original names";
          refresh();
          if (chunks.length)
            queueMicrotask(() => {
              if (version === generation) next();
            });
          else finish(save ? "Saved" : total + " named");
        },
        finish,
      );
    };
    next();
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
      if (edit.open) field.value = savedName(node, lookup) ?? node.label ?? "";
    };
    const save = () => {
      if (field.value.trim()) name(node, field.value.trim());
    };
    button(edit, "Save", save);
    field.onkeydown = (e) => {
      if (e.key === "Enter" && e.isTrusted) save();
    };
    button(edit, "Reset", () => name(node, ""));
    if (!node.foldedLabels) button(edit, "✦ Regenerate", () => {
      if (labels.get(r.key)?.manual) {
        info.textContent = "Reset your custom name first.";
      } else name(node);
    });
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
      edit,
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
    dispose() {
      invalidate();
      toolbar.remove();
    },
  };
}
