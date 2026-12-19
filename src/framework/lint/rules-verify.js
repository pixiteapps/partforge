// Group 4 — the verify block's own well-formedness. Each condition here currently
// throws from verify() mid-run, AFTER measure has printed and the kernel has booted,
// which is also the documented reason CLI stdout isn't pure JSON in that case.
// Catching them statically removes both the wasted boot and the stdout caveat.
import { err, warn } from "./finding.js";
import { SUBPART_METRICS, VIEW_METRICS, BOUNDS_FORM, teachableMetrics, sidesSpecError, resolveProbePath } from "../verify-metrics.js";
import { PROFILES, ORIENTATIONS } from "../oracle/dfm-profiles.js";
import { parseAssertion, bareVectorHint } from "../oracle/assert-dsl.js";
import { flexMembers } from "../oracle/flex-members.js";
import { suggest } from "../geometry/op-options.js";
import { PRINT_PROCESSES, PROCESS_IDS, printProcessFor } from "../process/registry.js";
import { SHEET_DOC_ID } from "../sheet/constants.js";

// Resolve `expect` to a plain object. The function form (p, d) => ({…}) is invoked
// once with the probe's params so per-preset topology can be linted like any other.
// Returns { expect, threw }.
//
// Exported so `lintContext` (index.js) can memoize a single call per lint pass and
// share it across every Group 4 rule below — `expect` is user-supplied code, and
// without memoization a function-form `expect` that throws only on its first call
// would fire both `verify-expect-throws` (first call) and whatever rule calls it
// next (second call succeeds), a cascading double-report.
export function resolveExpect(verify, p, d) {
  if (typeof verify?.expect !== "function") return { expect: verify?.expect, threw: null };
  try { return { expect: verify.expect(p, d), threw: null }; }
  catch (e) { return { expect: null, threw: e?.message || String(e) }; }
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isExpectation = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && "expr" in v;
const exprOf = (v) => (isExpectation(v) ? v.expr : v);

// `contacts` (must-touch pairs), `clearance` (free-fit gaps) and `held` (the
// contact graph) live under `verify.expect._view` but are pair-derived checks,
// not scalar VIEW_METRICS — mirror verify.js's own peel (evaluateCase) so they
// never hit the scalar-metric / assertion-expression checks below. Validated for
// real by `verify-bad-pair-check`.
const peelPairKeys = (metrics) => {
  const { contacts, clearance, held, ...rest } = metrics;
  return rest;
};

// `JSON.stringify` can itself throw (BigInt, circular refs) — lintPart must never
// throw, so fall back to `String` for anything that won't serialize.
const describe = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

// `suggest` calls `.toLowerCase()` on the key; guard against non-string pair names
// (a runtime `contacts`/`clearance` entry can contain anything).
const safeSuggest = (key, valid) => (typeof key === "string" ? suggest(key, valid) : null);

// `requirePair` (verify.js:41) throws before it even looks at `part.parts` when a
// pair names the same sub-part twice — a pair describes a relationship between two
// distinct sub-parts, so self-pairs are never legal.
function checkSameName(a, b, path) {
  return a === b
    ? [err("verify-bad-pair-check",
        `\`${path}\` names the same sub-part twice ("${a}")`,
        "A pair must name two different sub-parts. Change one side to the other sub-part it should be checked against, or remove the entry if it doesn't describe a real relationship.",
        path)]
    : [];
}

// Both `contacts` pairs and `clearance` keys ultimately name two sub-parts; a name
// absent from `part.parts` is what the runtime `requirePair` throws for.
function checkPairNames(a, b, names, path) {
  const out = [];
  for (const n of [a, b]) {
    if (names.includes(n)) continue;
    const hint = safeSuggest(n, names);
    out.push(err("verify-unknown-subpart",
      `\`${path}\` references "${n}", which is not a sub-part`,
      `Use one of the sub-part names (${names.join(", ")})${hint ? ` — did you mean "${hint}"?` : "."}`,
      path));
  }
  return out;
}

// Static analogue of verify.js's `pairGapChecks` contacts handling (verify.js:61-66).
function checkContacts(contacts, names, path) {
  if (contacts === undefined || contacts === null) return [];
  if (!Array.isArray(contacts)) {
    return [err("verify-bad-pair-check",
      `\`${path}\` must be an array of ["a", "b"] pairs, got ${describe(contacts)}`,
      `Set \`contacts\` to an array of two-element sub-part name pairs, e.g. \`contacts: [["lid", "body"]]\`.`,
      path)];
  }
  const out = [];
  contacts.forEach((pair, i) => {
    const pairPath = `${path}[${i}]`;
    if (!Array.isArray(pair) || pair.length !== 2) {
      out.push(err("verify-bad-pair-check",
        `\`${pairPath}\` must be an ["a", "b"] pair, got ${describe(pair)}`,
        `Each \`contacts\` entry must be a two-element array naming the two sub-parts that should touch, e.g. \`["lid", "body"]\`.`,
        pairPath));
      return;
    }
    out.push(...checkSameName(pair[0], pair[1], pairPath));
    // `requirePair` (verify.js:41) checks the same-name case first and throws
    // before ever looking at `part.parts` — so a same-name pair never reaches the
    // unknown-name check at runtime either. Skip it here too, or an unknown
    // self-paired name would double-report (once per identical position).
    if (pair[0] !== pair[1]) out.push(...checkPairNames(pair[0], pair[1], names, pairPath));
  });
  return out;
}

// Static analogue of verify.js's `pairGapChecks` clearance handling (verify.js:85-87).
// Note the separator is the multiplication sign "×" (U+00D7), not the letter x.
function checkClearance(clearance, names, path) {
  if (clearance === undefined || clearance === null || typeof clearance !== "object") return [];
  const out = [];
  for (const key of Object.keys(clearance)) {
    const pairPath = `${path}[${JSON.stringify(key)}]`;
    const pair = key.split("×").map((s) => s.trim());
    if (pair.length !== 2 || !pair[0] || !pair[1]) {
      out.push(err("verify-bad-pair-check",
        `\`${pairPath}\` key must be "a×b" (sub-part names joined by the multiplication sign ×), got ${JSON.stringify(key)}`,
        `Rename the key to \`"a×b"\` using the two sub-part names that should have a declared clearance, e.g. \`"lid×body"\`. The separator is U+00D7 (×), not the letter x.`,
        pairPath));
      continue;
    }
    out.push(...checkSameName(pair[0], pair[1], pairPath));
    // Same short-circuit as `checkContacts` above: a same-name pair never reaches
    // the unknown-name check at runtime (or here), so it can't double-report.
    if (pair[0] !== pair[1]) out.push(...checkPairNames(pair[0], pair[1], names, pairPath));
  }
  return out;
}

// Static analogue of held.js: `true`, or the name of the sub-part the graph is
// rooted at. Anything else throws at runtime, so it is an error here. A ghost
// (`exportable: false`) is never printed, so it cannot be the base either — the
// runtime would accept it and report a misleading skip.
function checkHeld(held, parts, path) {
  if (held === undefined || held === null || held === true) return [];
  const names = Object.keys(parts);
  if (typeof held === "string") {
    if (names.includes(held)) {
      if (parts[held]?.exportable !== false) return [];
      return [err("verify-bad-pair-check",
        `\`${path}\` names "${held}", which is exportable: false and never printed, so it cannot be the base`,
        "Root the contact graph at a printed sub-part, or `held: true` for the lowest one.",
        path)];
    }
    const hint = safeSuggest(held, names);
    return [err("verify-unknown-subpart",
      `\`${path}\` references "${held}", which is not a sub-part`,
      `Use \`true\` (the lowest sub-part is the base) or one of the sub-part names (${names.join(", ")})${hint ? ` — did you mean "${hint}"?` : "."}`,
      path)];
  }
  return [err("verify-bad-pair-check",
    `\`${path}\` must be true or a sub-part name, got ${describe(held)}`,
    "Set `held: true` to root the contact graph at the lowest sub-part, or `held: \"<name>\"` to root it at that sub-part.",
    path)];
}

// `clearance`'s values genuinely are assertion expressions run through the DSL
// (verify.js:96), unlike `contacts` (pair arrays with nothing to parse). Mirror
// verify.js's own normalization — a bare value or an `{ expr, hint }` wrapper,
// via `normalizeExpectation` (verify.js:91) — using the same `isExpectation` /
// `exprOf` helpers the scalar-metric loop below uses. Reported under
// `verify-bad-expr`, not `verify-bad-pair-check`: a malformed key is a pair-naming
// problem, but a malformed value is an assertion-DSL problem, same as any other
// metric's expectation.
const DSL_HINT = "Use the assertion DSL: a bare value for equality, a comparison like `>=3`, a range like `2..5`, or a componentwise vector like `<=[60,60,60]` or `[28..32,18..22,9..11]` (with `*` to skip an axis).";

function checkClearanceExprs(clearance, path) {
  if (clearance === undefined || clearance === null || typeof clearance !== "object") return [];
  const out = [];
  for (const [key, spec] of Object.entries(clearance)) {
    try { parseAssertion(exprOf(spec)); }
    catch (e) {
      out.push(err("verify-bad-expr",
        `the expectation for _view.clearance["${key}"] is not a valid assertion: ${e?.message || String(e)}`,
        DSL_HINT,
        `${path}[${JSON.stringify(key)}]`));
    }
  }
  return out;
}

// Static walk of `resolveProfile`'s (dfm-profiles.js) `base` chain, mirroring its
// exact throw conditions at every level: a string not in `PROFILES` ("unknown
// process profile"), or — recursively — a bad `base` nested inside a `base`
// object. A falsy `base` resolves to `{}` at runtime (`spec.base ? … : {}`) and
// is never reached, so it's left alone here too. `seen` records every `base`
// value already visited so a self-referential or cyclic chain (`base.base ===
// base`) cannot recurse forever — `lintPart` must always terminate. `depth` is a
// second, cheap belt-and-suspenders cap for the same reason.
function checkProcessSpec(spec, path, valid, seen, depth = 0) {
  if (depth > 50) return []; // pathological chain — bail rather than hang
  if (typeof spec === "string") {
    if (valid.includes(spec)) return [];
    // A manufacturing-process id ("laser") is not a DFM profile: sheet parts get their
    // checks from sheetPart(), and verify.process is for printing.
    if (PROCESS_IDS.includes(spec)) {
      return [err("verify-unknown-process",
        `\`${path}\` names "${spec}", which is not a known DFM profile`,
        `Laser-cut parts need no profile: build them with \`sheetPart()\` and the laser checks apply automatically (see "Sheet parts" in the authoring guide). verify.process is for 3D-printed parts — use one of: ${valid.join(", ")}.`,
        path, SHEET_DOC_ID)];
    }
    const hint = suggest(spec, valid);
    return [err("verify-unknown-process",
      `\`${path}\` names "${spec}", which is not a known DFM profile`,
      `Use one of: ${valid.join(", ")}${hint ? ` — did you mean "${hint}"?` : ""}, or pass an inline profile object such as \`{ bed: [220, 220, 250], minWall: 1.2 }\`.`,
      path)];
  }
  if (spec && typeof spec === "object") {
    if (!spec.base) return []; // no base (or a falsy one) — nothing further to resolve
    if (seen.has(spec.base)) return []; // already visited — self-referential/cyclic, stop
    seen.add(spec.base);
    return checkProcessSpec(spec.base, `${path}.base`, valid, seen, depth + 1);
  }
  // Anything else truthy (number, boolean, …) is what resolveProfile's final
  // branch throws "invalid process profile" for.
  return [err("verify-unknown-process",
    `\`${path}\` is not a valid DFM profile: ${describe(spec)}`,
    `Use one of: ${valid.join(", ")}, or an inline profile object such as \`{ bed: [220, 220, 250], minWall: 1.2 }\`.`,
    path)];
}

// One expectation's well-formedness against its registry entry: it parses, and it has the form the
// metric reads — a range for `wall`, a componentwise vector for bbox/centerOfMass/the
// sides of bounds. A bare vector gets the two legal spellings back, in its own numbers.
const VECTOR_OPS = new Set(["vle", "vge", "vrange"]);
const capitalize = (t) => t.charAt(0).toUpperCase() + t.slice(1);

function checkExpr(target, metric, spec, reg) {
  const path = `verify.expect.${target}.${metric}`;
  const expr = exprOf(spec);
  let parsed;
  try { parsed = parseAssertion(expr); }
  catch (e) {
    const bare = bareVectorHint(expr);
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} is not a valid assertion: ${e?.message || String(e)}`,
      bare ? `${capitalize(bare)}. A vector expectation is one-sided: "<=" for a limit, ">=" for a floor.` : DSL_HINT,
      path)];
  }
  const form = reg?.form;
  if (form === "range" && parsed.op !== "range") {
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} must be a range like "1.8..2.2" — the ${metric} metric needs both ends of its band`,
      `Write ${metric} as \`"<min>..<max>"\` in mm.`,
      path)];
  }
  if (form === "range" && parsed.min > parsed.max) {
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} must be a range with min <= max, got "${expr}"`,
      `Write ${metric} as \`"<min>..<max>"\` with min <= max, in mm.`,
      path)];
  }
  if (form === "vector" && parsed.op !== "vle" && parsed.op !== "vge" && parsed.op !== "vrange") {
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} must be a componentwise vector, got ${describe(expr)} — ${metric} is an [x,y,z] reading`,
      `Write ${metric} as \`"<=[x,y,z]"\`, \`">=[x,y,z]"\` or \`"[a..b,c..d,e..f]"\` (componentwise; * skips an axis).`,
      path)];
  }
  // A vector on a scalar metric (`volume: "<=[1,2,3]"`) is not a parse error, and
  // the evaluator would index a number and pass it vacuously — so it is caught here.
  if (form !== "vector" && VECTOR_OPS.has(parsed.op)) {
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} must be a single value, got ${describe(expr)} — ${metric} is one number, not an [x,y,z] reading`,
      DSL_HINT,
      path)];
  }
  if (parsed.op === "vrange" && parsed.vec.some((c) => c !== null && c[0] > c[1])) {
    return [err("verify-bad-expr",
      `the expectation for ${target}.${metric} must be a range vector with min <= max on every axis, got "${expr}"`,
      `Write each axis of ${metric} as \`<min>..<max>\` with min <= max, in mm (or \`*\` to skip it).`,
      path)];
  }
  return [];
}

export const VERIFY_RULES = [
  {
    id: "verify-expect-throws",
    run: ({ resolveExpectOnce }) => {
      const { threw } = resolveExpectOnce();
      return threw ? [err("verify-expect-throws",
        `\`verify.expect(p, d)\` threw: ${threw}`,
        "The function form of `expect` must return an expectation object for any parameter set. Guard whatever it reads, or switch to the static object form.",
        "verify.expect")] : [];
    },
  },
  {
    id: "verify-unknown-subpart",
    run: ({ part, resolveExpectOnce }) => {
      const { expect } = resolveExpectOnce();
      if (!expect || typeof expect !== "object") return [];
      const names = Object.keys(part?.parts ?? {});
      return Object.keys(expect)
        .filter((key) => key !== "_view" && key !== "_probes" && !names.includes(key))
        .map((key) => {
          const hint = suggest(key, names);
          return err("verify-unknown-subpart",
            `\`verify.expect\` targets "${key}", which is not a sub-part`,
            `Use one of the sub-part names (${names.join(", ")}), the literal \`_view\` for whole-assembly metrics, or \`_probes\` to gate a probe's value${hint ? ` — did you mean "${hint}"?` : "."}`,
            `verify.expect.${key}`);
        });
    },
  },
  {
    id: "verify-unknown-metric",
    run: ({ part, resolveExpectOnce }) => {
      const { expect } = resolveExpectOnce();
      if (!expect || typeof expect !== "object") return [];
      const names = Object.keys(part?.parts ?? {});
      const out = [];
      // `_probes` keys are probe paths (a declared probe's name, then dotted keys into its
      // value), checked against `probes` — verify throws on a name the part does not declare.
      if (isPlainObject(expect._probes)) {
        const probeNames = isPlainObject(part?.probes) ? Object.keys(part.probes) : [];
        for (const path of Object.keys(expect._probes)) {
          try { resolveProbePath(path, probeNames); continue; } catch { /* reported below */ }
          const hint = suggest(path.split(".")[0], probeNames);
          out.push(err("verify-unknown-metric",
            `"_probes.${path}" does not name a declared probe`,
            probeNames.length
              ? `A \`_probes\` key is a probe's name, then dotted keys into its value. Declared probes are: ${probeNames.join(", ")}${hint ? ` — did you mean "${hint}"?` : "."}`
              : "A `_probes` key is a probe's name, then dotted keys into its value, and this part declares no `probes`. Declare the probe first: `probes: { name: (k, p, d) => … }`.",
            `verify.expect._probes.${path}`));
        }
      }
      for (const [target, metricsRaw] of Object.entries(expect)) {
        if (target !== "_view" && !names.includes(target)) continue; // reported by verify-unknown-subpart
        if (target === "_probes") continue; // read as probe gates (above), as verify reads it
        if (!metricsRaw || typeof metricsRaw !== "object") continue;
        // contacts/clearance are pair checks, not scalar view metrics — validated
        // separately by verify-bad-pair-check, and excluded here.
        const metrics = target === "_view" ? peelPairKeys(metricsRaw) : metricsRaw;
        const registry = target === "_view" ? VIEW_METRICS : SUBPART_METRICS;
        // Legacy spellings (boundsMin/boundsMax) still pass this rule, since verify
        // still evaluates them, but are never listed or suggested: the vocabulary a
        // reader is shown is the one the docs teach.
        const valid = teachableMetrics(registry);
        for (const metric of Object.keys(metrics)) {
          if (Object.hasOwn(registry, metric)) continue;
          const hint = suggest(metric, valid);
          out.push(err("verify-unknown-metric",
            `"${metric}" is not a ${target === "_view" ? "view" : "sub-part"} metric`,
            `Valid ${target === "_view" ? "view" : "sub-part"} metrics are: ${valid.join(", ")}${hint ? ` — did you mean "${hint}"?` : "."}`,
            `verify.expect.${target}.${metric}`));
        }
      }
      return out;
    },
  },
  {
    id: "verify-bad-expr",
    run: ({ resolveExpectOnce }) => {
      const { expect } = resolveExpectOnce();
      if (!expect || typeof expect !== "object") return [];
      const out = [];
      // verify throws on a `_probes` value that is not an object of "probe.path": expr.
      if (expect._probes != null && !isPlainObject(expect._probes)) {
        out.push(err("verify-bad-expr",
          `the expectation for _probes is malformed: it must be an object of "probe.path": expr, got ${JSON.stringify(expect._probes)}`,
          "Write `_probes: { \"<probe>.<key>\": \">=0.3\" }` — a declared probe's name, then dotted keys into its value, mapped to an assertion.",
          "verify.expect._probes"));
      }
      for (const [target, metricsRaw] of Object.entries(expect)) {
        if (!metricsRaw || typeof metricsRaw !== "object") continue;
        if (target === "_probes" && !isPlainObject(metricsRaw)) continue; // reported above
        // A probe gate reads one number (any scalar assertion, never a vector) or a
        // boolean (bare true/false). Which one the probe returns is only known when it
        // runs, so verify refuses a mismatch; lint refuses a literal that is neither.
        if (target === "_probes") {
          for (const [path, specRaw] of Object.entries(metricsRaw)) out.push(...checkExpr(target, path, specRaw, {}));
          continue;
        }
        // `contacts` is pair arrays with no expression to parse, and `clearance`'s
        // values are keyed by pair name rather than metric name — both are peeled
        // from this scalar-metric loop. `clearance`'s values are still assertions
        // though, so they get their own pass (with a pair-shaped path) below.
        const metrics = target === "_view" ? peelPairKeys(metricsRaw) : metricsRaw;
        const registry = target === "_view" ? VIEW_METRICS : SUBPART_METRICS;
        for (const [metric, specRaw] of Object.entries(metrics)) {
          // A compound metric (`bounds: { min, max }`) is checked side by side, each
          // side an ordinary expectation against its own registry entry.
          // An unknown metric is verify-unknown-metric's finding; parsing its value
          // too would only add a second, vaguer error for the same key.
          if (!Object.hasOwn(registry, metric)) continue;
          const reg = registry[metric];
          if (reg.sides) {
            const bad = sidesSpecError(metric, reg, specRaw);
            if (bad) {
              out.push(err("verify-bad-expr",
                `the expectation for ${target}.${metric} is malformed: ${bad}`,
                `Write \`${BOUNDS_FORM}\` — the same { min, max } shape measure reports. Either side may be left out, and \`*\` skips an axis.`,
                `verify.expect.${target}.${metric}`));
              continue;
            }
            for (const [side, sideSpec] of Object.entries(specRaw)) {
              out.push(...checkExpr(target, `${metric}.${side}`, sideSpec, reg.sides[side]));
            }
            continue;
          }
          out.push(...checkExpr(target, metric, specRaw, reg));
        }
      }
      out.push(...checkClearanceExprs(expect?._view?.clearance, "verify.expect._view.clearance"));
      return out;
    },
  },
  {
    id: "verify-bad-pair-check",
    run: ({ part, resolveExpectOnce }) => {
      const { expect } = resolveExpectOnce();
      const view = expect?._view;
      if (!view || typeof view !== "object") return [];
      const names = Object.keys(part?.parts ?? {});
      return [
        ...checkContacts(view.contacts, names, "verify.expect._view.contacts"),
        ...checkClearance(view.clearance, names, "verify.expect._view.clearance"),
        ...checkHeld(view.held, part?.parts ?? {}, "verify.expect._view.held"),
      ];
    },
  },
  {
    id: "verify-unknown-process",
    run: ({ part }) => {
      const process = part?.verify?.process;
      // verify.js:163-164 — `profileSpec ?? part.verify?.process` then
      // `profileSpec ? resolveProfile(profileSpec) : null` — that second check is
      // truthiness, not a null/undefined check, so ANY falsy `process` (undefined,
      // null, "", 0, false) never reaches `resolveProfile` and can't throw.
      if (!process) return [];
      const valid = Object.keys(PROFILES);
      return checkProcessSpec(process, "verify.process", valid, new Set());
    },
  },
  {
    // dfm-profiles.js overhangAngleFor throws on an orientation outside
    // ORIENTATIONS — the overhang opt-in's one legal value — with the same
    // mid-run loudness as an unknown profile name, so it gets the same rule.
    id: "verify-unknown-orientation",
    run: ({ part }) => {
      const orientation = part?.verify?.orientation;
      if (orientation == null) return [];
      if (typeof orientation === "string" && ORIENTATIONS.includes(orientation)) return [];
      const hint = safeSuggest(orientation, ORIENTATIONS);
      return [err("verify-unknown-orientation",
        `\`verify.orientation\` is ${describe(orientation)}, which is not a known orientation`,
        `Use ${ORIENTATIONS.map((o) => `"${o}"`).join(", ")}${hint ? ` — did you mean "${hint}"?` : ""} (declares that \`build()\` is the print pose: Z up, bed at the lowest Z), or omit the key.`,
        "verify.orientation")];
    },
  },
  {
    // `verify.accept` lists cost ids the user accepted. verify() reads it but
    // never validates it, so a typo would be silently ignored without this rule.
    // A process that does not resolve is verify-unknown-process's finding, not ours.
    id: "verify-unknown-accept",
    run: ({ part }) => {
      const verify = part?.verify;
      if (verify?.accept == null) return [];
      if (!Array.isArray(verify.accept)) {
        return [err("verify-unknown-accept",
          `\`verify.accept\` is ${describe(verify.accept)}, not a list of cost ids`,
          "Write `accept` as an array of cost ids, e.g. `accept: [\"supports\"]`, or omit the key.",
          "verify.accept")];
      }
      // With no print process resolved, a cost can still fire (an authored expectation,
      // an inline profile with no base), so check against every print process's ids.
      const proc = printProcessFor(verify.process);
      const known = proc ? Object.keys(proc.costs) : [...new Set(PRINT_PROCESSES.flatMap((d) => Object.keys(d.costs)))];
      const out = [];
      verify.accept.forEach((id, i) => {
        if (typeof id === "string" && known.includes(id)) return;
        out.push(err("verify-unknown-accept",
          `\`verify.accept[${i}]\` is ${describe(id)}, which is not a cost ${proc ? "this process" : "any print process"} defines`,
          !proc
            ? `No print process is declared; the cost ids any print process knows are: ${known.join(", ")}.`
            : known.length
              ? `Known cost ids for this process: ${known.join(", ")}.`
              : "This process defines no acceptable costs; remove the entry.",
          `verify.accept[${i}]`));
      });
      return out;
    },
  },
  {
    // `verify.flex` names the part's flexing members by feature label (oracle/flex-root.js):
    // a list whose entries are a label, a list of labels read as one member, or a member
    // object `{ feature, labels?, deflection?, thickness? }`. verify() drops a malformed
    // entry silently, so the shape is checked here.
    id: "verify-bad-flex",
    run: ({ part }) => {
      const flex = part?.verify?.flex;
      if (flex == null) return [];
      const form = "Write `flex` as a list of flexing members, each a feature label (`\"Left arm\"`), a list of labels that make one member (`[\"Arm\", \"Arm rib\"]`), or an object `{ feature: \"Arm\", labels?: [...], deflection?: <mm of travel>, thickness?: <mm> }`.";
      if (!Array.isArray(flex)) {
        return [err("verify-bad-flex", `\`verify.flex\` is ${describe(flex)}, not a list of flexing members`, form, "verify.flex")];
      }
      const label = (l) => typeof l === "string" && l.length > 0;
      const labels = (ls) => Array.isArray(ls) && ls.length > 0 && ls.every(label);
      const num = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
      const out = [];
      flex.forEach((e, i) => {
        if (label(e) || labels(e)) return;
        const at = `verify.flex[${i}]`;
        if (!e || typeof e !== "object" || Array.isArray(e)) {
          out.push(err("verify-bad-flex", `\`${at}\` is ${describe(e)}, not a feature label, a list of them or a member object`, form, at));
          return;
        }
        if (!label(e.feature)) out.push(err("verify-bad-flex", `\`${at}.feature\` is ${describe(e.feature)}, not a feature label`, form, `${at}.feature`));
        if (e.labels !== undefined && !labels(e.labels)) out.push(err("verify-bad-flex", `\`${at}.labels\` is ${describe(e.labels)}, not a list of feature labels`, form, `${at}.labels`));
        for (const k of ["deflection", "thickness"]) {
          if (e[k] !== undefined && !num(e[k])) out.push(err("verify-bad-flex", `\`${at}.${k}\` is ${describe(e[k])}, not a positive number of mm`, form, `${at}.${k}`));
        }
        for (const k of Object.keys(e)) {
          if (!["feature", "labels", "deflection", "thickness"].includes(k)) out.push(err("verify-bad-flex", `\`${at}.${k}\` is not a flexing-member field`, form, `${at}.${k}`));
        }
      });
      return out;
    },
  },
  {
    // A flex label no build writes is a check that never runs: verify skips a member no
    // sub-part carries (it may be switched off in that case), so a typo would pass
    // silently. The geometry-free probe records every `.label()` call at the default
    // params; a label set only under other params reads as missing, hence a warning.
    id: "verify-flex-unknown-label",
    run: ({ part, probe }) => {
      const flex = part?.verify?.flex;
      if (!Array.isArray(flex) || !flex.length) return [];
      const run = probe();
      if (run.runaway || run.throws.length) return [];   // an unfinished build saw only some labels
      const seen = new Set(run.calls.filter((c) => c.op === "label")
        .map((c) => { try { return JSON.parse(c.args[0]); } catch { return null; } })
        .filter((l) => typeof l === "string"));
      const known = [...seen];
      const out = [];
      flex.forEach((e, i) => {
        const [m] = flexMembers([e]);                                  // a bad shape is verify-bad-flex's
        for (const l of m?.labels ?? []) {
          if (seen.has(l)) continue;
          const hint = safeSuggest(l, known);
          out.push(warn("verify-flex-unknown-label",
            `\`verify.flex\` names "${l}", but no build labels a feature "${l}" at the default parameters`,
            `Label the flexing member itself — \`.label("${l}")\` on the arm, apart from the body it grows from — or correct the name${hint ? ` (did you mean "${hint}"?)` : known.length ? ` (labels the build writes: ${known.slice(0, 12).map((k) => `"${k}"`).join(", ")})` : ""}. Until it matches, the root check never runs.`,
            `verify.flex[${i}]`));
        }
      });
      return out;
    },
  },
];
