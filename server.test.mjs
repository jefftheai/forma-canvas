import { fieldRange } from "./fields.js";
import { readAnswer } from "./agent.mjs";
import { decisionContext } from "./decisions.mjs";
import { review } from "./public/epic.js";
import { initialise, mergeDocument, documentStream } from "./documents.mjs";
import * as Y from "yjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function setup(t, { preview = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "forma-test-"));
  let server;
  async function start() {
    server = spawn(
      process.execPath,
      [fileURLToPath(new URL("server.mjs", import.meta.url)), ...(preview ? ["--preview"] : [])],
      { env: { ...process.env, PATH: dir, PORT: "0", STUDIO_DIR: dir, FORMA_PREVIEW_HOST: "" } },
    );
    const [line] = await once(server.stdout, "data");
    return line.toString().trim().split(" ").at(-1);
  }
  async function stop() {
    const done = once(server, "exit");
    server.kill();
    await done;
  }
  t.after(async () => {
    if (server.exitCode === null && !server.signalCode) await stop();
    await rm(dir, { recursive: true, force: true });
  });
  let url = await start();
  async function post(data, expected = 200) {
    const response = await fetch(new URL("/api", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    assert.equal(response.status, expected);
    if (expected !== 200) return response.text();
    return response.json();
  }
  return {
    post,
    url,
    events: () => fetch(new URL("/events", url)),
    restart: async () => {
      await stop();
      url = await start();
    },
  };
}
test("a failed Codex launch can retry in the reserved pane", async (t) => {
  const { post, events } = await setup(t);
  const { id } = await post({ action: "create", name: "Draft" });
  const stream = await events();
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function nextFailure() {
    for (;;) {
      while (!buffer.includes("\n\n")) buffer += (await reader.read()).value;
      const end = buffer.indexOf("\n\n");
      const { project } = JSON.parse(buffer.slice(6, end));
      buffer = buffer.slice(end + 2);
      if (project?.id === id && !project.busy) return project.items[0];
    }
  }
  const {
    items: [draft],
  } = await post({ id, action: "generate", prompt: "A login form" });
  assert.equal(draft.progress.stage, "Connecting to Codex");
  const failed = await nextFailure();
  assert.ok(failed.failure);
  assert.equal(failed.progress, undefined);
  const retry = await post({ id, action: "generate", retry: draft.id });
  assert.equal(retry.items.length, 1);
  assert.equal(retry.items[0].id, draft.id);
  assert.equal((await nextFailure()).id, draft.id);
  await reader.cancel();
});
test("moving a pane retains another session's element comment after restart", async (t) => {
  const { post, events, restart } = await setup(t);
  const { id } = await post({ action: "create", name: "Plan" });
  const {
    items: [pane],
  } = await post({
    id,
    action: "add",
    item: { kind: "pane", html: "<p>Preview</p>", x: 50, y: 10 },
  });
  await post({
    id,
    action: "add",
    item: {
      kind: "comment",
      text: "Change this",
      target: pane.id + " <p>",
      x: 60,
      y: 40,
    },
  });
  await post({ id, action: "edit", key: pane.id, patch: { x: 200, y: 90 } });
  await restart();
  const snapshot = await events();
  const reader = snapshot.body.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  const { all } = JSON.parse(new TextDecoder().decode(value).slice(6));
  const [, note] = all.find((project) => project.id === id).items;
  assert.deepEqual([note.text, note.x, note.y], ["Change this", 210, 120]);
});

const decision = {
  action: "recordDecision",
  statement: "Use a single column",
  reason: "The form must fit a phone",
  author: "Sam",
};

test("a decision keeps its evidence after a move, resolve, undo and restart", async (t) => {
  const { post, restart } = await setup(t);
  const { id } = await post({ action: "create", name: "Layout" });
  const {
    items: [pane],
  } = await post({
    id,
    action: "add",
    item: { kind: "pane", name: "Form", html: "<form></form>", x: 0, y: 0 },
  });
  const note = {
    text: "Two columns wrap badly",
    author: "Pat",
    target: pane.id + " <form>",
    x: 30,
    y: 40,
  };
  const {
    items: [, comment],
  } = await post({ id, action: "add", item: { kind: "comment", ...note } });
  const project = await post({
    id,
    ...decision,
    commentId: comment.id,
    expectedText: note.text,
    source: { text: "Forged" },
  });
  assert.deepEqual(project.items, [pane, comment]);
  const [record] = project.decisions;
  assert.deepEqual(record.source, {
    id: comment.id,
    ...note,
    artefactId: pane.id,
    artefactName: pane.name,
  });
  assert.ok(Number.isSafeInteger(record.createdAt));
  await post({ id, action: "edit", key: pane.id, patch: { x: 50, y: 50 } });
  const resolve = { id, action: "remove", key: comment.id };
  const { undo } = await post(resolve);
  const restored = await post({ id, action: "restore", undo });
  assert.equal(restored.items[1].x, 80);
  assert.deepEqual(restored.decisions, [record]);
  await post(resolve);
  await restart();
  const saved = await post({ id, action: "rename", name: "Review" });
  assert.equal(saved.items.length, 1);
  assert.deepEqual(saved.decisions, [record]);
  assert.deepEqual(decisionContext(saved), [
    { id: record.id, statement: decision.statement, reason: decision.reason },
  ]);
});

test("only one active decision can cite the current comment", async (t) => {
  const { post, url, restart } = await setup(t);
  const { id } = await post({ action: "create", name: "Review" });
  const {
    items: [comment],
  } = await post({
    id,
    action: "add",
    item: { kind: "comment", text: "Why?", anchor: "position", x: 1, y: 2 },
  });
  const request = { id, ...decision, commentId: comment.id };
  await post(request, 400);
  await post({ ...request, expectedText: "Why? " }, 400);
  const current = { ...request, expectedText: comment.text };
  const record = async () => {
    const response = await fetch(url + "/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    });
    await response.body.cancel();
    return response.status;
  };
  const statuses = await Promise.all([record(), record()]);
  assert.deepEqual(statuses.sort(), [200, 400]);
  const saved = await post({ id, action: "rename", name: "Agreed" });
  assert.equal(saved.decisions.length, 1);
  const [first] = saved.decisions;
  assert.equal(first.source.anchor, "position");
  const retire = { id, action: "retireDecision", key: first.id, author: " Jo " };
  await post({ ...retire, author: " " }, 400);
  const retired = await post(retire);
  assert.deepEqual(decisionContext(retired), []);
  assert.equal(retired.decisions[0].retiredBy, "Jo");
  assert.ok(retired.decisions[0].retiredAt >= first.createdAt);
  await restart();
  await post(retire, 400);
  const next = await post(current);
  assert.deepEqual(next.decisions[0], retired.decisions[0]);
  assert.notEqual(next.decisions[1].id, first.id);
  assert.deepEqual(
    decisionContext(next).map((d) => d.id),
    [next.decisions[1].id],
  );
  await post({ id, action: "remove", key: comment.id });
  await post({ ...retire, key: next.decisions[1].id });
  await post(current, 400);
});

test("manual decisions validate fields and cap active context per project", async (t) => {
  const { post } = await setup(t);
  const original = await post({ action: "create", name: "Review" });
  assert.deepEqual(decisionContext(original), []);
  const id = original.id;
  const request = { id, ...decision };
  for (const patch of [
    { statement: " " },
    { reason: null },
    { author: 4 },
    { statement: "x".repeat(201) },
    { reason: "x".repeat(601) },
    { author: "x".repeat(81) },
    { commentId: null },
    { expectedText: "Missing" },
  ])
    await post({ ...request, ...patch }, 400);
  const project = await post({ ...request, statement: "  Compact  " });
  assert.equal(project.decisions.length, 1);
  const [first] = project.decisions;
  assert.equal(first.statement, "Compact");
  assert.equal(first.source, undefined);
  assert.deepEqual(project.items, []);
  const other = await post({ action: "create", name: "Other" });
  const retire = { id, action: "retireDecision", key: first.id, author: "Jo" };
  await post({ ...retire, id: other.id }, 400);
  for (let n = 1; n < 16; n++)
    await post({ ...request, statement: `Rule ${n}` });
  await post(request, 400);
  await post(retire);
  const full = await post(request);
  assert.equal(full.decisions.length, 17);
  assert.equal(decisionContext(full).length, 16);
});

test("a question survives Resolve and only its agreed answer enters the frozen handover", async (t) => {
  const { post, restart } = await setup(t);
  const { id } = await post({ action: "create", name: "Run metrics" });
  const send = (action, data, status) => post({ action, id, author: "Pat", ...data }, status);
  const { items: [doc] } = await send("add", {
    item: { kind: "doc", text: "Customer view", name: "Brief", x: 0, y: 0 },
  });
  const { items: [, pin] } = await send("add", {
    item: { kind: "comment", text: "Waits?", author: "Jo", x: 32, y: 0, target: doc.id },
  });
  const { questions: [q] } = await send("createQuestion", {
    title: "How do we count waits?", blocking: true, commentId: pin.id,
    expectedText: pin.text, options: [
      { label: "Omit waits", detail: "Execution time" },
      { label: "Include waits", detail: "Customer experience", artefactId: doc.id },
    ],
  });
  const key = q.id;
  const step = { id: "chart", title: "Revise dashboard", detail: "", dependsOn: [], artefactIds: [doc.id], decisionIds: [] };
  const plan = { revision: 0, intent: "Explain delivery", acceptance: "Show the total", steps: [step] };
  await send("savePlan", plan);
  await send("savePlan", plan, 400);
  const first = await send("proposeAnswer", {
    key, revision: q.revision, reason: "Billing basis", optionId: q.options[0].id,
  });
  assert.deepEqual(decisionContext(first), []);
  await send("crystallise", { input: review(first).input }, 400);
  const challenged = await send("challengeAnswer", {
    key, revision: first.questions[0].revision, reason: "Customers still wait", author: "Jo",
  });
  await send("agreeAnswer", { key, revision: first.questions[0].revision }, 400);
  await send("remove", { key: pin.id });
  const proposed = await send("proposeAnswer", {
    key, revision: challenged.questions[0].revision, reason: "Reflect elapsed time", optionId: q.options[1].id,
  });
  const approved = await send("agreeAnswer", { key, revision: proposed.questions[0].revision, author: "Jo" });
  const d = approved.decisions[0];
  assert.equal(d.source.text, pin.text);
  assert.equal(d.questionId, key);
  assert.equal(d.statement, "Include waits");
  assert.equal(d.proposedBy, "Pat");
  assert.equal(d.author, "Jo");
  assert.equal(review(approved).blockers.length, 0);
  const { input } = review(approved);
  await send("edit", { key: doc.id, patch: { text: "Revised brief" } });
  await send("crystallise", { input }, 400);
  const linked = await send("savePlan", { ...plan, revision: 1, steps: [{ ...step, decisionIds: [d.id] }] });
  const { snapshots: [frozen] } = await send("crystallise", { input: review(linked).input });
  assert.equal(frozen.artefacts[0].content, "Revised brief");
  assert.equal(frozen.decisions[0].reason, "Reflect elapsed time");
  assert.doesNotMatch(JSON.stringify(frozen), /Billing basis|Customers still wait|Waits\?/);
  await restart();
  const retired = await send("retireDecision", { key: d.id });
  assert.deepEqual(retired.snapshots, [frozen]);
  assert.equal(review(retired).current, false);
  assert.equal(retired.questions[0].challenges.length, 1);
  assert.equal(review(retired).blockers.length, 2);
});

test(
  "two reviewers can challenge a proposal, agree a different answer and export the frozen brief",
  { skip: !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test" },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { url } = await setup(t, { preview: true });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    async function reviewer(name, width) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(5000);
      await page.addInitScript((name) => {
        if (self === top) localStorage.userName = name;
      }, name);
      await page.goto(url);
      await page.getByRole("button", { name: "Compare answers" }).click();
      return page;
    }
    const [sam, jo] = await Promise.all([reviewer("Sam", 1340), reviewer("Jo", 390)]);
    const click = (p, name) => p.getByRole("button", { name, exact: true }).click();
    await sam.getByLabel("Why choose A?").fill("Measure only the work");
    await click(sam, "Propose answer");
    await click(jo, "Challenge");
    await jo.getByLabel("Why challenge this answer?").fill("What about the queue?");
    await click(jo, "Send challenge");
    await sam.locator(".fq-history", { hasText: "What about the queue?" }).waitFor();
    await click(sam, "Handover");
    await sam.getByText("Not ready yet").waitFor();
    await click(sam, "Review question");
    await sam.locator(".fq-pick", { hasText: "Include retry waits" }).click();
    assert.equal(await sam.locator(".fq-number").textContent(), "8.24s");
    await sam.getByLabel("Why choose B?").fill("Show the wait the customer experienced");
    await click(sam, "Propose answer");
    await jo.locator(".fq-response", { hasText: "Show the wait" }).waitFor();
    await click(jo, "Agree and record decision");
    await sam.locator(".fq-agreed").waitFor();
    await click(sam, "Plan");
    await sam.locator(".fp-node", { hasText: "Update the customer overview" }).click();
    await sam.locator(".fp-editor summary", { hasText: "Decisions" }).click();
    await sam.getByLabel("Include retry waits in delivery time").check();
    await click(sam, "Save plan");
    await sam.getByText("Saved · Revision 2").waitFor();
    await click(jo, "Handover");
    await jo.locator(".fh-item", { hasText: "Decisions: D2" }).waitFor();
    await click(jo, "Review handover");
    await click(jo, "Confirm crystallisation");
    const download = jo.waitForEvent("download");
    await click(jo, "Download JSON");
    const file = await download;
    assert.equal(file.suggestedFilename(), "forma-v1.json");
    const snapshot = JSON.parse(await readFile(await file.path(), "utf8"));
    const answer = snapshot.decisions[1];
    assert.equal(answer.proposedBy, "Sam");
    assert.equal(answer.author, "Jo");
    assert.equal(answer.statement, "Include retry waits in delivery time");
    assert.deepEqual(snapshot.steps[2].decisionIds, [answer.id]);
    assert.deepEqual(snapshot.batches.map((batch) => batch.length), [2, 1, 1]);
    assert.doesNotMatch(JSON.stringify(snapshot), /Measure only the work|What about the queue/);
    await click(sam, "Overview");
    await sam.getByText("Version 1 is current").waitFor();
  },
);

test(
  "a plan draft survives a collaborator saving while its tab is hidden",
  { skip: !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test" },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { post, url } = await setup(t);
    const { id } = await post({ action: "create", name: "Team plan" });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const [writer, reader] = await Promise.all([1240, 390].map(async (width) => {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(5000);
      await page.goto(url + "/#" + id);
      await page.click("#workspace");
      await page.click("[data-tab=plan]");
      return page;
    }));
    const goal = reader.getByLabel("Goal", { exact: true });
    await goal.fill("Keep my notes");
    await reader.click("[data-tab=overview]");
    await reader.waitForSelector(".studio-unsaved");
    await writer.getByLabel("Goal", { exact: true }).fill("Show timeouts");
    await writer.click(".fp-add");
    await writer.getByLabel("Step title").fill("Measure elapsed time");
    await writer.click(".fp-save");
    await reader.locator(".brief h1", { hasText: "Show timeouts" }).waitFor();
    await reader.click(".studio-unsaved");
    await reader.getByText(/A newer plan was saved/).waitFor();
    assert.equal(await goal.inputValue(), "Keep my notes");
    assert.ok(await reader.locator(".fp-save").isDisabled());
    await goal.fill("");
    reader.once("dialog", (dialog) => dialog.accept());
    await reader.click(".fp-reset");
    assert.equal(await goal.inputValue(), "Show timeouts");
    await reader.locator(".fp-node", { hasText: "Measure elapsed time" }).waitFor();
    await reader.click(".fp-add");
    await reader.getByLabel("Step title").fill("Display the result");
    await reader.getByLabel(/1\. Measure elapsed time/).check();
    await reader.click(".fp-save");
    await writer.locator(".fp-node", { hasText: "Display the result" }).waitFor();
    assert.equal(await writer.locator(".fp-column").count(), 2);
    assert.equal(await writer.locator(".fp-map path").count(), 1);
    assert.ok(await writer.getByLabel(/would create a cycle/).isDisabled());
  },
);

test("a stale document draft cannot overwrite a collaborator's task change", async (t) => {
  const { post } = await setup(t);
  const { id } = await post({ action: "create", name: "Shared brief" });
  const text = "- [ ] Test preview";
  const {
    items: [doc],
  } = await post({
    id,
    action: "add",
    item: { kind: "doc", name: "Brief", text, x: 0, y: 0 },
  });
  const change = { id, action: "edit", key: doc.id, previous: text };
  const result = await post({
    ...change,
    patch: { text: "- [x] Test preview" },
  });
  assert.equal(result.items[0].text, "- [x] Test preview");
  const error = await post(
    { ...change, patch: { text: "Old draft", name: "Brief" } },
    400,
  );
  assert.match(error, /Someone edited/);
});

test("undo restores the original items in order without losing intervening edits", async (t) => {
  const { post } = await setup(t);
  const { id } = await post({ action: "create", name: "Canvas" });
  const other = await post({ action: "create", name: "Other" });
  const {
    items: [pane],
  } = await post({
    action: "add",
    id,
    item: { kind: "pane", html: "<p>Hello</p>", x: 23, y: 45 },
  });
  const {
    items: [, comment],
  } = await post({
    action: "add",
    id,
    item: { kind: "comment", text: "Note", target: pane.id, x: 30, y: 50 },
  });
  const first = await post({ action: "remove", id, key: pane.id });
  const second = await post({ action: "remove", id, key: comment.id });
  await post({ action: "restore", id: other.id, undo: first.undo }, 400);
  const {
    items: [later],
  } = await post({
    action: "add",
    id,
    item: { kind: "text", text: "Later", x: 1, y: 2 },
  });
  await post({ action: "restore", id, undo: first.undo });
  const result = await post({ action: "restore", id, undo: second.undo });
  assert.deepEqual(result.items, [pane, comment, later]);
  await post({ action: "restore", id, undo: first.undo }, 400);
});

test("two editors' independent changes merge and remain after restart", async (t) => {
  const { post, restart, events } = await setup(t);
  const { id } = await post({ action: "create", name: "Team" });
  const {
    items: [item],
  } = await post({
    action: "add",
    id,
    item: {
      kind: "doc",
      text: "## Scope\n- [ ] Review",
      name: "Plan",
      x: 0,
      y: 0,
    },
  });
  function change(value) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(item.state, "base64"));
    const vector = Y.encodeStateVector(doc);
    doc.getText("body").insert(0, value);
    return Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
  }
  const first = change("Alice"),
    second = change("Brian");
  for (const update of [first, second, first])
    await post({ action: "document", id, key: item.id, update });
  await restart();
  const response = await events();
  const reader = response.body.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  const restored = JSON.parse(
    new TextDecoder().decode(value).slice(6),
  ).all.find((i) => i.id === id).items[0];
  assert.match(
    restored.text,
    /^## (AliceBrian|BrianAlice)Scope\n- \[ \] Review$/,
  );
});

test("the destination line distinguishes a revision from a new artefact before the body arrives", () => {
  const input = {
    output: "auto",
    artefacts: [
      { ref: 1, kind: "pane" },
      { ref: 2, kind: "doc" },
    ],
  };
  assert.equal(readAnswer("EDIT 2", input), null);
  assert.deepEqual(readAnswer("EDIT 2\n# Notes\nHello", input), {
    ref: 2,
    kind: "doc",
    content: "# Notes\nHello",
  });
  assert.deepEqual(readAnswer("NEW pane\n<html>", input), {
    ref: null,
    kind: "pane",
    content: "<html>",
  });
  assert.equal(readAnswer("EDIT 1\n", { ...input, output: "doc" }), null);
  assert.equal(readAnswer("EDIT 3\n", input), null);
});
test("streamed revisions keep human edits even if Codex fails and rolls back", () => {
  const item = { kind: "doc", text: "Original\n## Keep" };
  initialise(item);
  const stream = documentStream(item, (u) => mergeDocument(item, u));
  stream.write("# Title\nRevised");
  assert.equal(item.text, "Revised\n## Keep");
  const editor = new Y.Doc();
  Y.applyUpdate(editor, Buffer.from(item.state, "base64"));
  const vector = Y.encodeStateVector(editor);
  editor.getText("body").insert(0, "Human: ");
  mergeDocument(
    item,
    Buffer.from(Y.encodeStateAsUpdate(editor, vector)).toString("base64"),
  );
  stream.write("# Title\nRevised\n## Keep\n- [ ] Ship", true);
  assert.equal(item.text, "Human: Revised\n## Keep\n- [ ] Ship");
  stream.rollback();
  assert.equal(item.text, "Human: Original\n## Keep");
});

test("a streamed table and fenced source survive Markdown export", () => {
  const item = { kind: "doc", text: "" };
  initialise(item);
  const writer = documentStream(item, (u) => mergeDocument(item, u));
  const text =
    "| State | Role |\n|---|---|\n| `playing` | **Active** |\n\n```js\n# example\nconst x = `a`;\n```";
  for (let i = 1; i <= text.length; i += 3)
    writer.write("# Title\n" + text.slice(0, i));
  writer.write("# Title\n" + text, true);
  assert.equal(item.text, text);
});
test("Codex asset definitions stay out of Markdown, including during generation", () => {
  const content = "# Notes\n![Flow](asset:flow)";
  const answer =
    "NEW doc\n" + content + '\n:::asset flow\n<svg viewBox="0 0 100 50">';
  const input = { output: "auto" };
  assert.equal(readAnswer(answer, input).content, content);
  const result = readAnswer(answer + "</svg>", input);
  assert.equal(result.content, content);
  assert.equal(result.assets[0].name, "flow");
  assert.match(result.assets[0].src, /^data:image\/svg\+xml;base64,/);
  assert.equal(
    readAnswer(answer + "<script></script></svg>", input).assets,
    undefined,
  );
});

test("rich fields edit only their own content, preserving surrounding structure", () => {
  const source = "| Name | Details |\n|---|---|\n| A \\| B | Planning |";
  const value = (source, field) => {
    const [index, length] = fieldRange(source, field);
    return source.slice(index, index + length);
  };
  assert.equal(value(source, { kind: "cell", row: 1, col: 1 }), "Planning");
  assert.equal(
    value("a | b\n---|---\nc | d", { kind: "cell", row: 1, col: 1 }),
    "d",
  );
  assert.equal(
    value("```js\nconst x = 1;\nx++;\n```", { kind: "code" }),
    "const x = 1;\nx++;",
  );
  assert.equal(
    value("[!TIP] Share drafts", { kind: "callout" }),
    "Share drafts",
  );
  assert.equal(
    value("![Release plan](asset:plan)", { kind: "caption" }),
    "Release plan",
  );
});

test(
  "three editors keep their cells, formatting and live presence while typing together",
  {
    skip:
      !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test",
  },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { post, url } = await setup(t);
    const { id } = await post({ action: "create", name: "Team" });
    await post({
      action: "add",
      id,
      item: {
        kind: "doc",
        name: "Plan",
        x: 0,
        y: 0,
        text: "| Stage | Owner |\n|---|---|\n| **Plan** | Sarah |\n| Build | Jane |",
      },
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
    });
    t.after(() => browser.close());
    const pages = await Promise.all(
      ["Ali", "Bo", "Cal"].map(async (name, i) => {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        await page.addInitScript(
          (name) => (localStorage.userName = name),
          name,
        );
        await page.goto(url + "/#" + id);
        const cell = page.locator("tbody td").nth(i);
        await cell.click();
        await page.click('.doc [title="Edit document"]');
        if (i === 2) {
          let drop = true;
          await page.route("**/api", (route) => {
            if (drop && route.request().postDataJSON().action === "awareness") {
              drop = false;
              return route.fulfill({ status: 503, body: "Unavailable" });
            }
            return route.continue();
          });
        }
        await cell.click();
        await cell.evaluate((el) => (window.initialCell = el));
        await page.keyboard.press("End");
        return page;
      }),
    );
    // End each first edit with a pending space while peer updates arrive.
    for (const parts of [
      [" for ", " Jane ", " and "],
      ["review", "Smith", "test"],
    ]) {
      await Promise.all(pages.map((page, i) => page.keyboard.type(parts[i])));
      await Promise.all(
        pages.map((page) =>
          page.waitForFunction(
            (parts) =>
              parts.every((part, i) =>
                document
                  .querySelectorAll("tbody td")
                  [i].innerText.includes(part.trim()),
              ),
            parts,
          ),
        ),
      );
    }
    const expected = [
      "Plan for review",
      "Sarah Jane Smith",
      "Build and test",
      "Jane",
    ];
    for (const page of pages) {
      await page.waitForFunction(
        () => document.querySelectorAll("tbody td[data-editor]").length === 2,
      );
      assert.ok(
        await page.evaluate(
          () => document.activeElement === window.initialCell,
        ),
      );
      assert.deepEqual(
        await page.locator("tbody td").allTextContents(),
        expected,
      );
    }
    await pages[0].reload();
    await pages[0].waitForSelector("tbody strong");
    assert.deepEqual(
      await pages[0].locator("tbody td").allTextContents(),
      expected,
    );
  },
);

test("explicit edits need a real target on this board and references cannot be silently dropped", async (t) => {
  const { post } = await setup(t);
  const { id } = await post({ action: "create", name: "Review" });
  const {
    items: [doc],
  } = await post({
    action: "add",
    id,
    item: { kind: "doc", name: "Scope", text: "A brief", x: 0, y: 0 },
  });
  const edit = {
    action: "generate",
    id,
    prompt: "Change this",
    intent: "edit",
  };
  await post(edit, 400);
  await post({ ...edit, references: [{ id: "unknown" }] }, 400);
  await post({ ...edit, references: [{ id: doc.id, kind: "element" }] }, 400);
  await post({ ...edit, references: Array(7).fill({ id: doc.id }) }, 400);
});

test(
  "documents stay on the canvas, explicit context travels with the prompt and following is optional",
  {
    skip:
      !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test",
  },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { post, url } = await setup(t);
    const { id } = await post({ action: "create", name: "Planning" });
    const {
      items: [doc],
    } = await post({
      action: "add",
      id,
      item: {
        kind: "doc",
        name: "Launch",
        text: "## Scope\nLaunch in June\n\n" + "Milestone\n".repeat(50),
        x: 0,
        y: 0,
      },
    });
    await post({
      action: "add",
      id,
      item: {
        kind: "pane",
        name: "Report",
        html: "<html><body><button>Continue</button></body></html>",
        x: 1100,
        y: 0,
      },
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
    });
    t.after(() => browser.close());
    const [a, b] = await Promise.all(
      [0, 1].map(async () => {
        const page = await browser.newPage({ reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        await page.goto(url + "/#" + id);
        await page.waitForSelector(".doc");
        return page;
      }),
    );
    await a.locator(".doc").dblclick();
    assert.ok(await a.locator("#zoom").isVisible());
    assert.ok(await a.locator(".pane").isVisible());
    await b.click("#peers button");
    await a.click("#plus");
    const zoom = await a.innerText("#fit");
    await b.waitForFunction(
      (z) => document.querySelector("#fit").textContent === z,
      zoom,
    );
    await a.locator(".sheet").evaluate((sheet) => (sheet.scrollTop = 205));
    await b.waitForFunction(
      () => document.querySelector(".sheet").scrollTop > 200,
    );
    await b.click("#minus");
    assert.equal(
      await b.getAttribute("#peers button", "aria-pressed"),
      "false",
    );
    await a.click('.doc [title="Edit with AI"]');
    await a.fill("#prompt", "Improve @Report");
    await a.keyboard.press("Enter");
    assert.equal(await a.locator(".ref").count(), 2);
    const request = a.waitForRequest(
      (r) => r.url().endsWith("/api") && r.postDataJSON().action === "generate",
    );
    await a.click("#send");
    const payload = (await request).postDataJSON();
    assert.equal(payload.selected, doc.id);
    assert.equal(payload.intent, "edit");
    assert.equal(payload.references.length, 2);
  },
);

test(
  "a decision stays visible to a second reviewer after its source pin is resolved",
  {
    skip:
      !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test",
  },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { post, url } = await setup(t);
    const { id } = await post({ action: "create", name: "Workflow analytics" });
    const {
      items: [pane],
    } = await post({
      action: "add",
      id,
      item: { kind: "pane", name: "Report", html: "<p>100%</p>", x: 0, y: 0 },
    });
    const quote = "Why not count the two timeouts?";
    await post({
      action: "add",
      id,
      item: {
        kind: "comment",
        text: quote,
        target: pane.id + " <p>100%</p>",
        author: "Sam",
        x: 120,
        y: 160,
      },
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
    });
    t.after(() => browser.close());
    const [writer, reader] = await Promise.all(
      [1360, 390].map(async (width) => {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          reducedMotion: "reduce",
        });
        page.setDefaultTimeout(5000);
        await page.goto(`${url}/#${id}`);
        await page.waitForSelector(".comment .pin");
        return page;
      }),
    );
    await writer.click(".comment .pin");
    await writer.click('.comment [aria-label="Record decision"]');
    assert.equal(await writer.innerText("dialog blockquote"), quote);
    const statement = "Count each run once.";
    const reason = "Customers care whether the order arrived.";
    await writer.fill('[name="statement"]', statement);
    await writer.fill('[name="reason"]', reason);
    await writer.click('.decision-form [type="submit"]');
    await writer.locator(".decision-dialog").getByText(statement, { exact: true }).first().waitFor();
    await writer.keyboard.press("Escape");
    await reader.waitForSelector('.pane .decision-chip');
    await writer.hover(".comment .pin");
    await writer.click('.comment [aria-label="Resolve"]');
    await reader.waitForSelector("article.comment", { state: "detached" });
    await reader.reload();
    await reader.click('#decisions[data-count="1"]');
    const story = reader.locator("dialog[open]");
    await story.getByText(statement, { exact: true }).first().waitFor();
    assert.ok((await story.innerText()).includes(reason));
    assert.equal(await story.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  },
);

test(
  "selection targets inert design elements and document blocks, and empty drags select a group",
  {
    skip:
      !process.env.CHROMIUM_PATH && "Set CHROMIUM_PATH to run the browser test",
  },
  async (t) => {
    const { chromium } = await import("playwright-core");
    const { post, url } = await setup(t);
    const { id } = await post({ action: "create", name: "Selection" });
    await post({
      action: "add",
      id,
      item: {
        kind: "doc",
        name: "Release",
        x: 1100,
        y: 0,
        text: "## Purpose\nKeep this.",
      },
    });
    await post({
      action: "add",
      id,
      item: {
        kind: "pane",
        name: "Review",
        x: 0,
        y: 0,
        html: '<html><body><button id="submit" onclick="this.textContent=123">Submit</button><button>Cancel</button></body></html>',
      },
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 940 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    await page.goto(url + "/#" + id);
    const pane = page.locator(".pane"),
      doc = page.locator(".doc");
    const button = pane.frameLocator("iframe").locator("#submit");
    const box = await button.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.waitForSelector('#hoverBox[data-label="Button"]');
    assert.equal(await pane.locator(".artefact-tools").isVisible(), false);
    await page.mouse.click(x, y);
    await page.click("#partAI");
    assert.match(await page.innerText("#refs"), /Submit/);
    assert.equal(await button.innerText(), "Submit");
    await page.mouse.click(x, y);
    await page.click("#partDelete");
    await page.waitForFunction(
      () => !document.querySelector("iframe").srcdoc.includes('id="submit"'),
    );
    await page.click("#undo-notices button");
    await button.waitFor();
    assert.equal(await page.locator("#refs button").count(), 0);
    const toggle = pane.getByRole("switch", { name: "Interactive mode" });
    const icon = async (control) => {
      const href = await control.locator("use").getAttribute("href");
      const resolved = new URL(href, page.url());
      assert.equal(resolved.origin, new URL(url).origin);
      return resolved.pathname + resolved.hash;
    };
    const symbol = () => icon(toggle);
    assert.equal(await toggle.textContent(), "");
    assert.equal(await symbol(), "/icons.svg#mouse-pointer-click");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    assert.equal(await symbol(), "/icons.svg#mouse-pointer-click");
    await button.click();
    assert.equal(await button.innerText(), "123");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await symbol(), "/icons.svg#mouse-pointer-click");
    await toggle.click();

    const heading = doc.locator("h2");
    const editable = () =>
      doc.locator(".ql-editor").getAttribute("contenteditable");
    assert.equal(await editable(), "false");
    await heading.hover();
    await page.waitForSelector('#hoverBox[data-label="Heading"]');
    await heading.click();
    assert.equal(
      await pane.evaluate((el) => el.classList.contains("live")),
      false,
    );
    await page.click("#partDelete");
    await heading.waitFor({ state: "detached" });
    assert.match(await doc.innerText(), /Keep this/);
    await page.click("#undo-notices button");
    await heading.waitFor();
    const pencil = doc.getByRole("switch", { name: "Edit document" });
    assert.equal(await pencil.textContent(), "");
    const pencilIcon = () => icon(pencil);
    assert.equal(await pencilIcon(), "/icons.svg#pencil");
    await pencil.click();
    assert.equal(await pencil.getAttribute("aria-checked"), "true");
    assert.equal(await pencilIcon(), "/icons.svg#pencil");
    assert.equal(await pencil.textContent(), "");
    assert.equal(await editable(), "true");
    await heading.click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    assert.equal(await heading.innerText(), "Purpose!");
    const camera = () => page.locator("#world").getAttribute("style");
    const before = await camera();
    const r = await pane.boundingBox(),
      d = await doc.boundingBox();
    await page.mouse.move(r.x - 15, r.y + 55);
    await page.mouse.down();
    await page.mouse.move(d.x + 30, d.y + 150, { steps: 5 });
    await page.mouse.up();
    assert.equal(await editable(), "false");
    assert.equal(await page.locator(".chosen").count(), 2);
    assert.equal(await camera(), before);
    await page.click("#hand");
    await page.mouse.move(r.x - 15, r.y + 55);
    await page.mouse.down();
    await page.mouse.move(r.x + 50, r.y + 55);
    await page.mouse.up();
    assert.notEqual(await camera(), before);
  },
);
