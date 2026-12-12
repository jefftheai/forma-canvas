import { liveBlocks } from "./blocks.js";
import Quill from "quill";
import Cursors from "quill-cursors";
import { QuillBinding } from "y-quill";
import * as Y from "yjs";
import {
  Awareness,
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
} from "y-protocols/awareness";

Quill.register("modules/cursors", Cursors);
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function encode(bytes) {
  let s = "";
  for (let k = 0; k < bytes.length; k += 8192)
    s += String.fromCharCode(...bytes.subarray(k, k + 8192));
  return btoa(s);
}
export function mergeState(base, update) {
  return encode(Y.mergeUpdates([decode(base), decode(update)]));
}
const choices = [
  ["Text", "header", false, "T"],
  ["Heading 1", "header", 1, "H1"],
  ["Heading 2", "header", 2, "H2"],
  ["Bullet list", "list", "bullet", "•"],
  ["Numbered list", "list", "ordered", "1."],
  ["To-do list", "list", "unchecked", "☑"],
  ["Quote", "blockquote", true, "❝"],
  ["Table", "table", true, "▦"],
];
export function mountDocument(
  root,
  item,
  { send, rename, person, comment, link, layout, assets, pointer },
) {
  const doc = new Y.Doc();
  const body = doc.getText("body");
  Y.applyUpdate(doc, decode(item.state));
  const awareness = new Awareness(doc);
  awareness.setLocalStateField("user", person());
  const paper = document.createElement("section");
  paper.className = "paper";
  paper.innerHTML =
    '<div class="format"></div><div class="sheet"><textarea rows="1" class="doc-title" maxlength="120" placeholder="Untitled document" aria-label="Document title"></textarea><div class="body"></div></div><div class="blocks" hidden></div>';
  root.append(paper);
  const title = paper.querySelector(".doc-title"),
    sheet = paper.querySelector(".sheet"),
    bar = paper.querySelector(".format"),
    menu = paper.querySelector(".blocks");
  title.value = item.name;
  title.onfocus = () => title.select();
  title.onchange = () => {
    title.value = title.value.trim() || "Untitled document";
    if (title.value !== item.name) rename(title.value);
  };
  const quill = new Quill(paper.querySelector(".body"), {
    placeholder: "Write something, or type / for blocks",
    formats: [
      "header",
      "bold",
      "italic",
      "underline",
      "strike",
      "code",
      "list",
      "blockquote",
      "link",
      "indent",
    ],
    modules: {
      toolbar: false,
      cursors: { hideDelayMs: 4500, transformOnTextChange: true },
      history: { userOnly: true },
    },
  });
  quill.root.setAttribute("aria-label", "Document content");
  const binding = new QuillBinding(body, quill, awareness);
  quill.history.clear();
  title.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      quill.setSelection(0, 0);
    }
  };
  let timer,
    inflight,
    closed = false,
    updates = [];
  const status = document.createElement("small");
  status.textContent = "Saved";
  async function flush() {
    clearTimeout(timer);
    timer = null;
    if (inflight) await inflight.catch(() => {});
    if (!updates.length) return;
    const update = Y.mergeUpdates(updates.splice(0));
    inflight = send("document", encode(update));
    try {
      await inflight;
      status.textContent = updates.length ? "Saving…" : "Saved";
    } catch (e) {
      status.textContent = "Unsaved";
      updates.unshift(update);
    } finally {
      inflight = null;
      if (updates.length && !closed)
        timer = setTimeout(flush, status.textContent === "Unsaved" ? 2500 : 30);
    }
  }
  doc.on("update", (update, origin) => {
    if (origin === "remote") return;
    updates.push(update);
    status.textContent = "Saving…";
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, 65);
  });
  let presenceRetry,
    revision = 0;
  function publishPresence() {
    clearTimeout(presenceRetry);
    const current = ++revision;
    const update = encode(encodeAwarenessUpdate(awareness, [doc.clientID]));
    function attempt(retries) {
      send("awareness", update).catch(() => {
        if (!closed && revision === current && retries)
          presenceRetry = setTimeout(
            () => attempt(retries - 1),
            350 * (4 - retries),
          );
      });
    }
    attempt(3);
  }
  awareness.on("update", ({ added, updated, removed }, origin) => {
    if (closed) return;
    if (origin === "remote") {
      // A late joiner has not seen our current cell yet.
      if (added.length && awareness.getLocalState()?.field) publishPresence();
      return;
    }
    if ([...added, ...updated, ...removed].includes(doc.clientID))
      publishPresence();
  });
  publishPresence();
  const makeButton = (parent, label, caption, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.textContent = caption;
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = fn;
    parent.append(b);
    return b;
  };
  function format(key, value) {
    if (blocks.format(key)) return;
    const f = quill.getFormat();
    quill.format(key, f[key] === value ? false : value, "user");
    quill.focus();
  }
  const commands = [
    ...choices.slice(1, 3),
    ["Bold", "bold", true, "B"],
    ["Italic", "italic", true, "I"],
    ["Underline", "underline", true, "U"],
    ["Inline code", "code", true, "<>"],
    ...choices.slice(3, -1),
  ];
  const buttons = commands.map(([label, key, value, caption]) =>
    makeButton(bar, label, caption, () => format(key, value)),
  );
  const icons = [
    "heading-1",
    "heading-2",
    "bold",
    "italic",
    "underline",
    "code",
    "list",
    "list-ordered",
    "list-checks",
    "quote",
  ];
  buttons.forEach(
    (b, k) =>
      (b.innerHTML = `<svg aria-hidden="true"><use href="/icons.svg#${icons[k]}"/></svg>`),
  );
  const tableButton = makeButton(bar, "Insert table", "", () =>
    blocks.insertTable(),
  );
  tableButton.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M10 10v10"/></svg>';
  quill.container.addEventListener("field-focus", ({ detail: kind }) => {
    tableButton.disabled = !!kind;
    commands.forEach(([, key], i) => {
      buttons[i].disabled =
        !!kind &&
        (kind === "code" ||
          kind === "caption" ||
          !["bold", "italic", "code"].includes(key));
      buttons[i].classList.remove("current");
    });
  });
  makeButton(bar, "Comment on selection", "Comment", () =>
    comment(blocks.selection() ?? quill.getSelection(true).index),
  );
  bar.append(status);
  let slash = -1,
    active = 0;
  function choose(index) {
    const [, key, value] = choices[index];
    menu.hidden = true;
    if (slash < 0) return;
    quill.deleteText(slash, 1, "user");
    quill.setSelection(slash, 0, "silent");
    if (key === "table") blocks.insertTable();
    else quill.format(key, value, "user");
    slash = -1;
  }
  choices.forEach(([label, , , glyph], index) =>
    makeButton(menu, label, glyph + "   " + label, () => choose(index)),
  );
  function mark() {
    [...menu.children].forEach((b, k) =>
      b.classList.toggle("current", active === k),
    );
  }
  quill.root.addEventListener(
    "keydown",
    (e) => {
      if (menu.hidden) return;
      if (!["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(e.key)) {
        menu.hidden = true;
        return;
      }
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.key === "Escape") menu.hidden = true;
      else if (e.key === "Enter") choose(active);
      else {
        active =
          (active + (e.key === "ArrowUp" ? -1 : 1) + choices.length) %
          choices.length;
        mark();
      }
    },
    true,
  );
  const blocks = liveBlocks(quill, assets, () => !!root.item.progress, layout, {
    focus(index) {
      if (!closed)
        awareness.setLocalStateField(
          "field",
          index == null ? null : anchor(index),
        );
    },
    *peers() {
      for (const [id, state] of awareness.getStates()) {
        if (
          id !== doc.clientID &&
          typeof state.field === "string" &&
          state.user
        )
          yield { index: resolve(state.field), user: state.user };
      }
    },
  });
  awareness.on("change", blocks.paintPeers);
  const agent = pointer();

  agent.classList.add("writing");
  agent.hidden = true;
  quill.container.append(agent);
  let streaming = false,
    follow = true,
    lastRun,
    animation,
    destination,
    insertion,
    paint;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function scroll() {
    const distance = destination - sheet.scrollTop;
    if (!follow || closed || Math.abs(distance) < 1) return;
    const before = sheet.scrollTop;
    sheet.scrollTop += reduced.matches
      ? distance
      : Math.sign(distance) * Math.ceil(Math.abs(distance) * 0.18);
    if (before !== sheet.scrollTop) animation = requestAnimationFrame(scroll);
  }
  function showAgent() {
    if (closed || !root.item.progress || insertion == null) return;
    const { left, top } = coords(insertion);
    const scale = paper.getBoundingClientRect().width / paper.offsetWidth;
    const editor = quill.container.getBoundingClientRect(),
      box = paper.getBoundingClientRect();
    agent.hidden = false;
    agent.style.transform =
      "translate(" +
      Math.min(
        quill.container.clientWidth - 4,
        left - (editor.left - box.left) / scale,
      ) +
      "px," +
      (top - (editor.top - box.top) / scale) +
      "px)";
    if (
      follow &&
      !quill.hasFocus() &&
      (top > paper.clientHeight - 100 || top < 60)
    ) {
      destination = sheet.scrollTop + top - paper.clientHeight * 0.65;
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(scroll);
    }
  }
  sheet.addEventListener("wheel", () => (follow = false), { passive: true });
  sheet.addEventListener("pointerdown", () => (follow = false));
  quill.on("text-change", (delta, old, source) => {
    if (streaming) {
      let index = 0;
      for (const op of delta.ops) {
        index += op.retain || op.insert?.length || 0;
        if (op.insert || op.delete) insertion = index;
      }
      cancelAnimationFrame(paint);
      paint = requestAnimationFrame(showAgent);
    }
    layout();
    if (source !== "user" || !delta.ops.some((op) => op.insert === "/")) return;
    requestAnimationFrame(() => {
      const range = quill.getSelection();
      if (!range || quill.getText(range.index - 1, 1) !== "/") return;
      slash = range.index - 1;
      active = 0;
      mark();
      const { top, left } = coords(slash);
      menu.hidden = false;
      menu.style.top =
        Math.max(
          50,
          Math.min(top + 28, paper.clientHeight - menu.offsetHeight - 12),
        ) + "px";
      menu.style.left =
        Math.min(left, paper.clientWidth - menu.offsetWidth - 12) + "px";
    });
  });
  quill.on("selection-change", (range) => {
    if (!range) {
      menu.hidden = true;
      return;
    }
    const f = quill.getFormat(range);
    commands.forEach(([, key, value], k) =>
      buttons[k].classList.toggle("current", f[key] === value),
    );
  });
  quill.root.addEventListener("click", (e) => {
    const sel = window.getSelection();
    if (!sel?.isCollapsed) return;
    const idx = quill.getSelection()?.index;
    if (idx == null) return;
    for (const match of quill.getText().matchAll(/\[\[([^\]\n]+)\]\]/g)) {
      if (idx > match.index && idx < match.index + match[0].length) {
        link(match[1]);
        break;
      }
    }
  });
  function coords(index) {
    const preview = blocks.rect(index);
    if (preview) {
      const box = paper.getBoundingClientRect(),
        scale = box.width / paper.offsetWidth;
      return {
        top: (preview.top - box.top) / scale,
        left: (preview.right - box.left) / scale - 12,
      };
    }
    const rect = quill.getBounds(Math.min(index, quill.getLength() - 1), 0);
    const box = paper.getBoundingClientRect(),
      editor = quill.container.getBoundingClientRect(),
      scale = box.width / paper.offsetWidth;
    return {
      top: (editor.top - box.top + (rect?.top || 0)) / scale,
      left: (editor.left - box.left + (rect?.left || 0)) / scale,
    };
  }
  sheet.addEventListener("scroll", () => {
    menu.hidden = true;
    layout();
  });
  const observer = new ResizeObserver(layout);
  observer.observe(paper);
  observer.observe(quill.root);
  function anchor(index) {
    return encode(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(body, index),
      ),
    );
  }
  function resolve(value) {
    try {
      return (
        Y.createAbsolutePositionFromRelativePosition(
          Y.decodeRelativePosition(decode(value)),
          doc,
        )?.index ?? 0
      );
    } catch {
      return 0;
    }
  }
  function anchorAt(x, y) {
    const pos = document.caretPositionFromPoint?.(x, y);
    const range = document.caretRangeFromPoint?.(x, y);
    const node = pos?.offsetNode || range?.startContainer;
    const index = node && blocks.index(node);
    if (index != null) return anchor(index);
    if (!node || !quill.root.contains(node)) return anchor(0);
    const blot = Quill.find(node, true);
    return anchor(
      Math.min(
        body.length,
        quill.getIndex(blot) +
          (node.nodeType === 3 ? (pos?.offset ?? range.startOffset) : 0),
      ),
    );
  }
  return {
    anchor,
    anchorAt,
    coords,
    resolve,
    flush,
    illustrate() {
      const placeholder = quill.container.querySelector(".placeholder");
      if (!placeholder) return;
      agent.hidden = false;
      agent.classList.add("drawing");
      agent.querySelector("span").textContent = "Codex · Drawing";
      agent.style.transform =
        "translate(12px," + placeholder.closest(".md-block").offsetTop + "px)";
    },
    sync() {
      if (!root.item.progress) {
        agent.hidden = true;
        follow = false;
        insertion = null;
        agent.classList.remove("drawing");
        agent.querySelector("span").textContent = "Codex";
      }
      blocks.schedule();
    },
    refresh() {
      quill.getModule("cursors").update();
    },
    focus() {
      title.focus({ preventScroll: true });
    },
    edit() {
      quill.focus({ preventScroll: true });
    },
    update(state, agent = false) {
      if (agent && root.item.progress?.started !== lastRun) {
        lastRun = root.item.progress?.started;
        follow = true;
      }
      streaming = agent;
      try {
        Y.applyUpdate(doc, decode(state), "remote");
      } finally {
        streaming = false;
      }
    },
    presence(state) {
      applyAwarenessUpdate(awareness, decode(state), "remote");
    },
    rename(name) {
      if (document.activeElement !== title) title.value = name;
    },
    changeUser() {
      awareness.setLocalStateField("user", person());
    },
    destroy() {
      clearTimeout(timer);
      flush();
      awareness.setLocalState(null);
      closed = true;
      blocks.destroy();
      cancelAnimationFrame(animation);
      cancelAnimationFrame(paint);
      observer.disconnect();
      binding.destroy();
      awareness.destroy();
      doc.destroy();
    },
  };
}
