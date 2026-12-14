import { setTimeout as delay } from "node:timers/promises";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { initialise, mergeDocument, documentStream } from "./documents.mjs";
import { createServer } from "node:http";
import { isIPv4 } from "node:net";
import { readFileSync, mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { randomUUID as uid } from "node:crypto";
import { samples } from "./samples.mjs";
import { design, context } from "./agent.mjs";
import { decisionContext, recordDecision, retireDecision } from "./decisions.mjs";
import { mutateQuestion } from "./questions.mjs";
import { savePlan, crystallise } from "./planning.mjs";
const editorBundle = buildSync({
  entryPoints: [fileURLToPath(new URL("./rich.js", import.meta.url))],
  bundle: true,
  tsconfigRaw: {},
  format: "esm",
  minify: true,
  write: false,
}).outputFiles[0].contents;
const preview = process.argv.includes("--preview");
const lan = preview && process.env.FORMA_PREVIEW_HOST;
if (lan && (!isIPv4(lan) || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(lan)))
  throw Error("Use a private IPv4 address for the disposable preview.");
let port = Number(process.env.PORT || (preview ? 0 : 4681));
const dir = process.env.STUDIO_DIR || homedir() + "/.forma-canvas";
if (!preview) mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(preview ? ":memory:" : dir + "/studio.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,data TEXT)");
const projects = new Map(
  db
    .prepare("SELECT data FROM projects")
    .all()
    .map((row) => {
      const p = JSON.parse(row.data);
      return [p.id, p];
    }),
);
const clients = new Set();
function broadcast(update) {
  for (const client of clients)
    client.write("data: " + JSON.stringify(update) + "\n\n");
}
function persist(p) {
  p.time = Date.now();
  db.prepare("INSERT OR REPLACE INTO projects VALUES (?,?)").run(
    p.id,
    JSON.stringify(p),
  );
  projects.set(p.id, p);
}
function save(p) {
  persist(p);
  broadcast({ project: p });
  return p;
}
function create(name, items = [], example = false) {
  return save({ name, id: uid(), items, example, repo: "" });
}
if (!projects.size)
  for (const [name, html] of samples.reverse())
    create(name, [{ id: uid(), kind: "pane", name, html, x: 0, y: 0 }], true);
function failed(p, item, message) {
  p.busy = false;
  p.error = message;
  delete p.planning;
  if (item) {
    delete item.progress;
    if (!item.html && !item.state) item.failure = message;
  }
}
for (const p of projects.values()) {
  if (p.items.some((i) => i.kind === "doc" && !i.state)) {
    p.items.forEach(initialise);
    persist(p);
  }
  if (p.busy) {
    failed(
      p,
      p.items.find((i) => i.progress),
      "Generation interrupted. Please retry.",
    );
    save(p);
  }
}
function begin(p, b) {
  if (p.busy) throw Error("A generation is already running");
  const retry = p.items.find((i) => i.failure && i.id === b.retry);
  const prompt = retry?.prompt || b.prompt;
  if (typeof prompt !== "string" || !prompt.trim())
    throw Error("Enter a prompt");
  const references = retry?.references ?? b.references ?? [];
  if (
    !Array.isArray(references) ||
    references.length > 6 ||
    JSON.stringify(references).length > 19000
  )
    throw Error("Choose up to six short references.");
  const linked = references.map((ref) => {
    const item = p.items.find((i) => i.id === ref?.id && (i.html || i.state));
    if (!item)
      throw Error("A reference was removed. Please update the prompt.");
    if (
      ref.kind &&
      !(item.html
        ? ref.kind === "element"
        : ["selection", "section"].includes(ref.kind))
    )
      throw Error("Invalid reference type");
    return item;
  });
  const intent = retry?.intent ?? b.intent;
  if (intent && (!["edit", "variation"].includes(intent) || !linked.length))
    throw Error("Select an artefact first.");
  const selected = intent ? linked[0].id : retry ? retry.source : b.selected;
  const chosen = p.items.find((i) => i.id === selected);
  const source = chosen?.target?.split(" ")[0] || selected;
  const output = intent
    ? linked[0].kind
    : retry?.output || (["doc", "pane"].includes(b.output) ? b.output : "auto");
  const candidates = p.items
    .filter((i) => i.html || i.state)
    .reverse()
    .sort((a, b) => Number(b.id === source) - Number(a.id === source));
  // Only complete sources are eligible for replacement. Bound the total context
  // sent to Codex and prioritise the selected artefact.
  let budget = 140000;
  const priority = new Set(linked.map((i) => i.id));
  candidates.sort(
    (a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)),
  );
  budget -= JSON.stringify(references).length;
  const snapshots = [];
  for (const i of candidates) {
    const content = i.html || i.text || "";
    const cost = JSON.stringify(content).length + 240;
    if (cost > budget) {
      if (priority.has(i.id))
        throw Error(
          "The attached artefacts are too large together. Remove a reference or shorten the source.",
        );
      continue;
    }
    budget -= cost;
    snapshots.push({ ...i });
  }
  const draft = retry || {
    id: uid(),
    kind: "pane",
    prompt,
    source,
    intent,
    references,
    output,
    name: prompt.slice(0, 64),
    x: Math.max(
      0,
      ...candidates.map((i) => i.x + (i.kind === "doc" ? 880 : 1080)),
    ),
    y: candidates[0]?.y || 0,
  };
  const progress = {
    started: Date.now(),
    stage: p.repo ? "Reading GitHub files" : "Connecting to Codex",
    chars: 0,
    owner: b.session,
  };
  delete draft.failure;
  if (!snapshots.length || retry) {
    if (!retry) p.items.push(draft);
    draft.progress = progress;
  } else p.planning = progress;
  Object.assign(p, { busy: true, error: "", prompt, runRepo: p.repo });
  save(p);
  void run(p, draft, snapshots, source, progress);
  return p;
}
async function run(p, draft, snapshots, source, status) {
  let item,
    base,
    writer,
    latest,
    clock,
    failure,
    sent = 0,
    displayed = 0;
  function destination(result) {
    if (item) return;
    base = result.ref === null ? null : snapshots[result.ref - 1];
    if (result.ref !== null && (!base || base.kind !== result.kind))
      throw Error("Invalid edit target");
    if (
      draft.intent &&
      (result.kind !== draft.output ||
        (draft.intent === "edit" ? base?.id !== source : result.ref !== null))
    )
      throw Error("Codex chose a different destination. Please retry.");
    if (base) {
      item = p.items.find((i) => i.id === base.id);
      if (!item) throw Error("The selected artefact was removed");
      if (item.html !== base.html) {
        item = null;
        throw Error("The design changed. Please retry.");
      }
      p.items = p.items.filter((i) => i !== draft);
    } else {
      item = draft;
      if (!p.items.includes(item)) p.items.push(item);
      if (result.kind === "doc") {
        item.kind = "doc";
        item.text = "";
        initialise(item);
      }
    }
    delete p.planning;
    status.editing = !!base;
    status.routed = true;
    item.progress = status;
    if (item.kind === "doc") {
      writer = documentStream(base || item, (update) => {
        mergeDocument(item, update);
        broadcast({
          action: "document",
          id: p.id,
          key: item.id,
          update,
          text: item.text,
          agent: true,
        });
      });
    }
    save(p);
  }
  function advance(minimum = 0) {
    if (!latest || failure) return;
    try {
      destination(latest);
      const content = latest.content;
      if (!writer) {
        // CSS and metadata aren't visible until the body starts.
        const body = content.match(/<body[^>]*>/i);
        if (!body) return;
        displayed = Math.max(displayed, body.index + body[0].length);
      }
      const remaining = content.length - displayed;
      if (remaining <= 0) return;
      const step = Math.max(
        minimum,
        writer ? 1 : 40,
        Math.ceil(remaining / (writer ? 14 : 5)),
      );
      displayed += Math.min(step, remaining);
      if (writer) {
        if (
          !base &&
          content.slice(0, displayed).includes("\n") &&
          item.name === draft.prompt.slice(0, 64)
        ) {
          item.name = content.split("\n")[0].slice(2, 122).trim();
          save(p);
        }
        writer.write(content.slice(0, displayed));
      } else status.preview = content.slice(0, displayed);
      if (Date.now() - sent >= 100 || displayed === content.length) {
        sent = Date.now();
        broadcast({
          action: "progress",
          id: p.id,
          key: item.id,
          progress: status,
        });
      }
    } catch (error) {
      failure = error;
    }
  }
  function progress(stage, chars = 0, partial) {
    if (chars < status.chars || failure) return;
    if (stage === "Drawing illustration" && stage !== status.stage && item) {
      broadcast({
        action: "progress",
        id: p.id,
        key: item.id,
        progress: { ...status, stage, chars },
      });
    }
    Object.assign(status, { stage, chars });
    if (partial) {
      latest = partial;
      if (!clock) {
        advance();
        clock = setInterval(advance, writer ? 32 : 50);
      }
    } else
      broadcast({
        action: "progress",
        id: p.id,
        key: draft.progress ? draft.id : null,
        progress: status,
      });
  }
  try {
    const repo = p.repo ? await context(p.repo, draft.prompt) : null;
    progress("Connecting to Codex");
    const result = await design(
      {
        prompt: draft.prompt,
        output: draft.output,
        project: p.name,
        assets: (p.assets || []).map((a) => a.name),
        selected: source,
        intent: draft.intent,
        references: draft.references,
        decisions: decisionContext(p),
        artefacts: snapshots.map(({ kind, id, name, text, html }, idx) => ({
          ref: idx + 1,
          id,
          kind,
          name,
          content: html || text,
        })),
        notes: p.items.filter((i) => i.kind === "text" || i.kind === "comment"),
        repo,
      },
      progress,
    );
    if (failure) throw failure;
    destination(result);
    if (result.kind !== item.kind || (latest && result.ref !== latest.ref))
      throw Error("Codex changed the target. Please retry.");
    // A hosted transport may coalesce the last few chunks into the final
    // response. Drain any outstanding text at a bounded pace before committing.
    clearInterval(clock);
    latest = result;
    const frames = writer ? 56 : 16;
    for (let n = frames; n > 0 && displayed < result.content.length; n--) {
      advance(Math.ceil((result.content.length - displayed) / n));
      if (failure) throw failure;
      if (!writer && !status.preview) break;
      if (displayed < result.content.length) await delay(writer ? 32 : 48);
    }
    if (writer) {
      writer.write(result.content, true);
      if (!base || item.name === base.name)
        item.name = result.content
          .split("\n", 1)[0]
          .slice(2)
          .trim()
          .slice(0, 120);
    } else {
      if (base && item.html !== base.html)
        throw Error(
          "Someone edited the design. Their edits were kept. Please retry.",
        );
      item.html = result.content;
      if (!base)
        item.name = item.html.match(/<title>(.*?)<\/title>/i)?.[1] || item.name;
    }
    for (const asset of result.assets || []) {
      p.assets ??= [];
      if (p.assets.length < 40 && !p.assets.some((a) => a.name === asset.name))
        p.assets.push(asset);
    }
    delete item.progress;
    if (repo && p.repo === p.runRepo) {
      p.sha = repo.sha;
      p.files = repo.files.map((f) => f.path);
    }
  } catch (e) {
    writer?.rollback();
    if (item === draft && item.kind === "doc" && !item.text.trim()) {
      item.kind = "pane";
      delete item.state;
      delete item.text;
    }
    const target = item || p.items.find((i) => i === draft);
    failed(p, target, e.message.slice(0, 450));
  } finally {
    clearInterval(clock);
    delete p.planning;
    p.busy = false;
    save(p);
  }
}
// Retain the original object briefly so undo keeps IDs, anchors and stacking order.
// Only the deleting client receives the undo handle, never the project stream.
const removals = new Map();
const order = new WeakMap();
let sequence = 0;
function removeItem(project, key) {
  const item = project.items.find((i) => i.id === key);
  if (!item) throw Error("Item was already removed");
  if (item.progress) throw Error("Generation in progress");
  for (const current of project.items)
    if (!order.has(current)) order.set(current, sequence++);
  project.items = project.items.filter((i) => i !== item);
  save(project);
  const undo = uid();
  const duration = 10000;
  // Allow the last click before the countdown ends to make the round trip.
  const timer = setTimeout(() => removals.delete(undo), duration + 2000);
  removals.set(undo, { project, item, timer });
  return { undo, duration };
}
function restoreItem(project, undo) {
  const record = removals.get(undo);
  if (!record || record.project !== project)
    throw Error("Undo is no longer available");
  const { item, timer } = record;
  const index = project.items.findIndex(
    (i) => !order.has(i) || order.get(i) > order.get(item),
  );
  project.items.splice(index < 0 ? project.items.length : index, 0, item);
  clearTimeout(timer);
  removals.delete(undo);
}
async function mutate(b) {
  if (preview && ["verify", "connect", "generate"].includes(b.action))
    throw Error("GitHub and Codex are off in the disposable preview.");
  if (b.action === "verify") {
    const { sha } = await context(b.repo);
    return { sha };
  }
  if (b.action === "create") return create(b.name);
  const p = projects.get(b.id);
  if (!p) throw Error("Project unavailable");
  switch (b.action) {
    case "awareness":
    case "document": {
      const item = p.items.find((i) => i.id === b.key && i.kind === "doc");
      if (!item) throw Error("Document no longer exists");
      if (
        typeof b.update !== "string" ||
        b.update.length > (b.action === "awareness" ? 4096 : 500000)
      )
        throw Error("Invalid update");
      if (b.action === "document") {
        mergeDocument(item, b.update);
        persist(p);
      }
      broadcast({
        action: b.action,
        id: p.id,
        key: item.id,
        update: b.update,
        text: b.action === "document" ? item.text : undefined,
      });
      return;
    }
    case "view": {
      const { x, y, z, session, user, seq, scrolls } = b;
      if (
        ![x, y, z].every(Number.isFinite) ||
        z < 0.05 ||
        z > 4.01 ||
        !Number.isSafeInteger(seq) ||
        typeof session !== "string" ||
        !/^[a-f0-9-]{36}$/.test(session) ||
        typeof user !== "string" ||
        user.length > 80
      )
        throw Error("Invalid view");
      const offsets = {};
      for (const doc of p.items) {
        const value = scrolls?.[doc.id];
        if (doc.state && Number.isFinite(value) && value > 0)
          offsets[doc.id] = value;
      }
      broadcast({
        action: "view",
        id: p.id,
        x,
        y,
        z,
        session,
        user,
        seq,
        scrolls: offsets,
        join: b.join === true,
        leave: b.leave === true,
        following: b.following === true,
      });
      return;
    }
    case "cursor":
      broadcast({
        action: "cursor",
        id: p.id,
        session: b.session,
        user: b.user,
        ...(typeof b.anchor === "string" &&
        b.anchor.length <= 500 &&
        typeof b.target === "string" &&
        b.target.length <= 40
          ? { anchor: b.anchor, target: b.target }
          : {}),
        x: b.x,
        y: b.y,
      });
      return;
    case "connect": {
      const info = b.repo ? await context(b.repo) : null;
      p.repo = b.repo;
      p.sha = info?.sha;
      p.files = info?.files.map((f) => f.path);
      break;
    }
    case "rename":
      if (typeof b.name !== "string" || !b.name.trim()) throw Error("Give the project a name.");
      p.name = b.name;
      break;
    case "generate":
      return begin(p, b);
    case "createQuestion":
    case "addOption":
    case "proposeAnswer":
    case "challengeAnswer":
    case "agreeAnswer":
    case "setBlocking":
      mutateQuestion(p, b);
      break;
    case "savePlan":
      savePlan(p, b);
      break;
    case "crystallise":
      crystallise(p, b);
      break;
    case "recordDecision":
      recordDecision(p, b);
      break;
    case "retireDecision":
      retireDecision(p, b);
      break;
    case "remove":
      return removeItem(p, b.key);
    case "restore":
      restoreItem(p, b.undo);
      break;
    case "add":
      const added = { ...b.item, id: uid() };
      if (added.kind === "doc") {
        added.state = p.items.find(
          (i) => i.kind === "doc" && i.id === b.copyOf,
        )?.state;
        initialise(added);
      }
      p.items.push(added);
      break;
    case "edit": {
      const item = p.items.find((i) => i.id === b.key);
      if (!item) throw Error("Item was removed");
      if (
        (b.previousName !== undefined && item.name !== b.previousName) ||
        (b.previous !== undefined &&
          b.previous !== (item.kind === "doc" ? item.text : item.html))
      )
        throw Error(
          "Someone edited this item. Copy your draft before reopening it.",
        );
      if (
        (item.kind === "pane" || item.kind === "doc") &&
        Number.isFinite(b.patch.x) &&
        Number.isFinite(b.patch.y)
      ) {
        for (const note of p.items)
          if (note.target?.startsWith(item.id)) {
            note.x += b.patch.x - item.x;
            note.y += b.patch.y - item.y;
          }
      }
      Object.assign(item, b.patch);
      if (item.kind === "doc" && b.patch.text !== undefined) {
        delete item.state;
        initialise(item);
      }
      break;
    }
    default:
      throw Error("Unknown action");
  }
  return save(p);
}
const previewId = preview ? await seedDecisionPreview() : null;

async function seedDecisionPreview() {
  const [, html] = samples.find(([name]) => name === "Workflow analytics");
  const pane = { id: uid(), kind: "pane", name: "Run outcomes", html, x: 0, y: 0 };
  const question = {
    id: uid(), kind: "comment", author: "Sam", target: pane.id,
    text: "Two timeouts, then a success. Is that 33% or 100%?",
    x: 520, y: 205,
  };
  const duration = {
    id: uid(), kind: "comment", author: "Jo", target: pane.id,
    text: "Does the duration include time spent waiting between attempts?",
    x: 736, y: 182,
  };
  const project = create("Workflow analytics", [pane, question, duration]);
  project.previewComment = duration.id;
  const { id } = project;
  await mutate({
    action: "recordDecision", id, author: "Morgan",
    statement: "Count each run once in the customer overview.",
    reason: "Customers want to know whether the order went through. Keep failed attempts visible in run history for people diagnosing timeouts.",
    commentId: question.id, expectedText: question.text,
  });
  await mutate({ action: "remove", id, key: question.id });
  await mutate({
    action: "createQuestion", id, author: "Jo", title: duration.text, blocking: true,
    commentId: duration.id, expectedText: duration.text, comparison: "duration",
    options: [
      { label: "Show execution time only", detail: "Sum the time spent executing each attempt, excluding the waits." },
      { label: "Include retry waits in delivery time", detail: "Count from the first attempt to the final outcome, including waits." },
    ],
  });
  const metric = uid(), history = uid(), dashboard = uid();
  const decision = project.decisions[0].id;
  savePlan(project, {
    revision: 0,
    intent: "Show customers whether their orders arrived and how long they took, even when a workflow retries.",
    acceptance: "Two timeouts and a successful retry count as one successful run. History shows all three attempts. The overview labels duration according to the agreed definition.",
    steps: [
      {
        id: metric, title: "Calculate run outcomes",
        detail: "Group attempts by run ID and calculate the final status and agreed duration.",
        dependsOn: [], artefactIds: [], decisionIds: [decision],
      },
      {
        id: history, title: "Expose retry history",
        detail: "Keep timestamps for every attempt and each delay so support can diagnose timeouts.",
        dependsOn: [], artefactIds: [], decisionIds: [decision],
      },
      {
        id: dashboard, title: "Update the customer overview",
        detail: "Use the run totals and duration label. Link the summary to the attempt history.",
        dependsOn: [metric, history], artefactIds: [pane.id], decisionIds: [],
      },
      {
        id: uid(), title: "Verify a recovered run",
        detail: "Use a run with 1.24 seconds of work and 7 seconds of retry waits. Verify both the headline figures and the detail.",
        dependsOn: [dashboard], artefactIds: [], decisionIds: [],
      },
    ],
  });
  save(project);
  return id;
}

const assets = {
  "/": "text/html",
  "/app.js": "text/javascript",
  "/epic.js": "text/javascript",
  "/studio.js": "text/javascript",
  "/studio.css": "text/css",
  "/questions.js": "text/javascript",
  "/questions.css": "text/css",
  "/plan.js": "text/javascript",
  "/plan.css": "text/css",
  "/handover.js": "text/javascript",
  "/handover.css": "text/css",
  "/decisions.js": "text/javascript",
  "/decision-story.js": "text/javascript",
  "/decisions.css": "text/css",
  "/decision-story.css": "text/css",
  "/style.css": "text/css",
  "/icons.svg": "image/svg+xml",
  "/dm.woff2": "font/woff2",
};
createServer(async (req, res) => {
  try {
    const host = req.headers.host;
    if (lan) {
      const prefix = "/" + previewId;
      const subnet = lan.slice(0, lan.lastIndexOf(".") + 1);
      if (host !== lan + ":" + port || !req.socket.remoteAddress.startsWith(subnet) ||
          !req.url.startsWith(prefix + "/")) return res.writeHead(404).end();
      if (req.method === "POST" && !req.headers.origin) return res.writeHead(403).end();
      req.url = req.url.slice(prefix.length);
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader("Cache-Control", "no-store");
    } else if (!["localhost:" + port, "127.0.0.1:" + port].includes(host)) {
      throw Error("Local requests only");
    }
    if (req.headers.origin && req.headers.origin !== "http://" + host)
      throw Error("Same-origin requests only");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.url === "/rich.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(editorBundle);
      return;
    }
    if (req.url === "/quill.css") {
      res.setHeader("Content-Type", "text/css");
      res.end(
        readFileSync(
          new URL("./node_modules/quill/dist/quill.core.css", import.meta.url),
        ),
      );
      return;
    }
    if (req.url === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      clients.add(res);
      res.on("close", () => clients.delete(res));
      res.write(
        "data: " + JSON.stringify({ all: [...projects.values()] }) + "\n\n",
      );
      return;
    }
    if (
      req.url === "/api" &&
      req.method === "POST" &&
      req.headers["content-type"] === "application/json"
    ) {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2000000) throw Error("Input too long");
      }
      const result = await mutate(JSON.parse(raw));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result || {}));
      return;
    }
    if (!Object.hasOwn(assets, req.url)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", assets[req.url] + "; charset=utf-8");
    res.end(
      readFileSync(
        new URL(
          "./public" + (req.url === "/" ? "/index.html" : req.url),
          import.meta.url,
        ),
      ),
    );
  } catch (e) {
    res.writeHead(400).end(e.message);
  }
}).listen(port, lan || "127.0.0.1", function () {
  port = this.address().port;
  const path = lan ? "/" + previewId : "";
  const hash = previewId ? "/#" + previewId : "";
  console.log(`Studio running at http://${lan || "localhost"}:${port}${path}${hash}`);
});
