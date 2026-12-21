// The view cube's chrome: the bottom-right stack (the cube, and whatever sits
// over its bottom-right corner), and the visually-hidden per-view buttons that
// stand in for the DOM focus a canvas cannot give us. Generated, not declared —
// no part's HTML carries this, and partforge-cloud's scaffold does not either
// (the mobile-tabs.js and animation-controls.js precedent).
//
// Through 2026-09-23 this file also generated the projection toggle (#projection),
// a small bare circle laid OVER the cube's bottom-right corner — absolutely
// positioned, so the stack stayed exactly as wide as the canvas (135px, or 101
// below the rail's narrow breakpoint) and the size published below was the
// canvas's alone. There is no projection control any more: since 2026-09-24
// the projection is AUTOMATIC (Fusion 360's "Perspective with Ortho Faces") —
// a face click, on the canvas or through the keyboard buttons below, settles
// into orthographic, and rotating off the face returns to perspective (see
// viewer.js's tweenCameraTo). The view style button (view-style-controls.js)
// lives in the bottom toolbar (#viewbar); only a host with no #viewbar gets it
// in this stack, over the cube's bottom-right corner, absolutely positioned so
// the stack's published size is still the canvas's. History of the toggle's
// earlier homes (a `.pf-viewcube-pill` card below the cube, then a circle
// beside it) is in chrome.css/app.css's viewcube sections.
import { attachButtonTooltips } from "../tooltip.js";
import { runCleanupSteps } from "../teardown.js";
import { createViewcubeMode } from "./viewcube-mode.js";

// One hidden button per canonical FACE view. Edges and corners are reachable by
// pointer only — six targets is a usable keyboard surface; twenty-six is a
// tab-stop thicket.
const KEY_VIEWS = [
  ["front", "View from the front"],
  ["back", "View from the back"],
  ["left", "View from the left"],
  ["right", "View from the right"],
  ["top", "View from the top"],
  ["bottom", "View from the bottom"],
];

export function attachViewcubeControls(viewer, { stage, tooltip } = {}) {
  const stack = document.createElement("div");
  stack.className = "pf-viewcube-stack";
  stage.appendChild(stack);

  const mode = createViewcubeMode(viewer, { host: stack });

  const home = document.createElement("button");
  home.className = "pf-viewcube-home";
  home.type = "button";
  home.setAttribute("aria-label", "Home view (H)");
  home.setAttribute("aria-keyshortcuts", "H");
  home.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z"/></svg>`;
  stack.appendChild(home);
  const tip = tooltip && attachButtonTooltips(tooltip, [{ element: home }]);
  if (!tip) home.title = home.getAttribute("aria-label");
  const doc = stage.ownerDocument;
  const goHome = () => viewer.homeView(doc.defaultView.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 0.6);
  const onKey = (event) => {
    if (event.key?.toLowerCase() !== "h" || event.defaultPrevented || event.repeat || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || stack.hidden) return;
    const target = event.composedPath()[0];
    if (target.isContentEditable || target.closest?.('input, textarea, select, [role="textbox"], [contenteditable]')) return;
    // A page may embed several previews. Only the focused stage owns H then.
    if (!stage.contains(target) && doc.querySelectorAll(".pf-viewcube-stack").length !== 1) return;
    goHome();
  };
  home.addEventListener("click", goHome);
  doc.addEventListener("keydown", onKey);

  const keys = document.createElement("div");
  keys.className = "pf-viewcube-key";
  const keyButtons = KEY_VIEWS.map(([view, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.view = view;
    b.textContent = label;
    b.setAttribute("aria-label", label);
    keys.appendChild(b);
    return b;
  });
  stack.appendChild(keys);

  const keyHandlers = keyButtons.map((b) => {
    // Same user intent as clicking the face on the canvas, so the same
    // `refit` and `autoProjection` (a face view settles into orthographic) —
    // these buttons ARE the keyboard route to that click.
    const handler = () => viewer.tweenCameraTo(b.dataset.view, { duration: 0.6, refit: true, autoProjection: true });
    b.addEventListener("click", handler);
    return handler;
  });

  // Publish the stack's size on the element itself, in the data-pf-* convention
  // the shell already uses (data-pf-pane). animation-controls.js reads it to
  // decide whether the transport bar is crowded, and that decision has to come
  // out the same whether or not the stack is on screen — otherwise hiding the
  // cube un-crowds the bar, the bar un-hides the cube, and the two oscillate a
  // frame at a time (see nominalClusterRect for the full argument). A
  // display:none element measures all zeros, so the size cannot be read live;
  // it has to have been written down.
  //
  // Only ever written from a REAL measured size, so the last real values survive
  // a hide. They change only at the rail's narrow breakpoint, which leaves one
  // stale case: a breakpoint change that happens WHILE hidden leaves the
  // full-size value published. That is benign and deliberately not "fixed" — it
  // is the conservative direction (it keeps the cube hidden rather than
  // flickering it back), and the next real measurement corrects it.
  //
  // A dataset write affects no layout, so this observer cannot feed itself.
  const publishSize = () => {
    const { width, height } = stack.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    stack.dataset.pfW = String(Math.round(width));
    stack.dataset.pfH = String(Math.round(height));
  };
  const sizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(publishSize) : null;
  sizeObserver?.observe(stack);
  publishSize(); // the observer's first callback is a frame away; the reader may not be

  function setHidden(flag) {
    const next = !!flag;
    stack.hidden = next;
    // Stand the frame subscription's work down too, not just the pixels.
    mode.setHidden(next);
  }

  let detached = false;
  return {
    element: stack,
    mode,
    setHidden,
    detach() {
      if (detached) return;
      detached = true;
      runCleanupSteps([
        () => doc.removeEventListener("keydown", onKey),
        () => home.removeEventListener("click", goHome),
        () => tip?.detach(),
        () => sizeObserver?.disconnect(),
        ...keyButtons.map((b, i) => () => b.removeEventListener("click", keyHandlers[i])),
        () => mode.detach(),
        () => stack.remove(),
      ], "viewcube control cleanup failed");
    },
  };
}
