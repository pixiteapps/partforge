// src/framework/view-looks.js
// Which look (view style) each view tab opens in. The first rule that applies wins:
//   1. the person's own pick on that tab
//   2. the tab's `style`
//   3. a tab keyed exactly `print`, when it is not the main tab: print-bed
//   4. the main tab: cad; any other tab: whatever the main tab is showing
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

export function createViewLooks(part, { viewerState = null, stored = null, force = null } = {}) {
  const mainView = resolveDefaultView(part) ?? "";
  const partScene = resolveEnvironmentId(part?.meta?.environment).id;

  const settled = new Map(); // view → picked id
  const hostSet = new Map(); // view → { mode?, environment? }
  let pending = null; // { view, id }: a pick whose look is still loading
  let forced = null;

  // With no `part.views` every view is the main one.
  const tabOf = (view) => (mainView === "" ? "" : view);
  const pendingOn = (tab) => pending?.view === tab;
  const pickOn = (tab) => (pendingOn(tab) ? pending.id : settled.get(tab));
  // A pending pick hides the tab's host-set values; committing it deletes them, so a
  // cancelled one gives the tab back the look it had.
  const hostOn = (tab) => (pendingOn(tab) ? {} : hostSet.get(tab) ?? {});
  const styleOn = (tab) => {
    const style = part?.views?.[tab]?.style;
    return isStyle(style) ? style : undefined;
  };
  // Rules 1 to 3; undefined when the tab has nothing of its own.
  const ownStyle = (tab) =>
    pickOn(tab) ?? styleOn(tab) ?? (tab === PRINT_VIEW && tab !== mainView ? "print-bed" : undefined);

  const look = (mode, scene) => {
    const environment = scene ?? partScene;
    return { style: styleFor(mode, environment), mode, environment, named: scene !== undefined };
  };

  function lookOf(view) {
    if (forced) return look(modeOf(forced), sceneOf(forced));
    const tab = tabOf(view);
    const host = hostOn(tab);
    const own = ownStyle(tab);
    if (own === undefined && tab !== mainView) {
      const main = lookOf(mainView);
      const scene = host.mode ? hostOn(mainView).environment : main.named ? main.environment : undefined;
      return look(host.mode ?? main.mode, host.environment ?? scene);
    }
    const id = own ?? "cad";
    return look(host.mode ?? modeOf(id), host.environment ?? (host.mode ? undefined : sceneOf(id)));
  }

  function setHost(view, { mode, environment } = {}) {
    const tab = tabOf(view);
    if (pendingOn(tab)) pending = null;
    const next = { ...hostSet.get(tab) };
    if (MODES.includes(mode)) next.mode = mode;
    if (isScene(environment)) next.environment = environment;
    hostSet.set(tab, next);
  }

  function setMainPick(id) {
    if (id !== null && !isPick(id)) return;
    if (pendingOn(mainView)) pending = null;
    hostSet.delete(mainView);
    if (id === null) settled.delete(mainView);
    else settled.set(mainView, id);
  }

  const setForce = (id) => { forced = isStyle(id) ? id : null; };

  // A mode and scene saved without per-tab picks are a pick on the main tab. A scene
  // beside CAD, Cel or no mode at all is not on screen, so it is kept as the host's:
  // the one an unnamed realistic switch uses. With no mode it is nobody's choice of
  // look, so it must not replace a scene the main tab's `style` names.
  function seedMain({ mode, environment }) {
    if (mode === "realistic") setMainPick(sceneOf(environment) ?? UNNAMED_SCENE);
    else {
      if (mode === "cad" || mode === "cel") setMainPick(mode);
      if (!isScene(ownStyle(mainView))) setHost(mainView, { environment });
    }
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
    lookOf,
    // The scene for the agent's realistic captures, the same whichever tab is open. A
    // pending pick does not count: its scene may yet fail to load.
    captureEnvironment: () => sceneOf(settled.get(mainView)) ?? partScene,
    // What an edit's remount carries: picks only, a pending one included.
    picks: () => Object.fromEntries(pending ? [...settled, [pending.view, pending.id]] : settled),
    beginPick(view, id) {
      if (isPick(id)) pending = { view: tabOf(view), id };
    },
    commitPick() {
      if (!pending) return;
      settled.set(pending.view, pending.id);
      hostSet.delete(pending.view);
      pending = null;
    },
    cancelPick() { pending = null; },
    setMainPick,
    setForce,
    setHost,
  };
}
