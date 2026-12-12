import { markdown } from "./markdown.js";
import * as Y from "yjs";
import Delta from "quill-delta";

// The same stored baseline must reach every editor, including after a restart.
export function initialise(item) {
  if (item.kind !== "doc" || item.state) return;
  const doc = new Y.Doc();
  const body = doc.getText("body");
  body.applyDelta(blocks(item.text));
  item.state = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}

function blocks(text) {
  const ops = [];
  let fence;
  for (const line of text.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence || marker) {
      if (!fence) fence = marker[1];
      else if (marker?.[1].startsWith(fence)) fence = null;
      ops.push({ insert: line + "\n" });
      continue;
    }
    let content = line,
      attrs;
    const prefix = line.match(/^(#{1,3}|>|- \[[ xX]\]|[-*]|\d+\.) /);
    if (prefix) {
      content = line.slice(prefix[0].length);
      const mark = prefix[1];
      if (mark.startsWith("#")) attrs = { header: mark.length };
      else if (mark === ">") attrs = { blockquote: true };
      else
        attrs = {
          list: mark.includes("[")
            ? /x/i.test(mark)
              ? "checked"
              : "unchecked"
            : /^\d/.test(mark)
              ? "ordered"
              : "bullet",
        };
    }
    for (const chunk of content.split(/(\*\*.+?\*\*|`[^`]+`|\*[^*]+\*)/)) {
      if (!chunk) continue;
      const style = chunk.match(/^\*\*.+\*\*$/)
        ? "bold"
        : chunk.match(/^\*.+\*$/)
          ? "italic"
          : chunk.match(/^`.+`$/)
            ? "code"
            : null;
      const n = style === "bold" ? 2 : 1;
      ops.push(
        style
          ? { insert: chunk.slice(n, -n), attributes: { [style]: true } }
          : { insert: chunk },
      );
    }
    ops.push({ insert: "\n", attributes: attrs });
  }
  return ops;
}

export function mergeDocument(item, update) {
  const doc = new Y.Doc();
  const body = doc.getText("body");
  Y.applyUpdate(doc, Buffer.from(item.state, "base64"));
  Y.applyUpdate(doc, Buffer.from(update, "base64"));
  if (body.length > 100000) throw Error("Document too large");
  const text = markdown(body.toDelta());
  const state = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  if (state.length > 1500000) throw Error("Document history too large");
  Object.assign(item, { text, state });
}

// Compute model edits on a private branch of the original CRDT. Merging its
// incremental updates cannot delete edits the model never saw.
export function documentStream(base, emit) {
  const branch = new Y.Doc();
  const body = branch.getText("body");
  Y.applyUpdate(branch, Buffer.from(base.state, "base64"));
  const undo = new Y.UndoManager(body, { captureTimeout: Infinity });
  const original = base.text.split("\n");
  let last = base.text;
  branch.on("update", (bytes) => emit(Buffer.from(bytes).toString("base64")));
  return {
    write(content, final = false) {
      const firstBreak = content.indexOf("\n");
      if (firstBreak < 0) return;
      const text = content.slice(firstBreak + 1).trimStart();
      const lines = text.split("\n");
      if (!final) {
        // Keep the unwritten part of an existing document on screen.
        const k = lines.length - 1;
        if (original[k]?.startsWith(lines[k])) lines[k] = original[k];
        lines.push(...original.slice(lines.length));
      }
      const next = final ? text.trimEnd() : lines.join("\n");
      if (next === last) return;
      const patch = new Delta(body.toDelta()).diff(new Delta(blocks(next)));
      if (patch.ops.length) body.applyDelta(patch.ops);
      last = next;
    },
    rollback() {
      while (undo.canUndo()) undo.undo();
    },
  };
}
