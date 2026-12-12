import Delta from "quill-delta";

// Locate the editable part of a rendered field in Quill's text. Formatting
// attributes take no space here, unlike delimiters in exported Markdown.
export function fieldRange(source, field) {
  const lines = source.split("\n");
  if (field.kind === "cell") {
    const row = field.row ? field.row + 1 : 0;
    const line = lines[row];
    if (line == null) return;
    const offset = lines
      .slice(0, row)
      .reduce((sum, s) => sum + s.length + 1, 0);
    const pipes = Array.from(line.matchAll(/(?<!\\)\|/g), (m) => m.index);
    if (!line.trimStart().startsWith("|")) pipes.unshift(-1);
    if (pipes.length <= field.col) return;
    const start = pipes[field.col] + 1;
    const value = line.slice(start, pipes[field.col + 1]);
    return [
      offset + start + value.length - value.trimStart().length,
      value.trim().length,
    ];
  }
  if (field.kind === "code") {
    const start = source.indexOf("\n") + 1;
    const end = source.lastIndexOf("\n");
    if (start && end >= start - 1) return [start, Math.max(0, end - start)];
    return;
  }
  if (field.kind === "caption") {
    const match = source.match(/!\[((?:\\.|[^\]])*)\]\(/);
    if (match) return [match.index + 2, match[1].length];
    return;
  }
  const start =
    field.kind === "callout"
      ? source.match(/^\[!\w+\]\s*/)?.[0].length || 0
      : 0;
  return [start, source.length - start];
}

export function fieldContents(el, kind) {
  const result = new Delta();
  if (kind === "code") return result.insert(el.innerText.replace(/\r/g, ""));
  function read(node, attrs) {
    if (node.nodeType === 3) {
      let value = node.data.replaceAll("\u00a0", " ");
      if (kind === "cell") value = value.replaceAll("|", "\\|");
      if (kind === "caption") value = value.replaceAll("]", "\\]");
      result.insert(value, attrs);
      return;
    }
    const key = {
      B: "bold",
      STRONG: "bold",
      EM: "italic",
      I: "italic",
      U: "underline",
      S: "strike",
      DEL: "strike",
      CODE: "code",
      A: "link",
    }[node.tagName];
    if (key)
      attrs = {
        ...attrs,
        [key]: key === "link" ? node.getAttribute("href") : true,
      };
    if (node.tagName === "BR" && node.nextSibling) result.insert(" ");
    for (const child of node.childNodes) read(child, attrs);
  }
  read(el, {});
  if (kind === "cell") {
    // Padding belongs to the table delimiters. Keep unfinished whitespace
    // local until another character makes it part of the actual value.
    const text = result.ops.map((op) => op.insert).join("");
    return result.slice(
      text.length - text.trimStart().length,
      text.trimEnd().length,
    );
  }
  return result;
}

export function caretOffset(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !el.contains(sel.focusNode)) return 0;
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(sel.focusNode, sel.focusOffset);
  return r.toString().length;
}
export function caretAt(el, index) {
  const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
    if (index <= n.length) {
      window.getSelection().collapse(n, index);
      return;
    }
    index -= n.length;
  }
  window.getSelection().collapse(el, el.childNodes.length);
}
