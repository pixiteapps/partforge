import { sectionDrawing } from "./drawing.js";
import { previewBuffers } from "./signature.js";

// Payloads only. The viewer owns GPU resources for exactly one selection.
export function previewCache(limit = 64 * 1024 * 1024) {
  const entries = new Map();
  let bytes = 0;
  function remove(id) {
    const entry = entries.get(id);
    if (entry) { bytes -= entry.size; entries.delete(id); }
    return entry;
  }
  return {
    get(id) {
      const entry = entries.get(id);
      if (entry) { entries.delete(id); entries.set(id, entry); }
      return entry?.data;
    },
    put(id, data) {
      const size = previewBuffers(data).reduce((sum, buffer) => sum + buffer.byteLength, 0);
      remove(id);
      if (size > limit) return;
      entries.set(id, { size, data });
      bytes += size;
      while (entries.size > 8 || bytes > limit) remove(entries.keys().next().value);
    },
    clear() { entries.clear(); bytes = 0; },
  };
}

let sequence = 0;
export function attachPreview(stage, panel, { beginInspection, send, onExit, onLayout, onPin, onFailure }) {
  const cache = previewCache();
  const overlay = document.createElement("div");
  overlay.className = "pf-node-preview";
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="node-orbit" aria-label="Orbit preview" tabindex="0"></div>
    <div class="node-caption"><span role="status"></span>
      <button type="button" class="node-ghost" aria-pressed="true" hidden>Ghost tool</button>
      <button type="button" class="node-pin" aria-pressed="false">
        <svg width="16" height="16" viewBox="-9 -9 18 18" aria-hidden="true"><path d="M-4 -6H4L3 0L6 3H-6L-3 0ZM0 3V8" transform="rotate(35)"/></svg>
        <span>Pin preview</span>
      </button>
    </div>
    <div class="node-actions">
      <button type="button" class="node-top">Top view</button>
      <button type="button" class="node-fit">Fit preview</button>
      <button type="button" class="node-exit">Show finished model</button>
    </div>
    <div class="node-export">Exports use the finished model</div>`;
  stage.append(overlay);
  const error = document.createElement("div");
  error.className = "node-error";
  error.setAttribute("role", "alert");
  panel.append(error);
  const surface = overlay.querySelector(".node-orbit");
  const caption = overlay.querySelector(".node-caption span");
  const pin = overlay.querySelector(".node-pin");
  function setPinned(active) {
    pin.setAttribute("aria-pressed", String(active));
    pin.querySelector("span").textContent = active ? "Unpin" : "Pin preview";
    pin.title = active ? "Follow the selected operation" : "Keep this preview while editing other nodes";
  }
  setPinned(false);
  pin.onclick = () => setPinned(onPin());
  const ghost = overlay.querySelector(".node-ghost");
  const visibility = { input: true, profile: true, screw: false };
  let ghostKind = "input", drawing;
  const setGhosts = visible => (drawing ?? session).setGhosts(visible);
  ghost.onclick = () => {
    const active = !visibility[ghostKind];
    visibility[ghostKind] = active;
    ghost.setAttribute("aria-pressed", String(active));
    setGhosts(active);
    if (ghostKind === "screw") session.fit();
  };
  const top = overlay.querySelector(".node-top");
  const fit = overlay.querySelector(".node-fit");
  let session, pending, inFlight, wanted, shown;
  top.onclick = () => (drawing ?? session).fit(true);
  fit.onclick = () => (drawing ?? session).fit();
  overlay.querySelector(".node-exit").onclick = onExit;

  function clearDrawing() {
    drawing?.dispose();
    drawing = null;
  }
  function reset() {
    clearDrawing();
    pending = wanted = shown = null;
    error.textContent = "";
    if (overlay.hidden) return;
    setPinned(false);
    session?.dispose();
    session = null;
    overlay.hidden = true;
    stage.classList.remove("pf-inspecting");
    onLayout();
  }
  function fail(message) {
    reset();
    onFailure?.();
    error.textContent = message || "Preview unavailable for this operation.";
  }
  function loading() {
    clearDrawing();
    shown = null;
    session.clear();
    caption.textContent = "Loading preview…";
    ghost.hidden = true;
    top.hidden = true;
    fit.disabled = true;
    overlay.dataset.state = "loading";
  }
  function refreshTitle() {
    if (!wanted || overlay.dataset.state === "loading") return;
    const { delivery, node } = wanted;
    const title = node.displayName ?? node.label ?? node.hole?.title ?? (node.op === "profile" ? "2D profile" : node.op);
    caption.textContent = (node.pattern ? title + " · " + node.pattern.instances.length + " instances"
      : node.copyResult ? "Copy " + node.copy + " · " + title
      : node.op === "feature" ? title : `#${node.id} · ${title}`) +
      (node.degrees != null ? " · " + node.degrees + "°" : "") +
      (delivery.frame !== "canonical" ? " · Local coordinates" : "") +
      (overlay.dataset.state === "empty" ? " · Empty result" : "");
  }
  function display(data) {
    const { name, delivery, node } = wanted;
    const native = delivery.frame !== "canonical";
    const view = shown === node.id ? drawing?.view() : null;
    clearDrawing();
    if (data.regions?.length) {
      session.clear();
      drawing = sectionDrawing(overlay, data, node.profile, view);
    }
    const visible = !!drawing || session.show(data, name, native);
    const section = !!data.overlays?.length;
    ghost.hidden = !(section || data.ghosts?.length) || !visible;
    ghost.classList.toggle("section-toggle", section);
    if (!ghost.hidden) {
      ghost.textContent = data.screw ? "Show screw" : section ? "Show profile" : node.op.startsWith("cut") ? "Ghost tool" : "Ghost input";
      if ((section ? data.overlays : data.ghosts).length > 1) ghost.textContent += "s";
      ghostKind = data.screw ? "screw" : section ? "profile" : "input";
      const active = visibility[ghostKind];
      ghost.setAttribute("aria-pressed", String(active));
      setGhosts(active);
    }
    const kind = data.regions ? "profile" : "solid";
    overlay.dataset.state = visible ? kind : "empty";
    refreshTitle();
    top.hidden = !visible || !data.regions;
    fit.disabled = !visible;
    if (visible && !drawing && (native || data.screw || section || data.instances || node.copy) && shown !== node.id) session.fit();
    shown = visible ? node.id : null;
  }
  // Workers run synchronously. While a request is running retain only the
  // latest pending click, even across an invalidation or a rapid close/reopen.
  function pump() {
    if (!pending || inFlight) return;
    inFlight = pending;
    pending = null;
    const { jobId, name, delivery, node, signature } = inFlight;
    try { send(jobId, name, delivery.at, { id: node.previewId ?? node.id, signature }); }
    catch (e) { inFlight = null; fail(e.message); }
  }
  function choose(current, node, signature) {
    if (!node?.id) return reset();
    error.textContent = "";
    try {
      if (!session) {
        overlay.hidden = false;
        stage.classList.add("pf-inspecting");
        session = beginInspection(surface);
        onLayout();
      }
      wanted = { ...current, node, signature, jobId: "graph-preview-" + ++sequence };
      pending = null;
      const saved = cache.get(node.id);
      if (saved) return display(saved);
      if (shown !== node.id) loading();
      pending = wanted;
      pump();
    } catch (e) { fail(e.message); }
  }
  function receive(data) {
    if (data.jobId !== inFlight?.jobId || data.type === "progress") return;
    const completed = inFlight;
    inFlight = null;
    if (wanted === completed) {
      if (!data.preview) fail(data.message);
      else try {
        cache.put(completed.node.id, data.preview);
        display(data.preview);
      } catch (e) { fail(e.message); }
    }
    pump();
  }
  return {
    choose, receive, refreshTitle, setPinned, active: () => !!session,
    invalidate(keepCamera, message = "Updating preview…") {
      cache.clear();
      pending = wanted = null;
      if (keepCamera && session) {
        caption.textContent = message;
        overlay.dataset.state = "updating";
      }
      else reset();
    },
    dispose() { reset(); cache.clear(); overlay.remove(); error.remove(); },
  };
}
