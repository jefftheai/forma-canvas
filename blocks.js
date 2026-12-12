import Delta from "quill-delta";
import { fieldRange, fieldContents, caretOffset, caretAt } from "./fields.js";
import MarkdownIt from "markdown-it";
import { markdown } from "./markdown.js";

const md = new MarkdownIt({ html: false });
const escape = md.utils.escapeHtml;
md.renderer.rules.image = (tokens, i, options, env) => {
  const t = tokens[i],
    name = t.attrGet("src")?.match(/^asset:([\w-]+)$/)?.[1];
  const src = env.assets.find((a) => a.name === name)?.src;
  const caption = escape(t.content);
  return src
    ? '<img src="' +
        escape(src) +
        '" alt="' +
        caption +
        '"><span class="caption">' +
        caption +
        "</span>"
    : '<span class="placeholder">' +
        (env.busy ? "Preparing illustration" : "Image unavailable") +
        " · " +
        caption +
        "</span>";
};
md.renderer.rules.link_open = (tokens, i) =>
  '<a target="_blank" rel="noopener noreferrer" href="' +
  escape(tokens[i].attrGet("href") || "") +
  '">';

// Keep the source in Quill/Yjs. Render complex blocks outside the editable DOM,
// reserving space on their first line so selections and comments stay anchored.
export function liveBlocks(quill, assets, busy, layout, presence) {
  const host = quill.container;
  let views = [],
    frame;
  const observer = new ResizeObserver(position);
  function position() {
    for (const v of views) {
      const height = v.box.offsetHeight + 12 + "px";
      if (v.nodes[0].style.height !== height) v.nodes[0].style.height = height;
    }
    for (const v of views) v.box.style.top = v.nodes[0].offsetTop + "px";
    paintPeers();
    layout();
  }
  function remove(v) {
    observer.unobserve(v.box);
    v.box.remove();
    for (const n of v.nodes) {
      n.removeAttribute("data-source");
      n.style.removeProperty("height");
    }
  }
  function render() {
    const source = markdown(quill.getContents().ops);
    const lines = source.split("\n");

    const tokens = md.parse(source, {});
    const blocks = [];
    const blots = quill.getLines();
    for (const token of tokens) {
      if (token.level !== 0 || !token.map) continue;
      const [from, to] = token.map;
      const first = lines[from],
        callout = first.match(
          /^>\s*\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s*/i,
        );
      if (
        !callout &&
        !["table_open", "fence", "hr"].includes(token.type) &&
        !(token.type === "paragraph_open" && /!\[|\]\(|~~/.test(first))
      )
        continue;
      const group = blots.slice(from, to);
      if (!group.length) continue;
      const start = quill.getIndex(group[0]),
        end = quill.getIndex(group.at(-1)) + group.at(-1).length();

      const text = lines.slice(from, to).join("\n");
      const key = text + "|" + assets().length + busy();
      const nodes = group.map((b) => b.domNode);
      const existing = views.find(
        (v) => v.nodes[0] === nodes[0] && v.type === token.type,
      );
      if (existing) {
        for (const n of existing.nodes)
          if (!nodes.includes(n)) {
            n.removeAttribute("data-source");
            n.style.removeProperty("height");
          }
      }
      blocks.push(
        Object.assign(existing || {}, {
          start,
          end,
          nodes,
          text,
          callout,
          key,
          type: token.type,
        }),
      );
    }
    for (const v of views) if (!blocks.includes(v)) remove(v);
    views = blocks;
    for (const v of views) {
      for (const node of v.nodes)
        if (!node.hasAttribute("data-source")) node.dataset.source = "";
      if (v.rendered === v.key) continue;
      v.rendered = v.key;
      if (!v.box) {
        v.box = document.createElement("div");
        host.append(v.box);
        observer.observe(v.box);
      }
      const box = v.box;
      const active = box.contains(document.activeElement)
        ? document.activeElement
        : null;
      const field = active?.field;
      const offset = active ? caretOffset(active) : 0;
      const next = document.createElement("div");
      box.className = "md-block";
      let text = v.text;
      if (v.callout) {
        box.classList.add("callout", v.callout[1].toLowerCase());
        text = text.slice(v.callout[0].length).replace(/^> ?/gm, "");
        const label = document.createElement("strong");
        label.textContent = v.callout[1].toUpperCase();
        next.append(label);
        const body = document.createElement("span");
        body.innerHTML = md.renderInline(text, {
          assets: assets(),
          busy: busy(),
        });
        next.append(body);
        editable(v, body, { kind: "callout" });
      } else {
        next.innerHTML = md.render(text, { assets: assets(), busy: busy() });
        for (const cell of next.querySelectorAll("th,td")) {
          cell.rendered = cell.innerHTML;
          editable(v, cell, {
            kind: "cell",
            row: cell.parentElement.rowIndex,
            col: cell.cellIndex,
          });
        }
        const code = next.querySelector("pre code");
        if (code) {
          code.textContent = code.textContent.replace(/\n$/, "");
          editable(v, code, { kind: "code" });
        }
        const caption = next.querySelector(".caption");
        if (caption) editable(v, caption, { kind: "caption" });
        else if (
          v.type === "paragraph_open" &&
          !next.querySelector(".placeholder")
        )
          editable(v, next.querySelector("p"), { kind: "paragraph" });
      }
      const replacement =
        field &&
        Array.from(next.querySelectorAll("[contenteditable]")).find((n) =>
          sameField(n.field, field),
        );
      // Compare model snapshots, never the active DOM. The browser may have
      // an unfinished word, selection or IME composition in an unchanged cell.
      if (v.type === "table_open") {
        const cells = box.querySelectorAll("th,td");
        const updated = next.querySelectorAll("th,td");
        if (
          cells.length === updated.length &&
          cells.length &&
          cells[0].parentElement.cells.length ===
            updated[0].parentElement.cells.length
        ) {
          cells.forEach((cell, i) => {
            const html = updated[i].rendered;
            if (cell.rendered === html) return;
            cell.rendered = html;
            if (cell === active && v.local) return;
            if (cell.innerHTML !== html) {
              cell.innerHTML = html;
              if (cell === active) caretAt(cell, offset);
            }
          });
          continue;
        }
      } else if (
        replacement &&
        (v.local || replacement.innerHTML === active.innerHTML)
      )
        continue;
      box.replaceChildren(...next.childNodes);
      if (replacement) {
        replacement.focus({ preventScroll: true });
        caretAt(replacement, offset);
      }
    }
    position();
  }
  function paintPeers() {
    for (const el of host.querySelectorAll("[data-editor]"))
      delete el.dataset.editor;
    for (const { index, user } of presence.peers()) {
      const view = views.find((v) => index >= v.start && index < v.end);
      if (!view) continue;
      const el = fieldAt(view, index);
      if (!el) continue;
      el.dataset.editor = String(user.name || "Guest").slice(0, 40);
      el.style.setProperty("--peer", user.color);
    }
  }
  function fieldAt(view, index) {
    return Array.from(view.box.querySelectorAll("[contenteditable]")).find(
      (el) => {
        const range = rangeOf(view, el.field);
        return range && range[0] <= index && index <= range[0] + range[1];
      },
    );
  }
  function sameField(a, b) {
    return a.kind === b.kind && a.row === b.row && a.col === b.col;
  }
  function rangeOf(v, field) {
    const first = v.start;
    const raw = quill.getText(first, v.end - v.start - 1);
    const range = fieldRange(raw, field);
    if (range) return [first + range[0], range[1]];
  }
  let editing = false;
  function enableField(el) {
    el.contentEditable = editing
      ? el.field.kind === "code"
        ? "plaintext-only"
        : "true"
      : "false";
  }
  function editable(v, el, field) {
    if (!el) return;
    el.field = field;
    enableField(el);
    el.setAttribute(
      "aria-label",
      field.kind === "cell"
        ? "Row " + (field.row + 1) + ", column " + (field.col + 1)
        : field.kind,
    );
    el.onfocus = () => {
      host.dispatchEvent(
        new CustomEvent("field-focus", { detail: field.kind }),
      );
      presence.focus(rangeOf(v, field)?.[0]);
    };
    el.onblur = () => {
      if (field.kind === "cell" && el.innerHTML !== el.rendered)
        el.innerHTML = el.rendered;
      host.dispatchEvent(new CustomEvent("field-focus"));
      presence.focus();
    };
    el.onpaste = (e) => {
      e.preventDefault();
      const text = e.clipboardData.getData("text/plain");
      document.execCommand(
        "insertText",
        false,
        field.kind === "code" ? text : text.replace(/[\r\n]+/g, " "),
      );
    };
    el.ondrop = (e) => e.preventDefault();
    el.onkeydown = (e) => {
      if (e.isComposing) return;
      if (field.kind === "code") return;
      if (e.key !== "Enter" && e.key !== "Tab") return;
      if (e.key === "Tab" && field.kind !== "cell") return;
      e.preventDefault();
      const fields = Array.from(v.box.querySelectorAll("[contenteditable]"));
      const step =
        e.key === "Enter" && field.kind === "cell"
          ? el.parentElement.cells.length
          : 1;
      const neighbour =
        fields[fields.indexOf(el) + (e.shiftKey ? -step : step)];
      if (neighbour) {
        neighbour.focus();
        caretAt(neighbour, 0);
      } else if (field.kind === "cell" && e.key === "Tab" && !e.shiftKey) {
        const count = el.parentElement.cells.length;
        quill.insertText(v.end - 1, "\n|" + "   |".repeat(count), "user");
        render();
        v.box.querySelector("tbody tr:last-child td")?.focus();
      } else if (e.shiftKey && v.start > 0)
        quill.setSelection(v.start - 1, 0, "user");
      else if (!e.shiftKey) {
        if (v.end >= quill.getLength())
          quill.insertText(quill.getLength() - 1, "\n", "user");
        quill.setSelection(v.end, 0, "user");
      }
    };
    el.oninput = () => {
      const range = rangeOf(v, field);
      if (!range) return;
      const [index, length] = range;
      const next = fieldContents(el, field.kind);
      if (field.kind === "code" && index === v.end - 1) next.insert("\n");
      const old = quill.getContents(index, length);
      const patch = old.diff(next);
      if (!patch.ops.length) return;
      v.local = true;
      try {
        quill.updateContents(new Delta().retain(index).concat(patch), "user");
        render();
      } finally {
        v.local = false;
      }
    };
  }
  function indexAt(v, target) {
    const el = target.closest("[contenteditable]");
    const range = el?.field && rangeOf(v, el.field);
    if (range) return range[0] + Math.min(range[1], caretOffset(el));
    return v.start;
  }
  function enter(index, fromEnd = false) {
    const view = views.find((v) => index >= v.start && index < v.end);
    if (!view) return false;
    const fields = view.box.querySelectorAll("[contenteditable]");
    const el = fields[fromEnd ? fields.length - 1 : 0];
    if (!el) return false;
    el.focus();
    caretAt(el, fromEnd ? el.textContent.length : 0);
    return true;
  }
  function navigate(e) {
    if (
      e.shiftKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
    )
      return;
    const sel = quill.getSelection();
    if (!sel || sel.length) return;
    const [line, offset] = quill.getLine(sel.index);
    if (
      (e.key === "ArrowLeft" && offset !== 0) ||
      (e.key === "ArrowRight" && offset !== line.length() - 1)
    )
      return;
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
    if (enter(sel.index - offset + (back ? -1 : line.length()), back))
      e.preventDefault();
  }
  quill.root.addEventListener("keydown", navigate, true);
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  }

  quill.on("text-change", (_delta, _old, source) => {
    // A peer can change the length of an earlier cell or paragraph between
    // animation frames. Refresh offsets before the next local input event.
    if (
      source !== "user" &&
      host.contains(document.activeElement) &&
      document.activeElement.field
    ) {
      cancelAnimationFrame(frame);
      render();
    } else schedule();
  });
  schedule();
  return {
    schedule,
    setEditing(on) {
      editing = on;
      for (const v of views)
        for (const el of v.box.querySelectorAll("[contenteditable]"))
          enableField(el);
    },
    range(node) {
      const v = views.find((view) => view.box === node);
      return v && [v.start, v.end];
    },
    paintPeers,
    insertTable() {
      const range = quill.getSelection(true);
      const index = range.index;
      const prefix = quill.getLine(index)[1] ? "\n\n" : "\n";
      const table =
        "|   |   |   |\n|---|---|---|\n|   |   |   |\n|   |   |   |";
      quill.updateContents(
        new Delta().retain(index).insert(prefix + table + "\n\n"),
        "user",
      );
      render();
      enter(index + prefix.length);
    },
    selection() {
      const el = document.activeElement;
      const v = views.find((view) => view.box.contains(el));
      if (v) return indexAt(v, el);
    },
    format(key) {
      const el = document.activeElement;
      if (!el.field || !host.contains(el)) return false;
      if (["bold", "italic", "underline"].includes(key))
        document.execCommand(key);
      if (key === "code") {
        const selection = window.getSelection();
        if (selection.rangeCount && !selection.isCollapsed) {
          const range = selection.getRangeAt(0);
          const code = document.createElement("code");
          code.append(range.extractContents());
          range.insertNode(code);
          selection.collapseToEnd();
          el.oninput();
        }
      }
      return true;
    },
    render,
    index(node) {
      const v = views.find((v) => v.box.contains(node));
      if (v) return indexAt(v, node.nodeType === 3 ? node.parentElement : node);
    },
    rect(index) {
      const v = views.find((v) => index >= v.start && index < v.end);
      if (!v) return;
      const cell = fieldAt(v, index);
      if (cell) return cell.getBoundingClientRect();
      const rows = v.box.querySelectorAll("tr");
      let pos = v.start,
        line = 0;
      for (const n of v.nodes) {
        pos += n.textContent.length + 1;
        if (pos > index) break;
        line++;
      }
      return (rows[Math.max(0, line - 1)] || v.box).getBoundingClientRect();
    },
    destroy() {
      quill.root.removeEventListener("keydown", navigate, true);
      cancelAnimationFrame(frame);
      observer.disconnect();
    },
  };
}
