// src/framework/view-looks.js
// Which look (view style) each view tab opens in. The first rule that applies wins:
//   1. the person's own pick on that tab
//   2. the tab's `style`
//   3. a tab keyed exactly `print`: print-bed
//   4. the main tab: cad; any other tab: whatever the main tab is showing
// The main tab here is resolveMainLookView's: the default view, but never `print`.
// Over those sit a host's `setHost` values for the tab, then a forced look. Neither
// is a pick, so neither is ever carried. meta.environment is only the scene for a
// realistic mode nobody named a scene for; it never opens a tab in a scene.
//
// Pure: no DOM, no three — lint imports it.
import { STYLES, styleFor } from "./view-style-state.js";
import { resolveDefaultView } from "./default-view.js";
import { ENVIRONMENTS } from "./materials/environments.js";
import { resolveEnvironmentId } from "./materials/resolve.js";

export const VIEW_STYLE_IDS = STYLES.map(({ id }) => id);
// Realistic mode with no scene named. A pick only: never valid as a view's `style`.
export const UNNAMED_SCENE = "realistic";

const PRINT_VIEW = "print";
const MODES = ["cad", "cel", "realistic"];

const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isStyle = (id) => VIEW_STYLE_IDS.includes(id);
const isScene = (id) => typeof id === "string" && Object.hasOwn(ENVIRONMENTS, id);
const isPick = (id) => isStyle(id) || id === UNNAMED_SCENE;
const modeOf = (id) => (id === "cad" || id === "cel" ? id : "realistic");
const sceneOf = (id) => (isScene(id) ? id : undefined);

// The tab that leads the looks: the one plain tabs follow, and a remembered style lands
// on. It is the default view, except that `print` never leads: a part that opens on its
// print layout still shows it on the bed, with its other tabs off it. "" is the key for a
// part with no views; null means `print` is the only tab, so nothing leads. A host that
// writes `viewStyles` itself must use this, not resolveDefaultView.
export function resolveMainLookView(part) {
  const view = resolveDefaultView(part);
  if (view !== PRINT_VIEW) return view ?? "";
  const { [PRINT_VIEW]: _print, ...views } = part.views;
  return resolveDefaultView({ ...part, views });
}

export function createViewLooks(part, { viewerState = null, stored = null, force = null } = {}) {
  const mainView = resolveMainLookView(part);
  const partScene = resolveEnvironmentId(part?.meta?.environment).id;

  const settled = new Map(); // view → picked id
  const hostSet = new Map(); // view → { mode?, environment?, kept? }
  // view → picked id whose look has not been on screen yet. One tab's stays here while
  // another tab is open, until its own look lands or fails.
  const pending = new Map();
  let forced = null;

  // With no `part.views` every view is the main one.
  const tabOf = (view) => (mainView === "" ? "" : view);
  const pickOn = (tab) => pending.get(tab) ?? settled.get(tab);
  // A pending pick hides the tab's host-set values; committing it deletes them, so a
  // cancelled one gives the tab back the look it had.
  const hostOn = (tab) => (pending.has(tab) ? {} : hostSet.get(tab) ?? {});
  const styleOn = (tab) => {
    const style = part?.views?.[tab]?.style;
    return isStyle(style) ? style : undefined;
  };
  // Rules 1 to 3; undefined when the tab has nothing of its own.
  const ownStyle = (tab) =>
    pickOn(tab) ?? styleOn(tab) ?? (tab === PRINT_VIEW ? "print-bed" : undefined);

  const look = (mode, scene) => {
    const environment = scene ?? partScene;
    return { style: styleFor(mode, environment), mode, environment, named: scene !== undefined };
  };

  // A tab's look with no force over it.
  function tabLook(tab) {
    const host = hostOn(tab);
    const own = ownStyle(tab);
    if (own === undefined && tab !== mainView) {
      const main = tabLook(mainView);
      const scene = host.mode ? hostOn(mainView).environment : main.named ? main.environment : undefined;
      return look(host.mode ?? main.mode, host.environment ?? host.kept ?? scene);
    }
    const id = own ?? "cad";
    return look(host.mode ?? modeOf(id), host.environment ?? (host.mode ? host.kept : sceneOf(id)));
  }

  const lookOf = (view) => (forced ? look(modeOf(forced), sceneOf(forced)) : tabLook(tabOf(view)));

  // Returns an undo, for a switch that then fails: it puts the tab's values back
  // unless something has replaced them since.
  function setHost(view, { mode, environment } = {}) {
    const tab = tabOf(view);
    const now = tabLook(tab);
    const before = hostSet.get(tab);
    const next = { ...before };
    if (MODES.includes(mode)) {
      next.mode = mode;
      // Realistic on a tab already realistic keeps the scene it has, until the next
      // mode: the host never named that scene.
      next.kept = mode === "realistic" && now.mode === "realistic" && now.named ? now.environment : undefined;
    }
    if (isScene(environment)) next.environment = environment;
    pending.delete(tab);
    hostSet.set(tab, next);
    return () => {
      if (hostSet.get(tab) !== next) return;
      if (before) hostSet.set(tab, before);
      else hostSet.delete(tab);
    };
  }

  function setMainPick(id) {
    if (mainView === null || (id !== null && !isPick(id))) return;
    pending.delete(mainView);
    hostSet.delete(mainView);
    if (id === null) settled.delete(mainView);
    else settled.set(mainView, id);
  }

  // A forced look drops every unconfirmed pick, and refuses new ones (beginPick).
  function setForce(id) {
    forced = isStyle(id) ? id : null;
    if (forced) pending.clear();
  }

  // A mode and scene saved without per-tab picks are a pick on the main tab. A scene
  // beside CAD or Cel is not on screen, so it is kept as the host's: the one an
  // unnamed realistic switch uses. So is a scene with no mode beside it, except where
  // the main tab's `style` names a scene: nobody chose to replace that one.
  function seedMain({ mode, environment }) {
    if (mode === "realistic") {
      setMainPick(sceneOf(environment) ?? UNNAMED_SCENE);
      return;
    }
    if (mode === "cad" || mode === "cel") setMainPick(mode);
    else if (isScene(ownStyle(mainView))) return;
    setHost(mainView, { environment });
  }

  if (isPlainObject(viewerState?.viewStyles)) {
    for (const [view, id] of Object.entries(viewerState.viewStyles)) {
      const exists = mainView === "" ? view === "" : Object.hasOwn(part.views, view);
      if (exists && isPick(id)) settled.set(view, id);
    }
  } else if (viewerState?.renderMode != null) {
    seedMain({ mode: viewerState.renderMode, environment: viewerState.environment });
  } else {
    seedMain({ mode: stored?.mode, environment: viewerState?.environment ?? stored?.environment });
  }
  setForce(force);

  return {
    mainView,
    tabOf, // the key a view's picks are kept under
    lookOf,
    // The scene for the agent's realistic captures, the same whichever tab is open. A
    // pending pick does not count: its scene may yet fail to load.
    captureEnvironment: () => sceneOf(settled.get(mainView)) ?? partScene,
    // What an edit's remount carries: picks only, a pending one included.
    picks: () => Object.fromEntries([...settled, ...pending]),
    unconfirmedPick: (view) => pending.get(tabOf(view)) ?? null,
    // False, with nothing begun, for an unknown id or under a forced look.
    beginPick(view, id) {
      if (forced || !isPick(id)) return false;
      pending.set(tabOf(view), id);
      return true;
    },
    // The pick's look is on screen. False when the tab has no unconfirmed pick.
    commitPick(view) {
      const tab = tabOf(view);
      if (!pending.has(tab)) return false;
      settled.set(tab, pending.get(tab));
      pending.delete(tab);
      hostSet.delete(tab);
      return true;
    },
    cancelPick(view) { pending.delete(tabOf(view)); },
    setMainPick,
    setForce,
    setHost,
  };
}
