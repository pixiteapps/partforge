import { tokenizer } from "acorn";

function tokenClass({ type, value }, next) {
  const label = type.label;
  if (["num", "true", "false", "null"].includes(label)) return "literal";
  if (["string", "regexp", "template", "`"].includes(label)) return "string";
  if (type.keyword || label === "=>" || label === "${") return "keyword";
  if (label === "name") {
    if (next === ":") return "property";
    if (["let", "async", "await", "of", "from", "as"].includes(value)) return "keyword";
    if (next === "(") return "call";
  }
}

// Slice the original text by source offsets. Even escapes, line endings and
// markup inside comments must copy verbatim and never become HTML.
export function highlightSource(pre, source) {
  const fragment = document.createDocumentFragment();
  const calls = new Map();
  let line, cursor = 0, number = 0;
  function newLine() {
    line = document.createElement("span");
    line.className = "source-line";
    line.dataset.line = String(++number);
    fragment.append(line);
  }
  newLine();
  function write(text, kind, start) {
    for (const chunk of text.split(/(\r\n|[\n\r])/)) {
      if (!chunk) continue;
      if (/^[\r\n]/.test(chunk)) {
        fragment.append(chunk);
        newLine();
      } else if (!kind) line.append(chunk);
      else {
        const span = document.createElement("span");
        span.className = "js-" + kind;
        span.textContent = chunk;
        line.append(span);
        if (kind === "call") calls.set(start, span);
      }
    }
  }
  function paint(kind, start, end) {
    if (!kind || start === end) return;
    if (start > cursor) write(source.slice(cursor, start));
    write(source.slice(start, end), kind, start);
    cursor = end;
  }
  const tokens = tokenizer(source, {
    ecmaVersion: "latest", sourceType: "module",
    onComment: (_block, _text, start, end) => paint("comment", start, end),
  });
  for (const token of tokens) {
    let end = token.end;
    if (token.type.label === "name") while (/\s/.test(source[end])) end++;
    const next = source[end];
    paint(tokenClass(token, next), token.start, token.end);
  }
  write(source.slice(cursor));
  pre.replaceChildren(fragment);
  return calls;
}
