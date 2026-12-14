import { mountDocument, mergeState } from "./rich.js";
import { createDecisionControls } from "./decisions.js";
import { createStudio } from "./studio.js";
import { newId, openQuestions } from "./epic.js";
let composing, layoutFrame;
const $ = (s) => document.querySelector(s),
  main = $("main"),
  dialog = $("dialog");
const escape = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const icon = (n) =>
  `<svg aria-hidden="true"><use href="./icons.svg#${n}"/></svg>`;
const button = (id, n, label, show = false) =>
  `<button id="${id}" title="${label}" aria-label="${label}">${icon(n)}${show ? label : ""}</button>`;
const logo = `<a href="#" class="logo"><svg viewBox="0 0 36 36"><path fill="#c6b5ff" d="M1 30 13 6h9L10 30z"/><path fill="#a388fc" d="M13 30 25 6h9L22 30z"/><path fill="#e1d8ff" d="M9 14h21l-4 8H5z"/></svg>Forma</a>`;
const projects = new Map(),
  session = newId();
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
  const res = await fetch("./api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: p?.id, action, ...data }),
    keepalive:
      (action === "view" && data.leave) ||
      (action === "document" && data.update.length < 50000),
  });
  if (!res.ok) {
    const error = await res.text();
    if (!["cursor", "awareness", "view"].includes(action)) toast(error);
    throw Error(error);
  }
  const result = await res.json();
  if (result.id && !projects.has(result.id)) projects.set(result.id, result);
  return result;
}
const studio = createStudio({
  project: () => p,
  author: () => user,
  api: async (action, data) => {
    const before = p;
    const updated = await api(action, data);
    if (p === before && updated.id === p.id) {
      p = updated;
      projects.set(p.id, p);
      sync();
    }
    return updated;
  },
  prepare() {
    stopFollowing();
    cancelPan();
    clearPart();
    exitLive();
    $("#menu").hidden = true;
  },
  navigate(id) {
    const item = p.items.find((i) => i.id === id);
    if (!item) return toast("That item is no longer on the canvas.");
    if (item.kind === "comment") {
      focusDecision({ source: { id, anchor: item.anchor, artefactId: item.target?.split(" ")[0] } });
    } else focusPane(item);
  },
  profile: () => $("#avatar").click(),
  decision: (id) => decisions.open(id),
});
const decisions = createDecisionControls({
  dialog,
  api,
  icon,
  project: () => p,
  author: () => user,
  focus: focusDecision,
  resolve: (comment) => removeItem(comment, "resolved"),
  studio,
});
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
  showUndo(item, verb, duration, () => api("restore", { id, undo }));
}
function showUndo(item, verb, duration, restore) {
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
      await restore();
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
      studio.sync();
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
  if (p) wireContext(input);
  input.onkeydown = (e) => {
    if (p && contextKey(e)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("#send").click();
    }
  };
  $("#send").onclick = async () => {
    const prompt = input.value.trim();
    if (!prompt && intent !== "variation") return input.focus();
    const btn = $("#send");
    btn.disabled = true;
    try {
      if (p) {
        const id = p.id;
        await Promise.all(
          [...document.querySelectorAll(".doc")].map((el) => el.rich.flush()),
        );
        if (p?.id !== id) return;
        await api("generate", {
          prompt: prompt || "Create a distinct variation of this artefact.",
          selected: intent ? refs[0].id : refs.length ? undefined : selected,
          intent,
          references: refs,
          output: intent ? "auto" : $("#output").value,
          session,
        });
        if (p?.id !== id) return;
        clearContext();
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
    if(e.source!==parent)return;
    if(e.data?.action==="probe"){
      const {x,y,request}=e.data;
      let node=document.elementFromPoint(x,y);
      if(node?.ownerSVGElement)node=node.ownerSVGElement;
      if(!node || node===document.documentElement || node===document.body){
        parent.postMessage({action:"hit",request},"*");return;
      }
      const path=[];
      for(let n=node;n&&n!==document.body;n=n.parentElement)path.unshift(n.localName+":nth-child("+(Array.from(n.parentElement.children).indexOf(n)+1)+")");
      const r=node.getBoundingClientRect();
      parent.postMessage({action:"hit",request,selector:path.join(" > "),element:e.data.commit?node.outerHTML.slice(0,120000):"",tag:node.localName,x,y,rect:[r.x,r.y,r.width,r.height]},"*");
      return;
    }
    if(typeof e.data?.inspect!=="boolean")return;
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
    const path=[];
    for(let n=e.target;n&&n!==document.body;n=n.parentElement)path.unshift(n.localName+":nth-child("+(Array.from(n.parentElement.children).indexOf(n)+1)+")");
    parent.postMessage({element:e.target.outerHTML,selector:path.join(" > "),x:e.clientX,y:e.clientY},"*")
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
  main.innerHTML = `<div id="surface"><div id="world"></div><div id="marquee" hidden></div><div id="hoverBox" class="hit-box" hidden></div><div id="partBox" class="hit-box" hidden></div><div id="partActions" role="toolbar" aria-label="Selection actions" hidden>${button("partAI", "sparkles", "Edit selection with AI")}${button("partDelete", "trash-2", "Delete selection")}</div></div>
<nav>${logo}<span>/</span><button id="title" title="Rename project"></button>${button("browse", "panel-left", "Project contents")}${button("decisions", "book-open", "Project decisions")}${button("workspace", "workflow", "Project overview")}</nav>
<div class="people"><div id="peers"></div>${button("share", "link", "Copy project link", true)}${avatar()}</div>
<aside>${tools.map((t) => button(...t)).join("")}<hr>${button("addItem", "plus", "Add artefact")}</aside>
<div id="zoom">${button("minus", "minus", "Zoom out")}<button id="fit" title="Fit all"></button>${button("plus", "plus", "Zoom in")}</div>
<div id="dock"><div id="runControls"><button id="locate" hidden></button><button id="followAgent" hidden></button></div><div id="status"></div>${composer()}</div>
<section id="drawer" hidden></section><div id="menu" role="menu" hidden></div>`;
  $("#addItem").onclick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    openMenu(box.left - 226, box.top - 70, null, true);
  };
  $("#surface").addEventListener(
    "pointerdown",
    (e) => {
      stopFollowing();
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
  $("#decisions").onclick = () => decisions.open();
  $("#workspace").onclick = () => studio.go();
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
  $("#fit").onclick = () => {
    stopFollowing();
    fit(p.items, true);
  };
  const surface = $("#surface");
  surface.onwheel = (e) => {
    if (composing) {
      e.preventDefault();
      return;
    }
    stopFollowing();
    const sheet = e.target.closest(".sheet");
    if (
      mode !== "hand" &&
      !space &&
      sheet &&
      sheet.scrollHeight > sheet.clientHeight &&
      !e.ctrlKey &&
      !e.metaKey &&
      Math.abs(e.deltaY) > Math.abs(e.deltaX)
    )
      return;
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
      e.target.closest("button,input,.format,.editing .paper")
    )
      return;
    const item = e.target.closest("article")?.item;
    if (item) focusPane(item);
  };
  surface.onpointerdown = start;
  surface.onpointermove = move;
  surface.onpointerup = end;
  surface.onpointercancel = cancelDrag;
  surface.onpointerleave = () => clearHover();
  surface.addEventListener(
    "scroll",
    () => {
      clearHover();
      positionPart();
    },
    true,
  );
  $("#partAI").onclick = () => {
    if (part) {
      targetAI(part.el.item, "edit", part.detail);
      clearPart();
    }
  };
  $("#partDelete").onclick = deletePart;
  tool("select");
  sync();
  const active = p.items.find((i) => i.progress);
  fit();
  startSharing();
  if (!p.items.length) $("#prompt").focus();
}
function exitLive() {
  for (const doc of document.querySelectorAll(".doc.editing"))
    editMode(doc, false);
  for (const el of document.querySelectorAll(".live,.inspecting")) {
    el.classList.remove("live");
    interactive(el, false);
  }
}
function tool(id) {
  mode = id;
  clearPart();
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
  positionPart();
  clearHover();
  shareSoon();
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
  stopFollowing();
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
  const reserve =
    (items.some((i) => i.progress) ? 48 : 0) + (refs.length ? 34 : 0);
  const left = innerWidth > 850 ? $("#drawer").offsetWidth : 0;
  const available = innerWidth - left;
  const sideSpace = p.previewComment && innerWidth <= 620 ? 32 : 144;
  const z = Math.max(
    0.06,
    Math.min(
      animate ? 2 : 1,
      (available - sideSpace) / w,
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
  if (
    composing ||
    e.button === 2 ||
    e.target.closest("#partActions,.artefact-tools")
  )
    return;
  cancelPan();
  const el = e.target.closest("article");
  const pan = space || mode === "hand" || e.button === 1;
  if (!pan && e.target.closest(".editing .paper,button,input")) return;
  if (!pan && (mode === "comment" || mode === "text"))
    return note(mode, point(e.clientX, e.clientY), el?.id);
  e.preventDefault();
  if (!pan) document.activeElement?.blur();
  clearPart();
  const body = el?.matches(".pane,.doc") && !e.target.closest("header");
  const base = { id: e.pointerId, x: e.clientX, y: e.clientY };
  if (pan) drag = { ...base, origin: { ...camera } };
  else if (!el) {
    exitLive();
    if (!e.shiftKey) {
      selected = null;
      group.clear();
    } else if (selected) group.add(selected);
    drag = { ...base, box: true, initial: new Set(group) };
    highlight();
  } else {
    if (!el.matches(".editing,.live,.inspecting")) exitLive();
    if (e.shiftKey) {
      if (selected) group.add(selected);
      if (group.has(el.id)) group.delete(el.id);
      else group.add(el.id);
      selected = null;
      highlight();
      return;
    }
    if (body || !group.has(el.id)) group.clear();
    selected = el.id;
    highlight();
    if (body) {
      if (e.detail > 1 || el.item.progress) return;
      pickAt(el, e, true);
      return;
    }
    drag = {
      ...base,
      el,
      item: el.item,
      origin: { ...el.item },
      others: [...group]
        .filter((id) => id !== el.id)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((node) => ({ node, x: node.item.x, y: node.item.y })),
    };
  }
  (drag.el || $("#surface")).setPointerCapture(e.pointerId);
}
function cancelDrag() {
  if (drag?.box) $("#marquee").hidden = true;
  if (drag?.item) {
    place(drag.el, drag.item);
    for (const entry of drag.others) place(entry.node, entry);
  }
  drag = null;
}
function marquee(e) {
  const x = Math.min(e.clientX, drag.x),
    y = Math.min(e.clientY, drag.y);
  const w = Math.abs(e.clientX - drag.x),
    h = Math.abs(e.clientY - drag.y);
  const box = $("#marquee");
  box.hidden = false;
  Object.assign(box.style, {
    left: x + "px",
    top: y + "px",
    width: w + "px",
    height: h + "px",
  });
  group = new Set(drag.initial);
  for (const el of document.querySelectorAll(
    "#world > article:not([hidden],.off-page)",
  )) {
    const r = el.getBoundingClientRect();
    if (r.left < x + w && r.top < y + h && r.right > x && r.bottom > y)
      group.add(el.id);
  }
  selected = null;
  highlight();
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
  if (!drag) {
    const el = e.target.closest("article.pane,article.doc");
    if (
      mode === "select" &&
      !space &&
      el &&
      !el.item.progress &&
      !el.matches(".live,.editing,.inspecting") &&
      !e.target.closest("header,.artefact-tools")
    )
      pickAt(el, e, false);
    else clearHover();
    return;
  }
  if (drag.id !== e.pointerId) return;
  if (drag.box) return marquee(e);
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (drag.item) {
    drag.patch = {
      x: drag.origin.x + dx / camera.z,
      y: drag.origin.y + dy / camera.z,
    };
    place(drag.el, drag.patch);
    for (const entry of drag.others) {
      entry.patch = { x: entry.x + dx / camera.z, y: entry.y + dy / camera.z };
      place(entry.node, entry.patch);
    }
  } else {
    camera.x = drag.origin.x + dx;
    camera.y = drag.origin.y + dy;
    paint();
  }
}
function end() {
  if (drag?.box) {
    $("#marquee").hidden = true;
    if (group.size === 1) {
      selected = [...group][0];
      group.clear();
    }
    highlight();
  }
  if (drag?.patch) {
    void edit(drag.item.id, drag.patch);
    for (const entry of drag.others) void edit(entry.node.id, entry.patch);
  }
  drag = null;
}
function place(el, i) {
  el.style.transform = `translate(${i.x}px,${i.y}px)`;
}
function highlight() {
  for (const el of document.querySelectorAll(
    "article.editing,article.live,article.inspecting",
  )) {
    if (el.id === selected && group.size < 2) continue;
    if (el.rich) editMode(el, false);
    else interactive(el, false);
  }
  if (selected && !group.has(selected)) group.clear();
  if (part && (part.el.id !== selected || !part.el.isConnected)) clearPart();
  for (const id of group) if (!document.getElementById(id)) group.delete(id);
  $("#world").classList.toggle("multiple", group.size > 1);
  document
    .querySelectorAll("article")
    .forEach((el) =>
      el.classList.toggle("chosen", el.id === selected || group.has(el.id)),
    );
  if (refs.length) return;
  $("#prompt").placeholder = selected
    ? "Ask Codex about this selection…"
    : "Ask Codex to build or change something…";
}
function copy(value) {
  if (!navigator.clipboard) return window.prompt("Copy this", value);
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
function focusDecision({ source }) {
  if (!studio.close()) return;
  const comment = p.items.find((i) => i.id === source?.id);
  const target = p.items.find((i) => i.id === source?.artefactId);
  if (!target && !comment) return toast("The source is no longer on the canvas.");
  if ($("#drawer").dataset.contents) closeDrawer();
  const el = target && document.getElementById(target.id);
  if (el?.rich && source.anchor) {
    const sheet = el.querySelector(".sheet");
    const { top } = el.rich.coords(el.rich.resolve(source.anchor));
    sheet.scrollTop += top - sheet.clientHeight / 2;
  }
  focusPane(target || comment);
  if (comment) document.getElementById(comment.id)?.classList.add("expanded");
}
function focusPane(item) {
  if (!item) return;
  stopFollowing();
  clearPart();
  group.clear();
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
    const nonce = newId();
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
      const toggle = action("mouse-pointer-click", "Interact on canvas", () =>
        interactive(el, !el.classList.contains("live")),
      );
      toggle.className = "switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", "false");
      toggle.setAttribute("aria-label", "Interactive mode");
      action("scan", "Inspect element", () => inspect(el));
      action("code-xml", "View code", () => editor(i));
    } else {
      const id = p.id;
      const toggle = action("pencil", "Edit document", () =>
        editMode(el, !el.classList.contains("editing")),
      );
      toggle.className = "switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", "false");
      el.rich = mountDocument(el, i, {
        send: (action, update) => api(action, { id, key: i.id, update }),
        rename: (name) =>
          api("edit", { id, key: i.id, patch: { name }, previousName: i.name }),
        person: () => ({ name: user, color: colour(session) }),
        layout: layoutComments,
        reference: (detail, edit) =>
          edit ? targetAI(el.item, "edit", detail) : attach(el.item, detail),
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
    const ai = action("sparkles", "Edit with AI", () =>
      targetAI(el.item, "edit"),
    );
    ai.className = "ai-action";

    const variation = action("files", "Create variation", () =>
      targetAI(el.item, "variation"),
    );
    variation.className = "ai-action";

    action(
      "maximize-2",
      i.kind === "doc" ? "Focus document" : "Focus pane",
      () => focusPane(i),
    );
    action("ellipsis", "More actions", (e) => {
      const box = e.currentTarget.getBoundingClientRect();
      openMenu(box.right, box.bottom, i);
    });
    const bar = document.createElement("div");
    bar.className = "artefact-tools";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Artefact actions");
    bar.append(...header.querySelectorAll("button"));
    header.append(bar);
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
    if (i.kind === "comment") {
      action("workflow", "Ask a question", () =>
        studio.fromPin(el.item),
      ).className = "question-pin";
      action("save", "Record decision", () =>
        decisions.fromComment(el.item),
      ).className = "decision-pin";
      action("check", "Resolve", () => removeItem(i, "resolved"));
    }
  }
  action("trash-2", "Delete", () => removeItem(i));
  return el;
}
function sync() {
  $("#title").textContent = p.name;
  $("#repo").innerHTML = icon("github") + escape(p.repo || "Connect GitHub");
  $("#send").disabled = !!p.busy;
  const active = p.items.find((i) => i.progress);
  const locate = $("#locate");
  locate.hidden = !p.busy;
  if (p.busy) {
    locate.innerHTML =
      icon("sparkles") + "<span></span><time></time>" + icon("scan");
    locate.title = "Go to generating pane";
    locate.onclick = () => {
      if (active) focusPane(active);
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
      if (drag?.el !== el && !drag?.others?.some((entry) => entry.node === el))
        place(el, i);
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
      if (drag?.el !== el && !drag?.others?.some((entry) => entry.node === el))
        place(el, i);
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
  const openCount = openQuestions(p).length;
  if (openCount) $("#workspace").dataset.open = openCount;
  else delete $("#workspace").dataset.open;
  decisions.sync();
  studio.sync();
  syncFollowing(active);
  renderContext();
  if ($("#drawer").dataset.contents) renderContents();
  if (selected && !p.items.some((i) => i.id === selected)) selected = null;
  highlight();
  layoutComments();
  updateProgress();
}
function route() {
  if (!studio.close()) {
    history.replaceState(null, "", "#" + p.id);
    return;
  }
  clearPart();
  group.clear();
  endSharing();
  refs = [];
  intent = null;
  composing?.finish(true);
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
  if (studio.visible()) return;
  if (e.key === "Escape" && following) {
    stopFollowing();
    return;
  }
  if (
    !p ||
    dialog.open ||
    e.target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)
  )
    return;
  if (
    (e.key === "Delete" || e.key === "Backspace") &&
    !e.repeat &&
    $("#drawer").hidden
  ) {
    if (part) {
      e.preventDefault();
      void deletePart();
      return;
    }
    if (group.size) {
      e.preventDefault();
      for (const id of group) {
        const el = document.getElementById(id);
        if (el && !el.item.progress) void removeItem(el.item);
      }
      group.clear();
      return;
    }
  }
  if (e.code === "Space") {
    stopFollowing();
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
    if (part) {
      clearPart();
      return;
    }
    cancelDrag();
    group.clear();
    exitLive();
    selected = null;
    highlight();
    tool("select");
  }
};
window.onkeyup = () => (space = false);
const events = new EventSource("./events");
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
      if (p?.id === data.id) studio.sync();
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
  if (data.action === "view") {
    receiveView(data);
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
        el.hidden = false;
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
      !following &&
      !active.progress.editing &&
      !document.activeElement.closest(".sheet") &&
      !composing &&
      !drag
    ) {
      selected = active.id;
      fit([active], true);
      highlight();
    } else if (
      empty &&
      active &&
      active.progress.owner === session &&
      !following
    )
      focusPane(active);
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
  const toggle = el.querySelector(".switch");
  toggle.setAttribute("aria-checked", String(on));
  toggle.title = on ? "Return to selection" : "Interact on canvas";
  if (on) {
    tool("select");
    selected = el.id;
    highlight();
  }
}
function stopInspection(el) {
  el.classList.remove("inspecting");
  delete el.dataset.pick;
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
  if (e.data?.action === "hit") return receiveHit(e);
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
  if (action === "focus" && !composing && el.classList.contains("live"))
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
    if (el.dataset.pick) {
      stopInspection(el);
      const ref = elementRef({ element, x, y, selector: e.data.selector });
      if (intent || refs.length) attach(i, ref);
      else targetAI(i, "edit", ref);
    } else editor(i, false, { element, x, y, selector: e.data.selector });
});
function openMenu(x, y, i, adding = false) {
  clearPart();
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
    if (i.html || i.state) {
      entry("sparkles", "Edit with AI", () => targetAI(i, "edit"));
      entry("files", "Create variation", () => targetAI(i, "variation"));
      entry("plus", "Add to prompt", () => attach(i));
      divider();
    }
    if (i.html) {
      const el = document.getElementById(i.id);
      const toggle = el.querySelector(".switch");
      entry("mouse-pointer-click", toggle.title, () =>
        interactive(el, !el.classList.contains("live")),
      );
      entry("expand", "Open preview", () => preview(i));
      entry("scan", "Inspect element", () => inspect(el));
      divider();
      entry("code-xml", "View code", () => editor(i));
      entry("copy", "Copy code", () => copy(i.html));
      entry("download", "Download HTML", () => download(i, i.html));
    }
    if (i.kind === "doc") {
      const doc = document.getElementById(i.id);
      entry(
        "pencil",
        doc.classList.contains("editing") ? "Stop editing" : "Edit document",
        () => editMode(doc, !doc.classList.contains("editing")),
      );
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
  if (kind === "pane") {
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
    const actions = document.createElement("div");
    actions.className = "element-actions";
    actions.innerHTML =
      button("editElement", "sparkles", "Edit with AI", true) +
      button("attachElement", "plus", "Add to prompt", true);
    root.insertBefore(actions, view);
    $("#editElement").onclick = () => {
      closeDrawer();
      stopInspection(document.getElementById(i.id));
      targetAI(i, "edit", elementRef(selection));
    };
    $("#attachElement").onclick = () => {
      closeDrawer();
      stopInspection(document.getElementById(i.id));
      attach(i, elementRef(selection));
    };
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
function layoutComments() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    document
      .querySelectorAll("#world > .cursor")
      .forEach((c) => c.position?.());
    if (!p) return;
    if (part?.node) positionPart();
    for (const i of p.items) {
      if (i.kind !== "comment") continue;
      const el = document.getElementById(i.id);
      if (!el) continue;
      const doc = document.getElementById(i.target);
      el.classList.toggle("on-doc", !!doc?.rich);
      let hidden = false;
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
  stopFollowing();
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
window.addEventListener("pagehide", () => {
  sendView(false, true);
  document.querySelectorAll(".doc").forEach((el) => el.rich.flush());
});

// Explicit references belong to one prompt, independently of canvas selection.
let refs = [],
  intent = null,
  mention,
  choice = 0;
function elementRef({ element, selector, x, y }) {
  const tag = element.match(/^<([\w-]+)/)?.[1] || "Element";
  return {
    kind: "element",
    label:
      tag +
      " · " +
      element
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 42),
    quote: element.slice(0, 1800),
    selector: String(selector || "").slice(-500),
    x,
    y,
  };
}
function attach(item, detail = {}, action = null) {
  stopFollowing();
  const ref = { id: item.id, ...detail };
  const same = (r) =>
    r.id === item.id &&
    (!action ? r.quote === ref.quote && r.selector === ref.selector : true);
  if (action) {
    intent = action;
    refs = [ref, ...refs.filter((r) => !same(r))].slice(0, 6);
    selected = item.id;
    highlight();
  } else if (!refs.some(same)) {
    if (refs.length >= 6) return toast("You can attach up to six references.");
    refs.push(ref);
  }
  hidePicker();
  renderContext();
  $("#prompt").focus({ preventScroll: true });
}
function targetAI(item, action, detail) {
  attach(item, detail, action);
}
function clearContext() {
  refs = [];
  intent = null;
  if ($("#refs")) {
    renderContext();
    highlight();
  }
}
function renderContext() {
  const row = $("#refs");
  if (!row) return;
  row.replaceChildren();
  const output = $("#output");
  output.hidden = !!intent;
  $("#prompt").placeholder =
    intent === "variation"
      ? "What should change in this variation?"
      : intent === "edit"
        ? "What should Codex change?"
        : refs.length
          ? "Ask Codex about these references…"
          : "Ask Codex to build or change something…";
  refs.forEach((ref, k) => {
    const item = p.items.find((i) => i.id === ref.id);
    const name = item?.name || "Removed artefact";
    const b = document.createElement("button");
    b.className = "ref";
    const label = ref.label || name;
    const action =
      !k && intent ? (intent === "edit" ? "Edit" : "Variation") : "";
    b.title = "Remove " + name + (ref.label ? " · " + ref.label : "");
    b.innerHTML =
      (action ? "<b>" + action + "</b>" : "") +
      icon(
        ref.kind === "element"
          ? "scan"
          : item?.kind === "doc"
            ? "file-text"
            : "frame",
      ) +
      "<span>" +
      escape(label) +
      "</span>" +
      icon("x");
    b.onclick = () => {
      refs.splice(k, 1);
      if (!k) intent = null;
      renderContext();
      highlight();
    };
    row.append(b);
  });
}
function wireContext(input) {
  input.insertAdjacentHTML(
    "beforebegin",
    '<div id="picker" hidden></div><div id="refs"></div>',
  );
  $("#dock footer").insertAdjacentHTML(
    "afterbegin",
    button("attach", "plus", "Add context (@)"),
  );
  $("#attach").onclick = () =>
    $("#picker").hidden ? showPicker("") : hidePicker();
  input.oninput = () => {
    const m = input.value
      .slice(0, input.selectionStart)
      .match(/(?:^|\s)@([^@\n]*)$/);
    if (!m) return hidePicker();
    showPicker(m[1], input.selectionStart - m[1].length - 1);
  };
}
function hidePicker() {
  mention = null;
  if ($("#picker")) $("#picker").hidden = true;
}
function showPicker(filter, start) {
  const picker = $("#picker");
  const input = $("#prompt");
  mention = start;
  choice = 0;
  picker.hidden = false;
  picker.innerHTML = "<small>Add context</small>";
  function option(glyph, label, fn) {
    const b = document.createElement("button");
    b.innerHTML = icon(glyph) + "<span>" + escape(label) + "</span>";
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      if (mention != null)
        input.setRangeText("", mention, input.selectionStart, "end");
      hidePicker();
      fn();
    };
    picker.append(b);
  }
  for (const i of p.items
    .filter((i) => i.html || i.state)
    .sort((a, b) => Number(b.id === selected) - Number(a.id === selected))) {
    const matches = i.name.toLowerCase().includes(filter.toLowerCase());
    if (matches)
      option(i.html ? "frame" : "file-text", i.name, () => attach(i));
    if (i.html && matches)
      option("scan", "Pick element in " + i.name, () => {
        const el = document.getElementById(i.id);
        exitLive();
        focusPane(i);
        inspect(el);
        el.dataset.pick = "true";
        toast(
          intent || refs.length
            ? "Click an element to add it as context."
            : "Click an element to edit it with Codex.",
        );
      });
    if (i.state) {
      const lines = i.text.split("\n");
      lines.forEach((line, n) => {
        const h = line.match(/^(#{1,3}) (.+)/);
        if (
          !h ||
          (!matches && !h[2].toLowerCase().includes(filter.toLowerCase()))
        )
          return;
        let end = n + 1;
        while (
          end < lines.length &&
          (lines[end].match(/^(#+) /)?.[1].length || 9) > h[1].length
        )
          end++;
        option("heading-2", h[2] + " · " + i.name, () =>
          attach(i, {
            kind: "section",
            label: h[2].slice(0, 80),
            line: n + 1,
            quote: lines.slice(n, end).join("\n").slice(0, 2200),
          }),
        );
      });
    }
  }
  if (!picker.querySelector("button"))
    picker.insertAdjacentHTML(
      "beforeend",
      "<p>No matching designs or documents</p>",
    );
  picker.querySelector("button")?.classList.add("current");
  input.focus();
}
function contextKey(e) {
  const picker = $("#picker");
  if (!picker || picker.hidden || e.isComposing) return false;
  const options = [...picker.querySelectorAll("button")];
  if (e.key === "Escape") {
    hidePicker();
    e.stopPropagation();
    return true;
  }
  if (!options.length && e.key === "Enter") {
    e.preventDefault();
    hidePicker();
    return true;
  }
  if (!options.length || !["Enter", "ArrowUp", "ArrowDown"].includes(e.key))
    return false;
  e.preventDefault();
  if (e.key === "Enter") options[choice].click();
  else {
    options[choice].classList.remove("current");
    choice =
      (choice + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
      options.length;
    options[choice].classList.add("current");
    options[choice].scrollIntoView({ block: "nearest" });
  }
  return true;
}
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#picker,#prompt,#attach")) hidePicker();
});

// Only viewport coordinates and document scroll positions are shared.
// Followers never rebroadcast a leader's movements as their own.
const peers = new Map();
let following,
  sharing,
  shareTimer,
  seq = 0,
  followedItem;
function startSharing() {
  $("#surface").addEventListener("scroll", shareSoon, true);
  $("#surface").addEventListener("beforeinput", stopFollowing, true);
  $("#followAgent").onclick = () => toggleFollow("agent");
  sharing = setInterval(() => {
    for (const [id, peer] of peers)
      if (Date.now() - peer.seen > 16000) {
        if (id === following) stopFollowing();
        peers.delete(id);
        renderPeers();
      }
    sendView();
  }, 5000);
  sendView(true);
}
function endSharing() {
  if (sharing && p) sendView(false, true);
  clearInterval(sharing);
  sharing = null;
  clearTimeout(shareTimer);
  shareTimer = null;
  following = null;
  followedItem = null;
  peers.clear();
  cancelPan();
}
function shareSoon() {
  if (!sharing || shareTimer || following) return;
  shareTimer = setTimeout(() => {
    shareTimer = null;
    sendView();
  }, 85);
}
function sendView(join = false, leave = false) {
  if (!p || !sharing || !camera) return;
  const scrolls = {};
  for (const doc of document.querySelectorAll("article.doc")) {
    const sheet = doc.querySelector(".sheet");
    if (sheet?.scrollTop) scrolls[doc.id] = sheet.scrollTop;
  }
  void api("view", {
    user,
    session,
    seq: ++seq,
    join,
    leave,
    following: !!following,
    ...point(innerWidth / 2, innerHeight / 2),
    z: camera.z,
    scrolls,
  }).catch(() => {});
}
function receiveView(data) {
  if (!sharing || p?.id !== data.id || session === data.session) return;
  const previous = peers.get(data.session);
  if (previous && previous.seq >= data.seq) return;
  if (data.leave) {
    peers.delete(data.session);
    if (data.session === following) stopFollowing();
    renderPeers();
    return;
  }
  peers.set(data.session, { ...data, seen: Date.now() });
  if (
    !previous ||
    previous.user !== data.user ||
    previous.following !== data.following
  )
    renderPeers();
  if (data.join && !following) shareSoon();
  if (following === data.session) {
    if (data.following) return stopFollowing();
    followView(data, 105);
  }
}
function followView(view, duration) {
  const z = view.z;
  fly(
    { x: innerWidth / 2 - view.x * z, y: innerHeight / 2 - view.y * z, z },
    undefined,
    duration,
  );
  for (const doc of document.querySelectorAll("article.doc")) {
    const sheet = doc.querySelector(".sheet");
    if (sheet) sheet.scrollTop = view.scrolls[doc.id] || 0;
  }
}
function stopFollowing() {
  if (!following) return;
  following = null;
  followedItem = null;
  cancelPan();
  if (!p || !$("#peers")) return;
  syncFollowing(p.items.find((i) => i.progress));
  renderPeers();
  shareSoon();
}
function toggleFollow(id) {
  if (following === id) return stopFollowing();
  if (composing) return;
  stopFollowing();
  following = id;
  if (id !== "agent") followView(peers.get(id), 320);
  renderPeers();
  syncFollowing(p.items.find((i) => i.progress));
  sendView();
}
function renderPeers() {
  const people = $("#peers");
  people.replaceChildren();
  for (const [id, peer] of peers) {
    const b = document.createElement("button");
    const watching = following === id;
    b.disabled = peer.following;
    b.title = watching ? "Stop following " + peer.user : "Follow " + peer.user;
    b.setAttribute("aria-pressed", String(watching));
    b.style.setProperty("--peer", colour(id));
    b.textContent = watching
      ? "Following " + peer.user + " ×"
      : peer.user
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => s[0])
          .join("")
          .toUpperCase();
    b.onclick = () => toggleFollow(id);
    people.append(b);
  }
}
function syncFollowing(active) {
  const btn = $("#followAgent");
  if (!p.busy && following === "agent") {
    following = null;
    followedItem = null;
    shareSoon();
  }
  const enabled = following === "agent";
  btn.hidden = !p.busy;
  btn.textContent = enabled ? "Stop following" : "Follow Codex";
  btn.setAttribute("aria-pressed", String(enabled));
  for (const doc of document.querySelectorAll("article.doc"))
    doc.rich?.follow(enabled && active?.id === doc.id);
  if (enabled && active && followedItem !== active.id) {
    followedItem = active.id;
    fit([active], true);
  }
}

// Selection lives in the parent canvas. Inactive previews stay inert even when
// the selected element is a link or has its own pointer handlers.
let group = new Set(),
  part,
  probe = 0,
  pendingPick;
const labels = {
  h1: "Heading",
  h2: "Heading",
  h3: "Heading",
  h4: "Heading",
  p: "Text",
  li: "List item",
  div: "Container",
  section: "Section",
  span: "Text",
  a: "Link",
  img: "Image",
  svg: "Graphic",
  button: "Button",
  input: "Input",
  blockquote: "Quote",
  nav: "Navigation",
  main: "Main",
};
function editMode(el, on) {
  clearPart();
  if (on) {
    exitLive();
    tool("select");
    selected = el.id;
    highlight();
  }
  el.classList.toggle("editing", on);
  const toggle = el.querySelector(".switch");
  toggle.setAttribute("aria-checked", String(on));
  toggle.title = on ? "Stop editing" : "Edit document";
  el.rich.setEditing(on);
}
function clearHover() {
  probe++;
  if ($("#hoverBox")) $("#hoverBox").hidden = true;
}
function clearPart() {
  clearHover();
  pendingPick = null;
  part = null;
  if ($("#partBox")) $("#partBox").hidden = $("#partActions").hidden = true;
}
function pickAt(el, e, commit) {
  if (el.rich) {
    const block = el.rich.block(e.target);
    if (!block) return clearHover();
    return drawHit({ el, ...block }, commit);
  }
  const f = el.querySelector("iframe");
  if (!f) return clearHover();
  const box = f.getBoundingClientRect(),
    request = ++probe;
  if (commit) pendingPick = request;
  f.contentWindow.postMessage(
    {
      action: "probe",
      request,
      commit,
      x: (e.clientX - box.left) / camera.z,
      y: (e.clientY - box.top) / camera.z,
    },
    "*",
  );
}
function receiveHit(e) {
  const { request, rect, element, selector, x, y, tag } = e.data;
  const commit = pendingPick != null && request === pendingPick;
  if ((request !== probe && !commit) || !p || mode !== "select" || space)
    return;
  const f = Array.from(
    document.querySelectorAll(
      ".pane:not(.live,.inspecting) iframe:not(.stream-frame)",
    ),
  ).find((n) => n.contentWindow === e.source);
  if (!f) return;
  const el = f.closest("article");
  if (commit) pendingPick = null;
  if (
    !Array.isArray(rect) ||
    rect.length !== 4 ||
    !rect.every(Number.isFinite) ||
    typeof element !== "string" ||
    typeof selector !== "string"
  )
    return clearHover();
  if (commit && el.id !== selected) return;
  drawHit(
    {
      el,
      rect,
      label: labels[tag] || "Element",
      detail: elementRef({ element, selector, x, y }),
      selector,
      element,
      original: el.item.html,
    },
    commit,
  );
}
function drawHit(hit, commit) {
  if (commit) {
    part = hit;
    clearHover();
    positionPart();
  } else if (
    part?.el === hit.el &&
    (hit.node ? part.node === hit.node : hit.selector === part.selector)
  )
    clearHover();
  else positionHit(hit, $("#hoverBox"));
}
function positionHit(hit, box) {
  const r = hit.el.getBoundingClientRect();
  const [x, y, w, h] = hit.rect || [0, 0, 0, 0];
  const target = hit.node?.getBoundingClientRect();
  const left = Math.max(r.left, target?.left ?? r.left + x * camera.z);
  const top = Math.max(r.top, target?.top ?? r.top + y * camera.z);
  const right = Math.min(r.right, target?.right ?? r.left + (x + w) * camera.z);
  const bottom = Math.min(
    r.bottom,
    target?.bottom ?? r.top + (y + h) * camera.z,
  );
  box.hidden =
    right <= left ||
    bottom <= top ||
    right < 0 ||
    left > innerWidth ||
    bottom < 0 ||
    top > innerHeight;
  if (box.hidden) return;
  box.dataset.label = hit.label;
  box.classList.toggle("block-label", !!hit.node && left > 95);
  Object.assign(box.style, {
    left: left + "px",
    top: top + "px",
    width: right - left + "px",
    height: bottom - top + "px",
  });
  return { left, top, right, bottom };
}
function positionPart() {
  if (!part) return;
  if (
    !part.el.isConnected ||
    (part.node && !part.node.isConnected) ||
    part.el.item.progress
  )
    return clearPart();
  const rect = positionHit(part, $("#partBox")),
    bar = $("#partActions");
  bar.hidden = !rect;
  if (!rect) return;
  bar.style.left =
    Math.max(
      8,
      Math.min(
        innerWidth - bar.offsetWidth - 8,
        (rect.left + rect.right - bar.offsetWidth) / 2,
      ),
    ) + "px";
  const limit = $("#dock").getBoundingClientRect().top - 50;
  bar.style.top =
    Math.max(
      8,
      Math.min(
        limit,
        rect.bottom + 10 < limit ? rect.bottom + 10 : rect.top - 50,
      ),
    ) + "px";
}
async function deletePart() {
  if (!part) return;
  const { el, node, element, selector, original, label, detail } = part;
  const id = p.id,
    key = el.id;
  clearPart();
  if (el.item.progress) return;
  function forgetSelection() {
    if (p?.id !== id) return;
    const index = refs.findIndex(
      (ref) =>
        ref.id === key &&
        ref.quote === detail.quote &&
        ref.selector === detail.selector &&
        ref.line === detail.line,
    );
    if (index < 0) return;
    refs.splice(index, 1);
    if (index === 0) intent = null;
    renderContext();
  }
  if (node) {
    if (el.rich.block(node)?.detail.quote !== detail.quote)
      return toast("This block changed. Select it again.");
    const restore = el.rich.removeBlock(node);
    if (restore) {
      forgetSelection();
      showUndo({ name: label }, "deleted", 10000, restore);
    }
    return;
  }
  // Work on an inert copy of the saved source. Never save the injected
  // inspection bridge or runtime DOM, and never delete a mismatched sibling.
  const doc = new DOMParser().parseFromString(original, "text/html");
  let target;
  try {
    target = doc.body.querySelector(":scope > " + selector);
  } catch {}
  if (!target || resolveAssets(target.outerHTML) !== element) {
    toast(
      "This element is generated at runtime. Use Edit with AI to remove it.",
    );
    return;
  }
  target.remove();
  const html =
    (doc.doctype ? "<!doctype html>\n" : "") + doc.documentElement.outerHTML;
  await api("edit", { id, key, patch: { html }, previous: original });
  forgetSelection();
  showUndo({ name: label }, "deleted", 10000, () =>
    api("edit", { id, key, patch: { html: original }, previous: html }),
  );
}
