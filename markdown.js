import Delta from "quill-delta";
export function markdown(delta) {
  const lines = [];
  let line = "";
  const joined = new Delta();
  for (const op of delta) joined.push(op);
  for (const { insert, attributes: a = {} } of joined.ops) {
    if (typeof insert !== "string") throw Error("Unsupported document block");
    const prefix = a.header
      ? "#".repeat(Math.min(3, Math.max(1, a.header))) + " "
      : a.blockquote
        ? "> "
        : {
            bullet: "- ",
            ordered: "1. ",
            checked: "- [x] ",
            unchecked: "- [ ] ",
          }[a.list] || "";
    const wrap =
      (a.strike ? "~~" : "") +
      (a.bold ? "**" : "") +
      (a.italic ? "*" : "") +
      (a.code ? "`" : "");
    for (const [index, part] of insert.split("\n").entries()) {
      if (index) {
        lines.push(prefix + line);
        line = "";
      }
      if (part) {
        const value = wrap + part + [...wrap].reverse().join("");
        line += a.link ? "[" + value + "](" + a.link + ")" : value;
      }
    }
  }
  if (line) lines.push(line);
  return lines.join("\n");
}
