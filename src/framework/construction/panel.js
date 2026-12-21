import { attachPreview } from "./preview.js";
import "./panel.css";

let sequence = 0;

export function attachGraph(stage, { list, view, send, source, sourceFiles, request, parameters, beginInspection, editor, ready }) {
  const bar = stage.querySelector("#viewbar");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "pf-graph-button";
  toggle.title = "Construction graph";
  toggle.setAttribute("aria-label", toggle.title);
  toggle.setAttribute("aria-expanded", "false");
  toggle.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" aria-hidden="true"><rect x="2" y="3" width="6" height="6" rx="1.5"/><rect x="2" y="15" width="6" height="6" rx="1.5"/><rect x="16" y="9" width="6" height="6" rx="1.5"/><path d="M8 6h2q2 0 2 2v8q0 2-2 2H8m4-6h4"/></svg>';
  if (bar) bar.insertBefore(toggle, bar.querySelector(".pf-viewbar-divider"));
  else { toggle.className = "pf-graph-toggle"; stage.append(toggle); }

  const panel = document.createElement("section");
  panel.className = "pf-graph";
  panel.setAttribute("aria-label", toggle.title);
  panel.hidden = true;
  panel.innerHTML = `
    <div class="grip" role="separator" tabindex="0" aria-label="Graph height"></div>
    <header><strong>Construction graph</strong>
      <select aria-label="Sub-part"></select>
      <span class="count"></span>
      <button type="button" class="zoom-selection" disabled aria-label="Zoom to selection" title="Zoom to selection (Z)">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="M10 0v6m0 8v6M0 10h6m8 0h6"/></svg>
      </button>
      <button type="button" class="fit" title="Fit diagram (Shift + Z)">Fit</button>
      <button type="button" class="expand">Expand</button>
      <button type="button" class="close" aria-label="Close graph">×</button>
    </header>
    <nav class="crumbs" aria-label="Construction navigation" hidden></nav>
    <div class="workspace">
      <div class="diagram"><svg tabindex="-1" aria-label="Construction operations"></svg></div>
      <div class="inspector-grip" role="separator" aria-valuenow="58" aria-valuemin="25" aria-valuemax="78" tabindex="0" aria-label="Inspector height"></div>
      <aside hidden></aside>
      <div role="status"></div>
    </div>`;
  stage.append(panel);
  const find = s => panel.querySelector(s);
  const select = find("select"), status = find("[role=status]");
  // The host supplies the original module, including comments and imports.
  // Never reconstruct it from the evaluated part or parse it as markup.
  const workspace = find(".workspace");
  let updateSource = () => {}, showGraph = () => {};
  if (typeof source === "string") {
    const tabs = document.createElement("div");
    tabs.className = "source-tabs";
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Construction view");
    tabs.innerHTML = '<button type="button" aria-pressed="true">Graph</button><button type="button" aria-pressed="false">Code</button>';
    find("strong").replaceWith(tabs);
    const [graph, code] = tabs.children;
    const pre = document.createElement("pre");
    pre.className = "part-source";
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", "Part JavaScript, read only");
    pre.hidden = true;
    pre.textContent = source;
    panel.append(pre);
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "source-copy";
    copy.textContent = "Copy code";
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        copy.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(pre);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        copy.textContent = "Press ⌘/Ctrl+C";
      }
      setTimeout(() => { copy.textContent = "Copy code"; }, 1800);
    };
    find(".expand").before(copy);
    let requested = false, update;
    updateSource = () => {
      if (!update) return;
      const state = !pre.hidden && !status.textContent && renderer?.selection();
      update(current?.name, state?.nodes, state?.selected, state?.cards, state?.groups, state?.patterns);
    };
    const showCode = active => {
      if (active && !requested) {
        requested = true;
        import("./source-view.js").then(({ sourceView }) => {
          if (!pre.isConnected) return;
          update = sourceView(pre, source, id => {
            if (updating || status.textContent) return;
            showCode(false);
            renderer?.reveal(id);
          }, sourceFiles);
          updateSource();
        }).catch(() => { /* Keep the original text when the source cannot be parsed. */ });
      }
      graph.setAttribute("aria-pressed", String(!active));
      code.setAttribute("aria-pressed", String(active));
      panel.classList.toggle("show-source", active);
      workspace.hidden = active;
      pre.hidden = !active;
      updateSource();
      if (!active) sync();
    };
    graph.onclick = showGraph = () => showCode(false);
    code.onclick = () => showCode(true);
  }
  const narrow = matchMedia("(max-width: 720px)");
  let height = Math.min(440, Math.max(320, stage.parentElement.clientHeight*.44)), expanded = false, current, job, renderer, choices;
  const preview = attachPreview(stage, panel, {
    onPin: () => renderer.togglePin(),
    onFailure: () => renderer?.releasePin(),
    beginInspection, send, onExit: () => { renderer?.clear(); updateSource(); }, onLayout: size,
  });
  function size() {
    if (panel.hidden) return;
    const full = !preview.active() && (narrow.matches || expanded);
    panel.classList.toggle("full", full);
    stage.classList.toggle("pf-graph-docked", !panel.hidden && !full);
    const total = stage.parentElement.clientHeight;
    stage.style.setProperty("--pf-graph-height", Math.min(height, total * .7) + "px");
    find(".expand").textContent = full ? "Restore" : "Expand";
  }
  const observer = new ResizeObserver(size);
  let pending;
  function finishReveal(success = false) {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.resolve(success);
    pending = null;
  }
  function revealReady() {
    if (!pending || updating || status.textContent || !renderer) return;
    const ref = pending.ref;
    finishReveal(current?.name === ref.part && renderer.revealReference(ref));
  }
  function reveal(ref) {
    finishReveal();
    if (!toggle.isConnected || !ready() || !list().some(p => p.name === ref?.part && p.delivery?.at))
      return Promise.resolve(false);
    choices = null;
    // Populate the selector with the requested part before dispatching work.
    return new Promise(resolve => {
      pending = {ref, resolve, timer: setTimeout(finishReveal, 10000)};
      if (panel.hidden) toggle.click();
      if (workspace.hidden) showGraph();
      else sync();
      revealReady();
    });
  }
  function close() {
    finishReveal();
    panel.hidden = true;
    preview.invalidate(false);
    current = job = null;
    observer.disconnect();
    stage.classList.remove("pf-graph-docked");
    stage.style.removeProperty("--pf-graph-height");
    renderer?.dispose();
    renderer = null;
    updateSource();
    toggle.classList.remove("on");
    toggle.setAttribute("aria-expanded", "false");
  }
  let updating = false;
  function changing(message) {
    if (panel.hidden) return;
    finishReveal();
    job = null;
    updating = true;
    renderer?.invalidate();
    preview.invalidate(true, message ? "Last successful preview" : undefined);
    status.textContent = message ? "Build failed · " + message : "Updating…";
    find(".diagram").inert = true;
    updateSource();
  }
  function sync() {
    if (panel.hidden) return;
    if (!ready()) return;
    const parts = list();
    const names = JSON.stringify(parts.map(p => p.name));
    if (choices !== names) {
      choices = names;
      const old = pending?.ref.part ?? select.value;
      select.replaceChildren(...parts.map(p => new Option(p.label, p.name, false, p.name === old)));
      select.hidden = parts.length < 2;
    }
    const item = parts.find(p => p.name === select.value);
    const name = item?.name, delivery = item?.delivery;
    if (!updating && current && current.view === view() && current.name === name && current.delivery === delivery) return;
    updating = false;
    const same = current?.name === name && current?.view === view();
    current = { view: view(), name, delivery };
    job = null;
    preview.invalidate(same && !!delivery?.at);
    if (!same) { renderer?.dispose(); renderer = null; }
    status.textContent = !item ? "No visible parts" : "Reading construction…";
    updateSource();
    if (!delivery?.at) return;
    job = "graph-" + ++sequence;
    try { send(job, name, delivery.at); }
    catch (error) { fail(error.message); }
  }
  function fail(message) {
    finishReveal();
    if (renderer) {
      changing(message || "Construction unavailable for this part");
      return;
    }
    preview.invalidate(false);
    status.textContent = message || "Construction unavailable for this part";
  }
  async function receive(data) {
    if (data.jobId.startsWith("graph-preview-")) return preview.receive(data);
    if (data.jobId !== job || data.type === "progress" || current.view !== view()) return;
    if (!data.graph) return fail(data.message);
    try {
      const { createDiagram } = await import("./diagram.js");
      if (data.jobId !== job || current.view !== view()) return;
      renderer ??= createDiagram(panel, (node, signature) => {
        if (!node || (!updating && !status.textContent)) preview.choose(current, node, signature);
      }, { ...editor, source, request, parameters, part: current.name,
        setPinned:preview.setPinned, onLabels: () => { preview.refreshTitle(); updateSource(); } });
      find(".diagram").inert = false;
      status.textContent = "";
      renderer.draw(data.graph);
      revealReady();
      updateSource();
    } catch (error) {
      if (data.jobId === job) fail(error.message);
    }
  }
  toggle.onclick = () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    toggle.classList.add("on");
    toggle.setAttribute("aria-expanded", "true");
    observer.observe(stage.parentElement);
    size();
    sync();
    find(".close").focus();
  };
  find(".close").onclick = () => { close(); toggle.focus(); };
  select.onchange = () => { finishReveal(); sync(); };
  find(".fit").onclick = () => renderer?.fit();
  find(".expand").onclick = () => {
    expanded = preview.active() || !expanded;
    if (preview.active()) { renderer.clear(); updateSource(); }
    size();
  };
  const grip = find(".grip");
  const resize = h => { height = Math.max(190, Math.min(stage.parentElement.clientHeight * .7, h)); size(); };
  grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
  grip.onpointermove = e => {
    if (grip.hasPointerCapture(e.pointerId)) resize(panel.getBoundingClientRect().bottom - e.clientY);
  };
  grip.onkeydown = e => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") resize(panel.clientHeight + (e.key === "ArrowUp" ? 20 : -20));
  };
  const split = find(".inspector-grip");
  function splitAt(px) {
    const fraction = Math.max(25, Math.min(78, 100 * px / workspace.clientHeight));
    workspace.style.setProperty("--inspector-height", fraction + "%");
    split.setAttribute("aria-valuenow", String(Math.round(fraction)));
  }
  split.onpointerdown = e => split.setPointerCapture(e.pointerId);
  split.onpointermove = e => {
    if (split.hasPointerCapture(e.pointerId)) splitAt(workspace.getBoundingClientRect().bottom - e.clientY);
  };
  split.onkeydown = e => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      splitAt(find("aside").offsetHeight + (e.key === "ArrowUp" ? 20 : -20));
    }
  };
  function onKey(e) {
    if (panel.hidden || !panel.contains(e.target) || e.target.closest("input,textarea,select,[contenteditable],.node-controls,summary,[role=separator]") ||
        e.metaKey || e.ctrlKey) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      if (preview.active()) { renderer.clear(); updateSource(); find(".close").focus(); return; }
      if (renderer?.back()) return;
      close();
      toggle.focus();
    } else if (!workspace.hidden && !updating && renderer?.shortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  document.addEventListener("keydown", onKey, true);
  narrow.addEventListener("change", size);
  return { reveal, sync, receive, changing, failed: changing, refresh: () => renderer?.refresh(), dispose() {
    close();
    preview.dispose();
    document.removeEventListener("keydown", onKey, true);
    narrow.removeEventListener("change", size);
    toggle.remove();
    panel.remove();
  } };
}
