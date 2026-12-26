// The wiring domain's lint rules. They read a harness as declared (`harnessInfo()`), found by
// its plain-data `kind` in derive's output, so nothing here solves a cable or builds geometry.
// All are warnings: a cable that flexes its connector, a plug with no room or a cable nobody
// checks is a part that may be hard to live with, not one that is broken.
//
// Imports: lint/finding.js and nothing else from lint (the registry rule). lines/read.js says
// which line a `lines` entry reads, so this and the oracle cannot disagree about it.
import { warn } from "../../lint/finding.js";
import { normalizeLines } from "../../lines/read.js";
import { isObj } from "./check.js";

const quote = JSON.stringify;
const keyText = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name));

/** The harnesses in derive's output, `[{ keys, info }]`: one under two keys is one harness. A value that cannot be read is no harness. */
function harnessesIn(d) {
  const keysOf = new Map();
  for (const [key, v] of Object.entries(d ?? {})) if (isObj(v)) keysOf.set(v, [...(keysOf.get(v) ?? []), key]);
  const out = [];
  for (const [v, keys] of keysOf) {
    try {
      const info = typeof v.harnessInfo === "function" ? v.harnessInfo() : null;
      if (info?.kind === "partforge.harness") out.push({ keys, ports: isObj(info.ports) ? info.ports : {}, runs: isObj(info.runs) ? info.runs : {} });
    } catch { /* not readable, so nothing to judge */ }
  }
  return out;
}

const pathOf = (run) => (Array.isArray(run?.path) ? run.path : []);

function flexUnanchored({ d }) {
  const out = [];
  for (const { ports, runs } of harnessesIn(d)) {
    for (const [name, run] of Object.entries(runs)) {
      const path = pathOf(run);
      path.forEach((q, i) => {
        if (typeof q?.crossing !== "string") return;
        for (const leaving of [true, false]) {
          const port = path[leaving ? i - 1 : i + 1];
          if (typeof port !== "string" || !Object.hasOwn(ports, port)) continue;
          const frame = ports[port]?.frame;
          const clip = quote(`${port}Clip`), crossing = `${q.crossing}(…)`;
          out.push(warn("flex-unanchored",
            `run "${name}" goes straight from ${leaving ? `port "${port}" into a ${q.crossing}` : `a ${q.crossing} into port "${port}"`}, so the connector takes the flexing`,
            `Hold the cable next to the connector: add a clip with a \`dir\` near the port, on the port's own frame (${frame == null ? "none: part coordinates" : `\`frame: ${quote(frame)}\``}), and route through it: \`path: [${leaving ? `${quote(port)}, ${clip}, ${crossing}, …` : `… , ${crossing}, ${clip}, ${quote(port)}`}]\`. The crossing then ends at the clip, and the cable at the plug stays still.`,
            "derive", "flex-unanchored"));
        }
      });
    }
  }
  return out;
}

function connectorNoAccess({ part, d }) {
  const out = [];
  const entries = normalizeLines(part), all = harnessesIn(d);
  for (const { keys, ports, runs } of all) {
    const used = new Set(Object.values(runs).flatMap(pathOf));
    for (const [name, port] of Object.entries(ports)) {
      const line = `access:${name}`;
      const has = port?.access != null;
      if (has && entries.some((e) => keys.includes(e.on) && e.line === line)) continue;
      // two harnesses may each have a "board": one suggested key for both would lose an entry
      const key = all.length > 1 ? `${keys[0]}${name[0].toUpperCase()}${name.slice(1)}Access` : `${name}Access`;
      const give = has ? "Add"
        : `Give the port the straight room its plug needs along \`dir\`, mm (\`access: 20\`${used.has(name) || port?.accessD != null ? "" : ", and \`accessD\`, the plug's diameter, as no run uses the port"}), and add`;
      out.push(warn("connector-no-access",
        `port "${name}" has ${has ? `${port.access} mm of access that no lines entry reads` : "no access"}, so nothing checks that its plug can be pushed on and pulled off`,
        `${give} \`lines: { ${keyText(key)}: { on: ${quote(keys[0])}, line: ${quote(line)}, hidden: true } }\` with \`verify.expect._view: { lineContacts: 0 }\`: verify then fails when a piece stands in the plug's way. For a connector nobody unplugs, leave this warning.`,
        has ? "lines" : "derive", "connector-no-access"));
    }
  }
  return out;
}

function cableUnread({ part, d }) {
  const out = [];
  const entries = normalizeLines(part), all = harnessesIn(d);
  for (const { keys, runs } of all) {
    for (const name of Object.keys(runs)) {
      if (entries.some((e) => keys.includes(e.on) && e.line === name)) continue;
      const key = all.length > 1 ? `${keys[0]}${name[0].toUpperCase()}${name.slice(1)}` : name;
      out.push(warn("cable-unread",
        `run "${name}" is read by no lines entry, so its cable is not drawn and nothing checks its bend, its twist or what it touches`,
        `Add \`lines: { ${keyText(key)}: { on: ${quote(keys[0])}${key === name ? "" : `, line: ${quote(name)}`} } }\` with \`verify.expect._view: { lineLimits: 0, lineContacts: 0 }\`, and a sweep of each joint the cable crosses.`,
        "lines", "cable-unread"));
    }
  }
  return out;
}

export const WIRING_LINT_RULES = [
  { id: "flex-unanchored", run: flexUnanchored },
  { id: "connector-no-access", run: connectorNoAccess },
  { id: "cable-unread", run: cableUnread },
];
