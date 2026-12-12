import { fieldRange } from "./fields.js";
import { readAnswer } from "./agent.mjs";
import { initialise, mergeDocument, documentStream } from "./documents.mjs";
import * as Y from "yjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "forma-test-"));
  let server;
  async function start() {
    server = spawn(
      process.execPath,
      [fileURLToPath(new URL("server.mjs", import.meta.url))],
      { env: { ...process.env, PATH: dir, PORT: "0", STUDIO_DIR: dir } },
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
    const response = await fetch(url + "/api", {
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
    events: () => fetch(url + "/events"),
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
