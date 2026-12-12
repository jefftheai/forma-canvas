import { mountDocument, mergeState } from "/rich.js";
let focused, composing, layoutFrame;
const $ = (s) => document.querySelector(s),
  main = $("main"),
  dialog = $("dialog");
const escape = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const icon = (n) =>
  `<svg aria-hidden="true"><use href="/icons.svg#${n}"/></svg>`;
const button = (id, n, label, show = false) =>
  `<button id="${id}" title="${label}" aria-label="${label}">${icon(n)}${show ? label : ""}</button>`;
const logo = `<a href="#" class="logo"><svg viewBox="0 0 36 36"><path fill="#c6b5ff" d="M1 30 13 6h9L10 30z"/><path fill="#a388fc" d="M13 30 25 6h9L22 30z"/><path fill="#e1d8ff" d="M9 14h21l-4 8H5z"/></svg>Forma</a>`;
const projects = new Map(),
  session = crypto.randomUUID();
let user = localStorage.userName || "Guest " + session.slice(0, 4),
  p,
  selected,
  mode = "select",
  camera,
  drag,
  space = false,
  toastTimer,
  homeRepo = "",
  query = "",
  list = false;
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").hidden = true), 5500);
}
async function api(action, data = {}) {
  const res = await fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: p?.id, action, ...data }),
    keepalive: action === "document" && data.update.length < 50000,
  });
  if (!res.ok) {
    const error = await res.text();
    if (!["cursor", "awareness"].includes(action)) toast(error);
    throw Error(error);
  }
  const result = await res.json();
  if (result.id && !projects.has(result.id)) projects.set(result.id, result);
  return result;
}
const notices = document.createElement("section");
notices.id = "undo-notices";
notices.setAttribute("aria-label", "Recent deletions");
document.body.append(notices);
async function removeItem(item, verb = "deleted") {
  const id = p.id;
  const el = document.getElementById(item.id);
  if (!el || el.hidden) return;
  el.hidden = true;
  let receipt;
  try {
    receipt = await api("remove", { id, key: item.id });
  } catch (error) {
    el.hidden = false;
    if (error instanceof TypeError)
      toast("Connection lost. Check whether the item was removed.");
    return;
  }
  const { undo, duration } = receipt;
  if (!undo) return;
  const notice = document.createElement("div");
  notice.innerHTML =
    '<span role="status"></span><time aria-hidden="true"></time><button>Undo</button>';
  const label =
    item.name ||
    { comment: "Comment", text: "Text", doc: "Document", pane: "Pane" }[
      item.kind
    ];
  notice.querySelector("span").textContent = label + " " + verb;
  const btn = notice.querySelector("button");
  btn.setAttribute("aria-label", "Undo " + verb + " " + label);
  const time = notice.querySelector("time");
  const deadline = Date.now() + duration;
  function dismiss() {
    clearInterval(timer);
    notice.remove();
  }
  function tick() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return dismiss();
    time.textContent = Math.ceil(remaining / 1000) + "s";
  }
  const timer = setInterval(tick, 200);
  tick();
  notices.prepend(notice);
  notices.scrollTop = 0;
  btn.onclick = async () => {
    if (Date.now() >= deadline) return dismiss();
    btn.disabled = true;
    try {
      await api("restore", { id, undo });
      dismiss();
    } catch (error) {
      btn.disabled = false;
      if (error instanceof TypeError)
        toast("Could not reach Forma. Try Undo again.");
    }
  };
}
function modal(title, content) {
  dialog.innerHTML = `<header><strong>${escape(title)}</strong>${button("close", "x", "Close")}</header>${content}`;
  $("#close").onclick = () => dialog.close();
  dialog.showModal();
}
function ask(title, value, submit, handler, multi = false, extra = "") {
  const tag = multi ? "textarea" : "input";
  modal(
    title,
    `<form>${extra}<${tag} required id="field" placeholder="${escape(title)}">${multi ? "</textarea>" : ""}<button class="primary">${submit}</button></form>`,
  );
  const field = $("#field");
  field.value = value;
  field.select();
  $("dialog form").onsubmit = async (e) => {
    e.preventDefault();
    if (!field.value.trim()) return;
    const btn = $("dialog .primary");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      await handler(field.value.trim());
      dialog.close();
    } finally {
      btn.disabled = false;
      btn.textContent = submit;
    }
  };
}
function connect() {
  const current = p?.repo || homeRepo;
  ask(
    "Connect GitHub repository",
    current,
    "Connect",
    async (value) => {
      const repo = value
        .replace(/^https:\/\/github.com\//, "")
        .replace(/\/$/, "")
        .replace(/\.git$/, "");
      if (!p) {
        await api("verify", { repo });
        homeRepo = repo;
        $("#repo").innerHTML = icon("github") + escape(repo);
        return;
      }
      await api("connect", { repo });
      toast("Repository synced");
    },
    false,
    `<p>Enter owner/repository or a GitHub URL. Uses your local GitHub CLI. Each generation reads a fresh selection of design and source files from the default branch.</p>${p?.sha ? "<p>" + escape(p.sha.slice(0, 8)) + "<br>" + p.files.map(escape).join("<br>") + "</p>" : ""}${current ? '<button type="button" id="unlink">Disconnect</button>' : ""}`,
  );
  if (current)
    $("#unlink").onclick = async () => {
      if (p) await api("connect", { repo: "" });
      else {
        homeRepo = "";
        $("#repo").innerHTML = icon("github") + "Connect GitHub";
      }
      dialog.close();
    };
}
const avatar = () =>
  `<button id="avatar" title="Edit display name">${escape(
    user
      .split(" ")
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase(),
  )}</button>`;
function profile() {
  $("#avatar").onclick = () =>
    ask("Display name", user, "Save", (name) => {
      user = localStorage.userName = name;
      $("#avatar").outerHTML = avatar();
      profile();
      document.querySelectorAll(".doc").forEach((el) => el.rich.changeUser());
    });
}
function composer() {
  return `<section class="composer"><textarea id="prompt" aria-label="Prompt Codex" placeholder="${p ? "Ask Codex to build or change something…" : "Describe what you want to build…"}"></textarea><footer>${button("repo", "github", p?.repo || homeRepo || "Connect GitHub", true)}<select id="output" aria-label="Artefact type"><option value="auto">Auto</option><option value="pane">Design</option><option value="doc">Document</option></select><span class="model">${icon("sparkles")} GPT-6.3 Astra</span>${button("send", "arrow-up", "Generate")}</footer></section>`;
}
async function create(name, prompt, output) {
  const project = await api("create", { name });
  location.hash = project.id;
  if (homeRepo)
    try {
      await api("connect", { id: project.id, repo: homeRepo });
      homeRepo = "";
    } catch {
      if ($("#prompt")) $("#prompt").value = prompt || "";
      return;
    }
  if (prompt)
    await api("generate", { id: project.id, prompt, output, session });
}
function wire() {
  profile();
  $("#repo").onclick = connect;
  const input = $("#prompt");
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("#send").click();
    }
  };
  $("#send").onclick = async () => {
    const prompt = input.value.trim();
    if (!prompt) return input.focus();
    const btn = $("#send");
    btn.disabled = true;
    try {
      if (p) {
        await Promise.all(
          [...document.querySelectorAll(".doc")].map((el) => el.rich.flush()),
        );
        await api("generate", {
          prompt,
          selected,
          output: $("#output").value,
          session,
        });
        document.body.classList.remove("asking");
        input.value = "";
      } else await create(prompt.slice(0, 50), prompt, $("#output").value);
    } finally {
      btn.disabled = !!p?.busy;
    }
  };
}
function waves() {
  const canvas = $("canvas"),
    ctx = canvas.getContext("2d");
  const w = (canvas.width = innerWidth * 2),
    h = (canvas.height = 840);
  ctx.scale(2, 2);
  for (let j = 0; j < 52; j++) {
    for (let i = 0; i < innerWidth; i += 6) {
      const t = i / innerWidth;
      const y =
        205 +
        85 * Math.sin(t * 7 - 1 + j * 0.029) +
        j * 2.35 +
        40 * Math.cos(t * 13 + j * 0.044);
      ctx.fillStyle =
        "rgba(169,143,255," +
        Math.pow(Math.abs(2 * t - 1), 1.6) *
          (0.25 + 0.55 * Math.sin((j / 52) * Math.PI)) +
        ")";
      ctx.beginPath();
      ctx.arc(i, y, 1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
function home() {
  main.innerHTML = `<canvas></canvas><nav>${logo}<div class="grow"></div>${button("new", "plus", "New project", true)}${avatar()}</nav>
<div class="landing"><h1>What shall we build?</h1>${composer()}
<div class="ideas">${button("design", "panels-top-left", "Design a screen", true)}${button("map", "workflow", "Map a system", true)}${button("components", "blocks", "Build a component", true)}</div></div>
<section class="projects"><header><h2>Projects</h2><div class="grow"></div><label>${icon("search")}<input type="search" placeholder="Search projects" value="${escape(query)}"></label>${button("grid", "layout-grid", "Grid view")}${button("list", "list", "List view")}</header><div id="cards"></div></section>`;
  waves();
  wire();
  cards();
  $("#prompt").focus();
  $("#new").onclick = () =>
    ask("New project", "Untitled project", "Create project", (name) =>
      create(name),
    );
  for (const [id, str] of Object.entries({
    design: "Design an interactive screen for ",
    map: "Map the architecture and data flow of ",
    components: "Build an interactive component for ",
  }))
    $("#" + id).onclick = () => {
      $("#prompt").value = str;
      $("#prompt").focus();
    };
  $("label input").oninput = (e) => {
    query = e.target.value;
    cards();
  };
  $("#grid").onclick = () => {
    list = false;
    cards();
  };
  $("#list").onclick = () => {
    list = true;
    cards();
  };
}
// Keep the running preview intact while switching between interaction and inspection.
const paneBridge = `<script>(() => {
  let inspecting=false;
  const style=document.createElement("style");
  style.textContent="*:hover:not(:has(:hover)){outline:2px solid #8661fa!important;cursor:crosshair!important}";
  window.addEventListener("message",e=>{
    if(e.source!==parent||typeof e.data?.inspect!=="boolean")return;
    inspecting=e.data.inspect;
    if(inspecting)document.head.append(style);else style.remove();
  });
  let moved=0;
  document.addEventListener("pointermove",e=>{
    if(Date.now()-moved>80){moved=Date.now();parent.postMessage({action:"pointer",x:e.clientX,y:e.clientY},"*")}
  })
  document.addEventListener("click",e=>{
    if(!inspecting)return;
    e.preventDefault();e.stopImmediatePropagation();
    parent.postMessage({element:e.target.outerHTML,x:e.clientX,y:e.clientY},"*")
  },true);
  document.addEventListener("dblclick",e=>{
    if(!inspecting && !e.target.closest("button,a,input,select,textarea,[contenteditable]"))
      parent.postMessage({action:"focus"},"*")
  },true);
  document.addEventListener("contextmenu",e=>{
    e.preventDefault();
    parent.postMessage({action:"menu",x:e.clientX,y:e.clientY},"*")
  },true);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape")parent.postMessage({action:"escape"},"*")
  },true)
})()<\/script>`;
function resolveAssets(source, project = p) {
  return source?.replace(
    /asset:([a-z0-9-]+)/gi,
    (ref, name) => project?.assets?.find((a) => a.name === name)?.src || ref,
  );
}
function agentPointer() {
  const node = document.createElement("div");
  node.className = "cursor agent";
  node.innerHTML = icon("mouse-pointer-2") + "<span>Codex</span>";
  return node;
}
function frame(html, interactive = false, project = p) {
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts");
  f.title = "Design preview";
  f.srcdoc =
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'">` +
    resolveAssets(html, project);
  if (!interactive) f.inert = true;
  return f;
}
function cards() {
  const root = $("#cards");
  root.className = list ? "list" : "";
  $("#grid").className = list ? "" : "active";
  $("#list").className = list ? "active" : "";
  root.replaceChildren();
  for (const project of [...projects.values()].sort(
    (a, b) => b.time - a.time,
  )) {
    if (!project.name.toLowerCase().includes(query.toLowerCase())) continue;
    const a = document.createElement("a");
    a.href = "#" + project.id;
    const pane = project.items.findLast((i) => i.html);
    a.innerHTML = `<div class="thumb"></div><div><strong>${escape(project.name)}</strong><small>${project.busy ? "Generating…" : project.example ? "Example project" : new Date(project.time).toLocaleString()}</small></div>${icon("arrow-up-right")}`;
    root.append(a);
    if (pane) a.firstChild.append(frame(pane.html, false, project));
    else a.firstChild.innerHTML = icon("panels-top-left");
  }
  if (!root.children.length) root.textContent = "No matching projects";
  resizeCards();
}
function resizeCards() {
  document
    .querySelectorAll(".thumb iframe")
    .forEach(
      (f) =>
        (f.style.transform =
          "scale(" + (f.parentElement.clientWidth * 0.86) / 1000 + ")"),
    );
}
window.onresize = () => {
  if (!p) {
    waves();
    resizeCards();
  }
};
const tools = [
  ["select", "mouse-pointer-2", "Select"],
  ["hand", "hand", "Pan"],
  ["text", "type", "Add text"],
  ["comment", "message-square", "Comment"],
];
function board() {
  lastZoom = null;
  selected = null;
  mode = "select";
  main.innerHTML = `<div id="surface"><div id="world"></div></div>
<nav>${logo}<span>/</span><button id="title" title="Rename project"></button>${button("browse", "panel-left", "Project contents")}</nav>
<div class="people">${button("share", "link", "Copy project link", true)}${avatar()}</div>
<aside>${tools.map((t) => button(...t)).join("")}<hr>${button("addItem", "plus", "Add artefact")}</aside>
<div id="zoom">${button("minus", "minus", "Zoom out")}<button id="fit" title="Fit all"></button>${button("plus", "plus", "Zoom in")}</div>
<div id="dock"><button id="locate" hidden></button><div id="status"></div>${composer()}</div>
<section id="drawer" hidden></section><div id="menu" role="menu" hidden></div>`;
  $("#addItem").onclick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    openMenu(box.left - 226, box.top - 70, null, true);
  };
  $("#surface").addEventListener(
    "pointerdown",
    (e) => {
      if (mode !== "comment" || e.button !== 0 || space) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const el = e.target.closest("article");
      const anchor = el?.rich?.anchorAt(e.clientX, e.clientY);
      startComment(point(e.clientX, e.clientY), el?.id, anchor);
    },
    true,
  );
  $("#browse").onclick = () => contents();
  $("#surface").oncontextmenu = (e) => {
    e.preventDefault();
    openMenu(e.clientX, e.clientY, e.target.closest("article")?.item);
  };
  wire();
  $("#title").onclick = () =>
    ask("Rename project", p.name, "Save", (name) => api("rename", { name }));
  $("#share").onclick = () => copy(location.href);
  for (const [id] of tools) $("#" + id).onclick = () => tool(id);
  $("#minus").onclick = () => zoom(0.8);
  $("#plus").onclick = () => zoom(1.25);
  $("#fit").onclick = () => fit();
  const surface = $("#surface");
  surface.onwheel = (e) => {
    if (composing) {
      e.preventDefault();
      return;
    }
    if (focused) {
      if (!e.target.closest(".paper")) e.preventDefault();
      return;
    }
    if (e.target.closest(".paper") && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    cancelPan();
    if (e.ctrlKey || e.metaKey || (!e.deltaX && Math.abs(e.deltaY) >= 50))
      zoom(
        Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.002)),
        e.clientX,
        e.clientY,
      );
    else {
      camera.x -= e.deltaX;
      camera.y -= e.deltaY;
      paint();
    }
  };
  surface.ondblclick = (e) => {
    if (
      mode !== "select" ||
      space ||
      composing ||
      focused ||
      e.target.closest("button,input,textarea,.format,.blocks")
    )
      return;
    const item = e.target.closest("article")?.item;
    if (item?.kind === "pane" || item?.kind === "doc") focusPane(item);
  };
  surface.onpointerdown = start;
  surface.onpointermove = move;
  surface.onpointerup = end;
  surface.onpointercancel = () => (drag = null);
  tool("select");
  sync();
  const active = p.items.find((i) => i.progress);
  if (active) focusPane(active);
  else fit();
  if (!p.items.length) $("#prompt").focus();
}
function exitLive() {
  for (const el of document.querySelectorAll(".live,.inspecting")) {
    el.classList.remove("live");
    interactive(el, false);
  }
}
function tool(id) {
  mode = id;
  if (id !== "select") exitLive();
  for (const [key] of tools)
    $("#" + key).className = id === key ? "active" : "";
  $("#surface").style.cursor =
    id === "hand"
      ? "grab"
      : id === "text"
        ? "text"
        : id === "comment"
          ? "crosshair"
          : "default";
}
function point(x, y) {
  return { x: (x - camera.x) / camera.z, y: (y - camera.y) / camera.z };
}
let cursorFrame, lastZoom;
function paint() {
  const { x, y, z } = camera;
  if (lastZoom !== z) {
    lastZoom = z;
    $("#world").style.setProperty("--cursor-scale", 1 / z);
    cancelAnimationFrame(cursorFrame);
    cursorFrame = requestAnimationFrame(() =>
      document.querySelectorAll(".doc").forEach((el) => el.rich.refresh()),
    );
  }
  $("#world").style.setProperty("--inverse", Math.min(3, 1 / z));
  $("#world").style.transform = `translate3d(${x}px,${y}px,0) scale(${z})`;
  $("#surface").style.backgroundPosition = x + "px " + y + "px";
  $("#surface").style.backgroundSize =
    24 * z * (z < 0.55 ? 2 : 1) + "px " + 24 * z * (z < 0.55 ? 2 : 1) + "px";
  $("#fit").textContent = Math.round(z * 100) + "%";
}
// A pending duplicate must also yield to navigation before the server replies.
let panFrame,
  panVersion = 0;
function cancelPan() {
  panVersion++;
  cancelAnimationFrame(panFrame);
}
function panToCopy(copy, offset) {
  selected = copy.id;
  highlight();
  // Keep the same part of the design under the user's eye, even when zoomed in.
  const from = camera.x;
  const distance = offset * camera.z;
  const startTime = performance.now();
  function step(t) {
    camera.x = from - distance * (0.5 - 0.5 * Math.cos(Math.PI * t));
    paint();
    if (t < 1)
      panFrame = requestAnimationFrame((now) =>
        step(Math.min(1, Math.max(0, now - startTime) / 420)),
      );
  }
  step(matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0);
}
function zoom(factor, x = innerWidth / 2, y = innerHeight / 2) {
  cancelPan();
  const pos = point(x, y),
    z = Math.min(4, Math.max(0.06, camera.z * factor));
  camera = { x: x - pos.x * z, y: y - pos.y * z, z };
  paint();
}
function fit(items = p.items, animate = false) {
  cancelPan();
  const x = Math.min(...items.map((i) => i.x)),
    y = Math.min(...items.map((i) => i.y));
  const w = Math.max(...items.map((i) => i.x + widthOf(i))) - x,
    h =
      Math.max(
        ...items.map(
          (i) => i.y + (i.kind === "doc" ? 800 : i.kind === "pane" ? 660 : 100),
        ),
      ) - y;
  const reserve = items.some((i) => i.progress) ? 48 : 0;
  const left = innerWidth > 850 ? $("#drawer").offsetWidth : 0;
  const available = innerWidth - left;
  const z = Math.max(
    0.06,
    Math.min(
      animate ? 2 : 1,
      (available - 144) / w,
      (innerHeight - 250 - reserve) / h,
    ),
  );
  const target = items.length
    ? {
        x: left + (available - w * z) / 2 - x * z,
        y: (innerHeight - 60 - reserve - h * z) / 2 - y * z,
        z,
      }
    : { x: innerWidth / 2 - 500, y: innerHeight / 2 - 330, z: 1 };
  if (animate) return fly(target, undefined, focusDuration);
  camera = target;
  paint();
}
const add = (item) => api("add", { item });
const edit = (key, patch) => api("edit", { key, patch });
function note(kind, pos, target) {
  if (kind === "comment") return startComment(pos, target);
  ask(
    kind === "text" ? "Add text" : "Leave a comment",
    "",
    "Add",
    (text) => add({ kind, text, author: user, ...pos, target }),
    true,
  );
  tool("select");
}
function start(e) {
  if (composing) return;
  if (focused && !e.target.closest(".doc,.comment,button")) {
    leaveFocus();
    return;
  }
  if (focused && e.target.closest(".doc")) return;
  cancelPan();
  if (e.button === 2 || e.target.closest("button,input,textarea")) return;
  if (
    e.target.closest(".paper") &&
    mode === "select" &&
    !space &&
    e.button === 0
  ) {
    selected = e.target.closest("article").id;
    highlight();
    return;
  }
  const el = e.target.closest("article");
  const item = p.items.find((i) => i.id === el?.id);
  const pan = space || mode === "hand" || e.button === 1;
  if (!pan && (mode === "comment" || mode === "text"))
    return note(mode, point(e.clientX, e.clientY), item?.id);
  if (!pan) {
    selected = item?.id;
    highlight();
  }
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    item: pan ? null : item,
    el,
    origin: { ...(pan || !item ? camera : item) },
  };
  (el ?? $("#surface")).setPointerCapture(e.pointerId);
}
let lastMove = 0;
function move(e) {
  if (Date.now() - lastMove > 50) {
    lastMove = Date.now();
    const doc = e.target
      .closest(".ql-editor,.md-block")
      ?.closest("article.doc");
    void api("cursor", {
      user,
      session,
      ...point(e.clientX, e.clientY),
      ...(doc?.rich
        ? { target: doc.id, anchor: doc.rich.anchorAt(e.clientX, e.clientY) }
        : {}),
    }).catch(() => {});
  }
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (drag.item) {
    drag.patch = {
      x: drag.origin.x + dx / camera.z,
      y: drag.origin.y + dy / camera.z,
    };
    place(drag.el, drag.patch);
  } else {
    camera.x = drag.origin.x + dx;
    camera.y = drag.origin.y + dy;
    paint();
  }
}
function end() {
  if (drag?.patch) void edit(drag.item.id, drag.patch);
  drag = null;
}
function place(el, i) {
  el.style.transform = `translate(${i.x}px,${i.y}px)`;
}
function highlight() {
  document
    .querySelectorAll("article")
    .forEach((el) => el.classList.toggle("chosen", el.id === selected));
  $("#prompt").placeholder = selected
    ? "Ask Codex about this selection…"
    : "Ask Codex to build or change something…";
}
function copy(value) {
  return navigator.clipboard.writeText(value).then(
    () => toast("Copied to clipboard"),
    () => toast("Clipboard unavailable"),
  );
}
function preview(item) {
  modal(item.name, '<div class="preview"></div>');
  const f = frame(item.html, true);
  $(".preview").append(f);
  dialog.onclose = () => f.remove();
}
function focusPane(item) {
  if (!item) return;
  if (item.kind === "doc") return focusDocument(item);
  leaveFocus();
  selected = item.id;
  fit([item], true);
  highlight();
}
// The preview frame runs only this renderer. Generated scripts and handlers
// remain inert until the completed design replaces the preview.
function renderStream() {
  function parse(html) {
    // The parser checks inline handlers before the detached DOM can be cleaned.
    const inert = html.replace(/(\s)(on[a-z]+)(?=\s*=)/gi, "$1data-preview-$2");
    const tree = new DOMParser().parseFromString(inert, "text/html");
    for (const node of tree.querySelectorAll(
      "script,iframe,object,embed,meta,link,base",
    ))
      node.remove();
    for (const node of tree.querySelectorAll("*")) {
      for (const attr of [...node.attributes]) {
        if (
          /^(data-preview-)?on/i.test(attr.name) ||
          !/^[a-z_:][a-z0-9_:.\-]*$/i.test(attr.name)
        )
          node.removeAttributeNode(attr);
      }
    }
    return tree;
  }
  let started = false,
    changed;
  function patch(container, next, complete) {
    const children = [...next.childNodes];
    children.forEach((node, index) => {
      const current = container.childNodes[index];
      if (!current) {
        changed = node.cloneNode(true);
        container.append(changed);
        return;
      }
      if (current.isEqualNode(node)) return;
      if (current.nodeName !== node.nodeName || node.nodeType !== 1) {
        changed = node.cloneNode(true);
        current.replaceWith(changed);
        return;
      }
      for (const attr of [...current.attributes])
        if (!node.hasAttribute(attr.name)) current.removeAttribute(attr.name);
      for (const attr of node.attributes)
        current.setAttribute(attr.name, attr.value);
      patch(current, node, complete || index < children.length - 1);
    });
    if (complete)
      while (container.childNodes.length > children.length)
        container.lastChild.remove();
  }
  window.onmessage = (e) => {
    if (e.source !== parent || !e.data?.html) return;
    const next = parse(e.data.html);

    if (
      !next.body.textContent.trim() &&
      !next.body.querySelector("img,svg,button,input,video") &&
      !/<\/body>/i.test(e.data.html)
    )
      return;
    if (!started && e.data.base) {
      const old = parse(e.data.base);

      patch(document.body, old.body, true);
    }
    document.querySelector("#theme").textContent = Array.from(
      next.head.querySelectorAll("style"),
      (s) => s.textContent,
    ).join("\n");
    for (const attr of next.body.attributes)
      document.body.setAttribute(attr.name, attr.value);
    changed = null;
    patch(document.body, next.body, /<\/body\s*>/i.test(e.data.html));
    if (changed) {
      const range = document.createRange();
      range.selectNodeContents(changed);
      const rect = Array.from(range.getClientRects()).findLast(
        (r) => r.width && r.height && r.top >= 0 && r.top < innerHeight,
      );
      if (rect)
        parent.postMessage(
          {
            action: "building",
            x: Math.min(innerWidth - 80, Math.max(0, rect.right)),
            y: Math.min(innerHeight - 48, rect.top + rect.height / 2),
          },
          "*",
        );
    }
    if (!started) {
      started = true;
      parent.postMessage({ action: "painted" }, "*");
    }
  };
}
function streamPreview(el, item) {
  const html = item.progress?.preview;
  if (!html || !/<body[\s>]/i.test(html)) return;
  let f = el.querySelector(".stream-frame");
  if (!f) {
    f = document.createElement("iframe");
    f.className = "stream-frame";
    f.title = "Design in progress";
    f.inert = true;
    f.setAttribute("sandbox", "allow-scripts");
    const nonce = crypto.randomUUID();
    f.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"><style id="theme"></style><script nonce="${nonce}">(${renderStream.toString()})()<\/script><body></body>`;
    f.onload = () => {
      f.ready = true;
      f.contentWindow?.postMessage(f.latest, "*");
    };
    el.append(f);
  }
  if (f.latest?.source === html) return;
  f.latest = {
    source: html,
    html: resolveAssets(html),
    base: resolveAssets(item.html),
  };
  if (f.ready) f.contentWindow?.postMessage(f.latest, "*");
}
function updateProgress() {
  const item = p?.items.find((i) => i.progress);
  const progress = item?.progress || p?.planning;
  if (!progress) return;
  const { started, stage, chars } = progress;
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  $("#locate span").textContent =
    stage === "Drawing illustration"
      ? stage
      : item && progress.routed
        ? (progress.editing ? "Editing · " : "Creating · ") + item.name
        : stage;
  $("#locate time").textContent =
    Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  $("#locate").title =
    stage +
    (chars ? " · " + chars.toLocaleString() + " characters received" : "");
  if (!item) return;
  const el = document.getElementById(item.id);
  if (!el) return;
  if (item.kind === "pane") streamPreview(el, item);
  else if (stage === "Drawing illustration") el.rich?.illustrate();
}
setInterval(updateProgress, 1000);
function renderItem(i) {
  const el = document.createElement("article");
  el.className = i.kind;
  el.id = i.id;
  const action = (n, label, fn) => {
    const b = document.createElement("button");
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = icon(n);
    b.onclick = fn;
    el.querySelector("header").append(b);
    return b;
  };
  el.innerHTML = "<header><strong></strong></header>";
  el.querySelector("strong").textContent =
    i.name || (i.kind === "comment" ? i.author : "");
  if (i.progress && !i.html && !i.state) {
    el.classList.add("draft");
    return el;
  }
  if (i.failure) {
    el.classList.add("draft", "failed");
    const panel = document.createElement("section");
    panel.innerHTML =
      icon("sparkles") +
      '<strong class="stage"></strong><p></p><span class="activity"></span>';
    panel.querySelector("p").textContent = i.prompt;
    el.append(panel);

    panel.querySelector(".stage").textContent = "Generation stopped";
    panel.querySelector(".activity").textContent = i.failure;
    const retry = document.createElement("button");
    retry.textContent = "Try again";
    retry.onclick = async () => {
      const result = await api("generate", { retry: i.id, session });
      if (result.id === p?.id)
        focusPane(result.items.find((item) => item.id === i.id));
    };
    panel.append(retry);
  } else if (i.kind === "pane" || i.kind === "doc") {
    const header = el.querySelector("header");
    header.insertAdjacentHTML(
      "afterbegin",
      icon(i.html ? "frame" : "file-text"),
    );
    if (i.kind === "pane") {
      el.append(frame(paneBridge + i.html));
      const toggle = action("play", "Interactive", () =>
        interactive(el, !el.classList.contains("live")),
      );
      toggle.className = "switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", "false");
      toggle.innerHTML = "Interactive <i></i>";
      action("scan", "Inspect element", () => inspect(el));
      action("code-xml", "View code", () => editor(i));
    } else {
      const id = p.id;
      el.rich = mountDocument(el, i, {
        send: (action, update) => api(action, { id, key: i.id, update }),
        rename: (name) =>
          api("edit", { id, key: i.id, patch: { name }, previousName: i.name }),
        person: () => ({ name: user, color: colour(session) }),
        layout: layoutComments,
        assets: () => p?.assets || [],
        pointer: agentPointer,
        link: (name) => {
          const target = p.items.find((item) => item.name === name);
          if (target) focusPane(target);
          else toast("No matching pane or document");
        },
        comment: (index) => {
          const { left, top } = el.rich.coords(index);
          startComment(
            { x: i.x + left, y: i.y + top },
            i.id,
            el.rich.anchor(index),
          );
        },
      });
    }
    action(
      "maximize-2",
      i.kind === "doc" ? "Focus document" : "Focus pane",
      () => focusPane(i),
    );
    action("ellipsis", "More actions", (e) => {
      const box = e.currentTarget.getBoundingClientRect();
      openMenu(box.right, box.bottom, i);
    });
    return el;
  } else {
    const content = document.createElement("div");
    content.textContent = i.text;
    if (i.kind === "comment") {
      const pin = avatarPin(i.author);
      pin.onclick = () => el.classList.toggle("expanded");
      el.prepend(pin);
    }
    el.append(content);
    action("pencil", "Edit", () =>
      ask("Edit", i.text, "Save", (text) => edit(i.id, { text }), true),
    );
    if (i.kind === "comment")
      action("check", "Resolve", () => removeItem(i, "resolved"));
  }
  action("trash-2", "Delete", () => removeItem(i));
  return el;
}
function sync() {
  $("#title").textContent = p.name;
  $("#repo").innerHTML = icon("github") + escape(p.repo || "Connect GitHub");
  $("#send").disabled = !!p.busy;
  if ($("#askDoc")) {
    $("#askDoc").disabled = !!p.busy;
    $("#askDoc").innerHTML =
      icon("sparkles") + (p.busy ? "Working…" : "Ask Codex");
  }
  const active = p.items.find((i) => i.progress);
  const locate = $("#locate");
  locate.hidden = !p.busy;
  if (p.busy) {
    locate.innerHTML =
      icon("sparkles") + "<span></span><time></time>" + icon("scan");
    locate.title = "Go to generating pane";
    locate.onclick = () => {
      if (active && active.id !== focused?.id) focusPane(active);
    };
  }
  $("#status").textContent =
    (p.items.some((i) => i.failure === p.error && i.failure) ? "" : p.error) ||
    (!p.items.length
      ? "Start with a prompt, or add text and HTML from the toolbar."
      : "");
  $("#status").onclick = null;
  if (p.error)
    $("#status").onclick = () => {
      $("#prompt").value = p.prompt;
      $("#prompt").focus();
    };
  const world = $("#world");
  for (const el of world.querySelectorAll("article"))
    if (!p.items.some((i) => i.id === el.id)) {
      if (focused?.id === el.id) leaveFocus();
      el.rich?.destroy();
      el.remove();
    }
  let previous = null;
  for (const i of p.items) {
    let el = document.getElementById(i.id);
    if (el?.rich && i.kind === "doc") {
      el.rich.rename(i.name);
      el.querySelector("header strong").textContent = i.name;
      if (el.item.state !== i.state) el.rich.update(i.state);
      if (!i.progress) delete el.item.progress;
      Object.assign(el.item, i);
      el.rich.sync();
      if (drag?.el !== el) place(el, i);
      previous = el;
      continue;
    }
    if (
      el?.item &&
      (!el.classList.contains("draft") ||
        !!el.item.progress === !!i.progress) &&
      el.item.failure === i.failure &&
      ["name", "html", "text", "author", "kind"].every(
        (k) => el.item[k] === i[k],
      )
    ) {
      if (!i.progress) delete el.item.progress;
      Object.assign(el.item, i);
      if (drag?.el !== el) place(el, i);
      previous = el;
      continue;
    }
    const next = renderItem(i);
    next.item = i;
    if (drag?.el === el && el) {
      drag.el = next;
      place(next, drag.patch || i);
    } else place(next, i);
    if (el) {
      if (focused?.id === el.id && i.kind !== "doc") leaveFocus();
      el.rich?.destroy();
      el.replaceWith(next);
    } else
      world.insertBefore(
        next,
        previous ? previous.nextSibling : world.firstChild,
      );
    previous = next;
  }
  for (const el of world.querySelectorAll("article")) {
    if (el.rich) el.style.setProperty("--page-width", widthOf(el.item) + "px");
    const generating = el.id === active?.id;
    el.classList.toggle("working", generating);
    if (!generating)
      el.querySelectorAll(":scope > .agent,.stream-frame").forEach((n) =>
        n.remove(),
      );
  }
  if ($("#drawer").dataset.contents) renderContents();
  if (selected && !p.items.some((i) => i.id === selected)) selected = null;
  highlight();
  layoutComments();
  updateProgress();
}
function route() {
  composing?.finish(true);
  leaveFocus();
  document.querySelectorAll("article.doc").forEach((el) => el.rich.destroy());
  cancelPan();
  dialog.close();
  drag = null;
  p = projects.get(location.hash.slice(1));
  if (p) board();
  else home();
}
window.onhashchange = route;
window.onkeydown = (e) => {
  if (e.key === "Escape" && document.body.classList.contains("asking")) {
    document.body.classList.remove("asking");
    return;
  }
  if (
    e.key === "Escape" &&
    focused &&
    !dialog.open &&
    !composing &&
    $("#menu").hidden
  ) {
    leaveFocus();
    return;
  }
  if (
    !p ||
    dialog.open ||
    e.target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)
  )
    return;
  if (e.code === "Space") {
    space = true;
    e.preventDefault();
  }
  if (e.key === "Escape") {
    cancelPan();
    if (!$("#menu").hidden) {
      $("#menu").hidden = true;
      return;
    }
    if (!$("#drawer").hidden) {
      $("#dismiss").click();
      return;
    }
    exitLive();
    selected = null;
    highlight();
    tool("select");
  }
};
window.onkeyup = () => (space = false);
const events = new EventSource("/events");
events.onmessage = (e) => {
  const data = JSON.parse(e.data);
  if (data.all) {
    for (const item of data.all) projects.set(item.id, item);
    if (p && projects.has(p.id)) {
      p = projects.get(p.id);
      sync();
    } else if ($("#cards")) cards();
    else route();
    return;
  }
  if (data.action === "document" || data.action === "awareness") {
    const item = projects.get(data.id)?.items.find((i) => i.id === data.key);
    if (!item) return;
    const el = p?.id === data.id ? document.getElementById(item.id) : null;
    if (data.action === "document") {
      item.state = mergeState(item.state, data.update);
      item.text = data.text;
      el?.rich?.update(data.update, data.agent === true);
      if (el?.rich) Object.assign(el.item, item);
    } else el?.rich?.presence(data.update);
    return;
  }
  if (data.action === "progress") {
    const item = projects.get(data.id)?.items.find((i) => i.id === data.key);
    if (item?.progress) item.progress = data.progress;
    else if (!data.key && projects.get(data.id)?.planning)
      projects.get(data.id).planning = data.progress;
    if (p?.id === data.id) updateProgress();
    return;
  }
  if (data.action === "cursor") {
    if (
      data.id !== p?.id ||
      data.session === session ||
      !/^[a-f0-9-]{36}$/.test(data.session)
    )
      return;
    let el = $("#world .cursor[id='" + data.session + "']");
    if (!el) {
      el = document.createElement("div");
      el.className = "cursor";
      el.id = data.session;
      $("#world").append(el);
    }
    el.style.setProperty("--peer", colour(data.session));
    el.innerHTML =
      icon("mouse-pointer-2") + "<span>" + escape(data.user) + "</span>";
    el.position = () => {
      const doc = data.target && document.getElementById(data.target);
      if (doc?.rich && data.anchor) {
        const { top, left } = doc.rich.coords(doc.rich.resolve(data.anchor));
        el.hidden = top < 44 || top > doc.clientHeight;
        place(el, { x: doc.item.x + left, y: doc.item.y + top + 10 });
      } else {
        el.hidden = !!focused;
        place(el, data);
      }
      el.style.transform += " scale(var(--cursor-scale))";
    };
    el.position();
    clearTimeout(el.timer);
    el.timer = setTimeout(() => el.remove(), 4000);
    return;
  }
  const project = data.project;
  projects.set(project.id, project);
  if (p?.id === project.id) {
    const active = project.items.find((i) => i.progress);
    const empty = !p.items.length;
    const routed = p.items.find((i) => i.progress?.routed)?.id;
    p = project;
    sync();
    if (
      active &&
      active.progress.routed &&
      active.id !== routed &&
      active.progress.owner === session &&
      !active.progress.editing &&
      !composing &&
      !drag
    ) {
      leaveFocus();
      selected = active.id;
      fit([active], true);
      highlight();
    } else if (empty && active) focusPane(active);
  } else if (!p) cards();
};

function widthOf(i) {
  if (i.kind !== "doc") return i.kind === "pane" ? 1000 : 280;
  // Older boards placed the next artefact 680px away.
  const neighbours = p.items.filter(
    (n) =>
      ["doc", "pane"].includes(n.kind) &&
      n.x > i.x &&
      Math.abs(n.y - i.y) < 800,
  );
  return Math.max(600, Math.min(800, ...neighbours.map((n) => n.x - i.x - 64)));
}
function interactive(el, on) {
  if (el.classList.contains("inspecting")) stopInspection(el);
  const f = el.querySelector("iframe");
  f.inert = !on;
  el.classList.toggle("live", on);
  el.querySelector(".switch").setAttribute("aria-checked", String(on));
  if (on) {
    tool("select");
    selected = el.id;
    highlight();
  }
}
function stopInspection(el) {
  el.classList.remove("inspecting");
  const f = el.querySelector("iframe");
  f.contentWindow.postMessage({ inspect: false }, "*");
  f.inert = true;
}
function inspect(el) {
  if (el.classList.contains("inspecting")) return stopInspection(el);
  exitLive();
  tool("select");
  selected = el.id;
  highlight();
  el.classList.add("inspecting");
  const f = el.querySelector("iframe");
  f.inert = false;
  f.contentWindow.postMessage({ inspect: true }, "*");
  toast("Click an element to inspect it. Press Esc to exit.");
}
window.addEventListener("message", (e) => {
  if (["painted", "building"].includes(e.data?.action)) {
    const preview = [...document.querySelectorAll(".stream-frame")].find(
      (node) => node.contentWindow === e.source,
    );
    if (preview && e.data.action === "building") {
      const panel = preview.parentElement;
      const cursor = panel.querySelector(".agent") || agentPointer();
      if (!cursor.isConnected) panel.append(cursor);
      place(cursor, e.data);
    }
    preview?.classList.add("painted");
    return;
  }
  const f = [
    ...document.querySelectorAll(".inspecting iframe,.live iframe"),
  ].find((node) => node.contentWindow === e.source);
  if (!f) return;
  const el = f.closest("article");
  const { element, x, y, action } = e.data || {};
  if (action === "escape") return interactive(el, false);
  if (
    action === "focus" &&
    !focused &&
    !composing &&
    el.classList.contains("live")
  )
    return focusPane(el.item);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const i = el.item;
  if (action === "pointer")
    return void api("cursor", { user, session, x: i.x + x, y: i.y + y }).catch(
      () => {},
    );
  if (action === "menu") {
    const box = f.getBoundingClientRect();
    return openMenu(box.left + x * camera.z, box.top + y * camera.z, i);
  }
  if (typeof element === "string" && el.classList.contains("inspecting"))
    editor(i, false, { element, x, y });
});
function openMenu(x, y, i, adding = false) {
  const menu = $("#menu");
  menu.replaceChildren();
  menu.hidden = false;
  const pos = point(x, y);
  function entry(name, label, fn) {
    const b = document.createElement("button");
    b.setAttribute("role", "menuitem");
    b.innerHTML = icon(name) + escape(label);
    b.onclick = () => {
      menu.hidden = true;
      fn();
    };
    menu.append(b);
    return b;
  }
  const divider = () => menu.append(document.createElement("hr"));
  if (i) {
    selected = i.id;
    highlight();
    entry("maximize-2", "Focus", () => focusPane(i));
    if (i.html) {
      const el = document.getElementById(i.id);
      entry(
        "play",
        el.classList.contains("live")
          ? "Stop interacting"
          : "Interact on canvas",
        () => interactive(el, !el.classList.contains("live")),
      );
      entry("expand", "Open preview", () => preview(i));
      entry("scan", "Inspect element", () => inspect(el));
      divider();
      entry("code-xml", "View code", () => editor(i));
      entry("copy", "Copy code", () => copy(i.html));
      entry("download", "Download HTML", () => download(i, i.html));
    }
    if (i.kind === "doc") {
      entry("pencil", "Edit document", () => {
        if (focused?.id !== i.id) focusDocument(i);
        document.getElementById(i.id).rich.edit();
      });
      entry("copy", "Copy Markdown", () => copy(i.text));
      entry("download", "Download Markdown", () => download(i, i.text));
    }
    divider();
    entry("message-square", "Add comment", () => note("comment", pos, i.id));
    if (!i.progress) {
      if (i.name)
        entry("pencil", "Rename", () =>
          ask("Rename", i.name, "Save", (name) => edit(i.id, { name })),
        );
      if (!i.failure)
        entry("files", "Duplicate", async () => {
          cancelPan();
          const version = panVersion;
          const offset = widthOf(i) + 64;
          const item = { kind: i.kind, x: i.x + offset, y: i.y };
          if (i.name) item.name = i.name.slice(0, 110) + " copy";
          if (i.html) item.html = i.html;
          else Object.assign(item, { text: i.text, author: user });
          const result = await api("add", { item, copyOf: i.id });
          if (result.id === p?.id && version === panVersion)
            panToCopy(result.items.at(-1), offset);
        });
      entry("trash-2", "Delete", () => removeItem(i)).className = "danger";
    }
  } else {
    entry("panels-top-left", "New design", () =>
      newArtefact("pane", adding ? undefined : pos),
    );
    entry("file-text", "New document", () =>
      newDocument(adding ? undefined : pos),
    );
    if (adding) divider();
    entry("type", "Add text", () =>
      adding ? tool("text") : note("text", pos),
    );
    entry("message-square", "Add comment", () =>
      adding ? tool("comment") : note("comment", pos),
    );
    entry("code-xml", "Add HTML pane", () => pastePane(pos));
    divider();
    entry("panel-left", "Project contents", contents);
    entry("maximize-2", "Fit all", () => fit());
  }
  menu.style.left =
    Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 10)) + "px";
  menu.style.top =
    Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 10)) + "px";
  menu.querySelector("button").focus({ preventScroll: true });
}
document.addEventListener("pointerdown", (e) => {
  if ($("#menu") && !e.target.closest("#menu")) $("#menu").hidden = true;
});
function pastePane(pos) {
  ask(
    "Add HTML pane",
    "",
    "Add pane",
    (html) => add({ kind: "pane", name: "Custom pane", html, ...pos }),
    true,
  );
}
function download(i, content) {
  const a = document.createElement("a");
  a.download = i.name + (i.kind === "doc" ? ".md" : ".html");
  a.href = URL.createObjectURL(
    new Blob([resolveAssets(content)], { type: "text/plain" }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function closeDrawer() {
  const drawer = $("#drawer");
  if (drawer.dataset.dirty && !confirm("Discard unsaved changes?"))
    return false;
  drawer.hidden = true;
  drawer.replaceChildren();
  delete drawer.dataset.contents;
  delete drawer.dataset.dirty;
  return true;
}
function drawer(title) {
  if (!closeDrawer()) return;
  const root = $("#drawer");
  root.hidden = false;
  root.innerHTML = `<header><strong>${escape(title)}</strong>${button("dismiss", "x", "Close panel")}</header>`;
  $("#dismiss").onclick = () => {
    if (closeDrawer() && selected) {
      const current = p.items.find((i) => i.id === selected);
      if (current) fit([current], true);
    }
  };
  return root;
}
function contents() {
  const root = drawer("Project contents");
  if (!root) return;
  root.dataset.contents = "true";
  root.insertAdjacentHTML(
    "beforeend",
    "<section></section>" + button("newDoc", "plus", "New document", true),
  );
  $("#newDoc").onclick = () => newDocument();
  renderContents();
}
function renderContents() {
  const list = $("#drawer section");
  list.replaceChildren();
  for (const i of p.items) {
    const b = document.createElement("button");
    const n = {
      pane: "frame",
      comment: "message-square",
      text: "type",
      doc: "file-text",
    }[i.kind];
    b.innerHTML = icon(n) + "<span>" + escape(i.name || i.text) + "</span>";
    b.onclick = () => {
      if (innerWidth <= 850) closeDrawer();
      focusPane(i);
    };
    list.append(b);
  }
  if (p.assets?.length) {
    const heading = document.createElement("h4");
    heading.textContent = "Project assets";
    list.append(heading);
    for (const asset of p.assets) {
      const b = document.createElement("button");
      b.innerHTML =
        '<img width="58" height="38" alt=""><span>' +
        escape(asset.name) +
        "</span>" +
        icon("copy");
      b.querySelector("img").src = asset.src;
      b.title = "Copy Markdown image";
      b.onclick = async () => {
        await navigator.clipboard.writeText(
          "![" + asset.name + "](asset:" + asset.name + ")",
        );
        toast("Image Markdown copied");
      };
      list.append(b);
    }
  }
  if (!p.items.length) list.textContent = "Your project is empty.";
}
function newDocument(pos) {
  return newArtefact("doc", pos);
}
async function newArtefact(kind, pos) {
  leaveFocus();
  if (!closeDrawer()) return;
  const x = Math.max(0, ...p.items.map((i) => i.x + widthOf(i) + 64));
  const item = { kind, x, y: 0, ...pos };
  if (kind === "doc")
    Object.assign(item, { author: user, name: "Untitled document", text: "" });
  else
    Object.assign(item, {
      name: "Untitled design",
      html: "<!doctype html><html><head><title>Untitled design</title></head><body></body></html>",
    });
  const result = await add(item);
  if (result.id !== p?.id) return;
  const created = result.items.at(-1);
  if (!document.getElementById(created.id)) {
    p = result;
    projects.set(p.id, p);
    sync();
  }
  focusPane(created);
  if (kind === "doc") document.getElementById(created.id).rich.focus();
  else {
    $("#output").value = "pane";
    $("#prompt").placeholder = "Describe this design…";
    $("#prompt").focus();
  }
}
function showSource(root, text) {
  root.replaceChildren();
  // Add display-only breaks to compact HTML without modifying the editable source.
  const readable = text.split("\n").flatMap((line) =>
    line.length < 140
      ? [line]
      : line
          .replace(/>\s*</g, ">\n<")
          .replace(/([;}])(?=\S)/g, "$1\n")
          .split("\n"),
  );
  for (const line of readable) {
    const row = document.createElement("div");
    for (const part of line.split(
      /("[^"]*"|'[^']*'|<\/?[\w-]+|\b(?:const|let|function|return|var|if|else|class|async|await)\b)/g,
    )) {
      const token = document.createElement("span");
      token.textContent = part;
      if (/^["']/.test(part)) token.className = "literal";
      else if (
        /^<|^(const|let|function|return|var|if|else|class|async|await)$/.test(
          part,
        )
      )
        token.className = "keyword";
      row.append(token);
    }
    root.append(row);
  }
}
function editor(item, editing = false, selection = null) {
  const root = drawer(selection ? "Selected element" : "Source code");
  if (!root) return;
  const i = { ...item };
  if (i.id) focusPane(i);
  const initial = selection?.element ?? i.html;
  root.insertAdjacentHTML(
    "beforeend",
    `
    <input id="filename" maxlength="120" aria-label="Title" value="${escape(i.name)}">
    <div class="tabs">${selection ? "" : button("read", "code-xml", "HTML", true) + button("write", "pencil", "Edit", true)}
    <div class="grow"></div>${button("clip", "copy", "Copy code")}${selection ? "" : button("export", "download", "Download")}</div>
    <textarea id="source" aria-label="HTML" spellcheck="false" placeholder="Write in Markdown…"></textarea>
    <section class="source" id="rendered"></section>
    <footer>${selection ? button("annotate", "message-square", "Comment on element", true) : "<small>" + "HTML · CSS · JS" + '</small><div class="grow"></div><button class="primary" id="save">Save</button>'}</footer>`,
  );
  const field = $("#source"),
    title = $("#filename"),
    view = $("#rendered");
  field.value = initial;
  title.readOnly = true;
  function dirty() {
    root.dataset.dirty = "true";
    if ($("#save")) $("#save").disabled = false;
  }
  field.oninput = title.oninput = dirty;
  function display(write) {
    field.hidden = !write;
    view.hidden = write;
    $("#read")?.classList.toggle("active", !write);
    $("#write")?.classList.toggle("active", write);
    if (write) field.focus();
    else showSource(view, field.value);
  }
  $("#clip").onclick = () => copy(field.value);
  if (selection) {
    $("#annotate").onclick = () =>
      note(
        "comment",
        { x: i.x + selection.x, y: i.y + selection.y },
        i.id + " " + selection.element.slice(0, 200),
      );
  } else {
    $("#read").onclick = () => display(false);
    $("#write").onclick = () => display(true);
    $("#export").onclick = () =>
      download({ ...i, name: title.value }, field.value);
    $("#save").disabled = !!i.id;
    $("#save").onclick = async () => {
      if (!title.value.trim() || !field.value.trim())
        return toast("Add a title and content to save.");
      const patch = { html: field.value };
      const result = i.id
        ? await api("edit", {
            key: i.id,
            patch,
            previous: initial,
            previousName: i.name,
          })
        : await add({ ...i, ...patch });
      if (!field.isConnected || result.id !== p?.id) return;
      delete root.dataset.dirty;
      closeDrawer();
      focusPane(
        i.id ? result.items.find((t) => t.id === i.id) : result.items.at(-1),
      );
    };
    field.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        $("#save").click();
      }
      if (e.key === "Escape") closeDrawer();
    };
  }
  display(editing);
  if (!i.id) title.select();
}

function colour(seed) {
  let hue = 0;
  for (const c of seed) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return "hsl(" + hue + ", 60%, 44%)";
}
function avatarPin(name) {
  const pin = document.createElement("button");
  pin.className = "pin";
  pin.title = name;
  pin.style.background = colour(name);
  pin.textContent = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return pin;
}
const focusDuration = 380;
function fly(to, done, duration = 310) {
  cancelPan();
  const before = { ...camera },
    t0 = performance.now();
  function frameAt(time) {
    const t = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 1
      : Math.max(0, Math.min(1, (time - t0) / duration));
    const ease = t * t * (3 - 2 * t);
    for (const axis of ["x", "y", "z"])
      camera[axis] = before[axis] + (to[axis] - before[axis]) * ease;
    if (t === 1) camera = { ...to };
    paint();
    if (t < 1) panFrame = requestAnimationFrame(frameAt);
    else done?.();
  }
  frameAt(t0);
}
function focusDocument(i) {
  if (focused?.id === i.id) return leaveFocus();
  if (!closeDrawer()) return;
  if (focused) leaveFocus();
  const el = document.getElementById(i.id);
  if (!el?.rich) return;
  focused = { id: i.id, before: { ...camera } };
  selected = i.id;
  highlight();
  tool("select");
  document.body.classList.add("reading");
  el.classList.add("reading-doc");
  const exit = document.createElement("button");
  exit.id = "exitDoc";
  exit.innerHTML = icon("arrow-up-right") + "Back to canvas";
  exit.onclick = () => leaveFocus();
  main.append(exit);
  const ask = document.createElement("button");
  ask.id = "askDoc";
  ask.innerHTML = icon("sparkles") + "Ask Codex";
  ask.onclick = () => {
    if (p.busy) return;
    if (document.body.classList.toggle("asking")) {
      selected = i.id;
      highlight();
      $("#prompt").focus();
    }
  };
  main.append(ask);
  sizeFocus(true);
}
function sizeFocus(animate = false) {
  const el = document.getElementById(focused.id);
  const z = innerWidth > 680 ? 0.96 : 0.9;
  const w = Math.min(1050, (innerWidth - (innerWidth > 680 ? 152 : 24)) / z);
  if (animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    el.animate(
      [
        { width: el.offsetWidth + "px", height: el.offsetHeight + "px" },
        { width: w + "px", height: (innerHeight - 126) / z + "px" },
      ],
      { duration: focusDuration, easing: "ease-in-out" },
    );
  }
  el.style.width = w + "px";
  el.style.height = (innerHeight - 126) / z + "px";
  fly(
    { x: (innerWidth - w * z) / 2 - el.item.x * z, y: 105 - el.item.y * z, z },
    layoutComments,
    focusDuration,
  );
}
function leaveFocus() {
  if (!focused) return;
  const el = document.getElementById(focused.id);
  if (el) {
    el.getAnimations().forEach((animation) => animation.cancel());
    el.classList.remove("reading-doc");
    el.style.width = "";
    el.style.height = "";
  }
  document.body.classList.remove("reading", "asking");
  $("#askDoc")?.remove();
  $("#exitDoc")?.remove();
  cancelPan();
  camera = focused.before;
  focused = null;
  paint();
  layoutComments();
}
function layoutComments() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    document
      .querySelectorAll("#world > .cursor")
      .forEach((c) => c.position?.());
    if (!p) return;
    for (const i of p.items) {
      if (i.kind !== "comment") continue;
      const el = document.getElementById(i.id);
      if (!el) continue;
      const doc = document.getElementById(i.target);
      el.classList.toggle("on-doc", !!doc?.rich);
      let hidden = !!focused && focused.id !== i.target;
      if (doc?.rich && i.anchor) {
        const index = doc.rich.resolve(i.anchor);
        const { top } = doc.rich.coords(index);
        hidden ||= top < 44 || top > doc.clientHeight - 20;
        place(el, {
          x: doc.item.x + doc.clientWidth - 38,
          y: doc.item.y + top,
        });
      }
      el.classList.toggle("off-page", hidden);
    }
  });
}
function startComment(pos, target, anchor) {
  if (composing) return;
  const doc = document.getElementById(target);
  if (doc?.rich && !anchor)
    anchor = doc.rich.anchorAt(
      pos.x * camera.z + camera.x,
      pos.y * camera.z + camera.y,
    );
  const before = { ...camera },
    id = p.id;
  const z = Math.min(4, Math.max(1.35, camera.z * 1.35));
  const x = Math.max(26, (innerWidth - Math.min(350, innerWidth - 32)) / 2),
    y = innerHeight * 0.43;
  const box = document.createElement("form");
  box.id = "commentBox";
  box.innerHTML =
    '<textarea rows="1" maxlength="4000" placeholder="Leave a comment…" aria-label="Leave a comment"></textarea>' +
    button("postComment", "arrow-up", "Post comment");
  const avatar = avatarPin(user);
  avatar.tabIndex = -1;
  avatar.disabled = true;
  box.prepend(avatar);
  box.style.left = x + "px";
  box.style.top = y + "px";
  main.append(box);
  const input = box.querySelector("textarea");
  const outside = (e) => {
    if (box.contains(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    finish(false);
  };
  function finish(cancel) {
    if (!box.isConnected) return;
    document.removeEventListener("pointerdown", outside, true);
    const text = input.value.trim();
    box.remove();
    composing = null;
    fly(before);
    if (!cancel && text) {
      const item = {
        kind: "comment",
        author: user,
        text,
        ...pos,
        target,
        anchor,
      };
      api("add", { id, item }).catch(() => {
        localStorage.setItem("commentDraft:" + id, text);
        toast("Comment unsent. Click to comment again to recover it.");
      });
    }
  }
  composing = { finish };
  input.value = localStorage.getItem("commentDraft:" + id) || "";
  localStorage.removeItem("commentDraft:" + id);
  box.onsubmit = (e) => {
    e.preventDefault();
    finish(false);
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === "Escape");
    }
  };
  input.oninput = () => {
    input.style.height = "auto";
    input.style.height = Math.min(180, input.scrollHeight) + "px";
  };
  document.addEventListener("pointerdown", outside, true);
  tool("select");
  fly({ x: x - pos.x * z, y: y - pos.y * z, z });
  input.focus({ preventScroll: true });
}
window.addEventListener("resize", () => {
  if (focused) sizeFocus();
});
window.addEventListener("pagehide", () =>
  document.querySelectorAll(".doc").forEach((el) => el.rich.flush()),
);
