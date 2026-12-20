// The author helper can run in a different bundle from the worker. Only
// instrumentation proxies answer this symbol. Nothing is written to a Solid.
export const patternHook = Symbol.for("partforge.recordPattern");
