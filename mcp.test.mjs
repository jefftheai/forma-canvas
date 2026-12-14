import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("mcp.mjs", import.meta.url));
const snapshot = {
  schema: "forma.epic.v1",
  id: "approved",
  project: { id: "canvas", name: "Run history" },
  author: "Lee",
  createdAt: 1800000000000,
  version: 3,
  intent: "Show duration.",
  acceptance: "Count execution time only.",
  decisions: [{ id: "d", statement: "Use execution", reason: "Exclude queueing", author: "Ada" }],
  openQuestions: [{ id: "q", title: "Show milliseconds?" }],
  steps: [
    { id: "a", title: "API", detail: "", dependsOn: [], decisionIds: ["d"], artefactIds: [] },
    { id: "b", title: "UI", detail: "Match mock", dependsOn: [], decisionIds: [], artefactIds: ["mock"] },
    { id: "c", title: "Check", detail: "", dependsOn: ["a", "b"], decisionIds: [], artefactIds: [] },
  ],
  batches: [["a", "b"], ["c"]],
  artefacts: [{ id: "mock", name: "Design", kind: "pane", content: "<script>throw 1</script>\n1.24s" }],
};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "forma-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "forma-v3.json");
  await writeFile(path, JSON.stringify(snapshot, null, 2));
  return path;
}

const init = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

async function session(t) {
  const path = await fixture(t);
  const child = spawn(process.execPath, [script, path], { timeout: 5000 });
  t.after(() => child.kill());
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  function send(msg) {
    child.stdin.write((typeof msg === "string" ? msg : JSON.stringify(msg)) + "\n");
  }
  async function read(id) {
    const line = await lines.next();
    assert.equal(line.done, false, stderr || "Unexpected EOF");
    const reply = JSON.parse(line.value);
    assert.equal(reply.jsonrpc, "2.0");
    assert.equal(reply.id, id);
    return reply;
  }
  let sequence = 0;
  function request(method, params, id = sequence++) {
    send({ jsonrpc: "2.0", method, params, id });
    return read(id);
  }
  function notify(method) {
    send({ jsonrpc: "2.0", method });
  }
  async function ready() {
    assert.ok((await request("initialize", init)).result);
    notify("notifications/initialized");
  }
  async function finish() {
    child.stdin.end();
    assert.deepEqual(await closed, [0, null], stderr);
    assert.equal(stderr, "");
    assert.equal((await lines.next()).done, true);
  }
  return { path, send, read, request, notify, ready, finish };
}

test("initialisation gates reads, negotiates versions and ignores notifications", async (t) => {
  const { request, notify, finish } = await session(t);
  notify("initialize");
  notify("notifications/initialized");
  assert.equal((await request("tools/list")).error.code, -32002);
  assert.deepEqual((await request("ping")).result, {});
  assert.equal((await request("initialize", {})).error.code, -32602);
  const { result } = await request("initialize", { ...init, protocolVersion: "unknown" }, "init");
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.deepEqual(result.capabilities, { tools: {}, resources: {} });
  assert.equal((await request("resources/list")).error.code, -32002);
  notify("notifications/initialized");
  notify("notifications/cancelled");
  assert.equal((await request("initialize", init)).error.code, -32600);
  assert.deepEqual((await request("ping")).result, {});
  await finish();
});

test("brief, parallel work, sources and full resource use the same immutable export", async (t) => {
  const { path, request, notify, finish } = await session(t);
  assert.equal((await request("initialize", init)).result.protocolVersion, init.protocolVersion);
  notify("notifications/initialized");
  await writeFile(path, "{}");
  const { tools } = (await request("tools/list")).result;
  assert.deepEqual(tools.map((tool) => tool.name), ["get_brief", "get_plan", "get_artefact"]);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && !tool.inputSchema.additionalProperties));
  async function call(name, args) {
    const { result } = await request("tools/call", { name, arguments: args });
    assert.equal(result.content[0].type, "text");
    return JSON.parse(result.content[0].text);
  }
  const { steps, batches, artefacts, ...brief } = snapshot;
  assert.deepEqual(await call("get_brief"), {
    ...brief, artefacts: [{ id: "mock", name: "Design", kind: "pane" }],
  });
  assert.deepEqual(await call("get_plan", {}), { steps, batches });
  assert.deepEqual(await call("get_artefact", { id: "mock" }), artefacts[0]);
  const { resources } = (await request("resources/list")).result;
  assert.equal(resources.length, 1);
  assert.equal(resources[0].uri, "forma://snapshot/approved");
  const { contents } = (await request("resources/read", { uri: resources[0].uri })).result;
  assert.equal(contents[0].mimeType, "application/json");
  assert.equal(contents[0].text, JSON.stringify(snapshot, null, 2));
  await finish();
});

test("bad messages, unknown tools and path-like input cannot select other files", async (t) => {
  const { send, read, request, ready, finish } = await session(t);
  send("{");
  assert.equal((await read(null)).error.code, -32700);
  send(null);
  assert.equal((await read(null)).error.code, -32600);
  await ready();
  assert.equal((await request("resources/write")).error.code, -32601);
  assert.equal((await request("resources/read", { uri: "file://" + script })).error.code, -32002);
  for (const params of [
    { name: "execute" },
    { name: "get_plan", arguments: { path: script } },
    { name: "get_brief", arguments: null },
    { name: "get_artefact", arguments: { id: 1 } },
    { name: "get_artefact", arguments: { id: "mock", path: script } },
  ]) assert.equal((await request("tools/call", params)).error.code, -32602);
  const { result } = await request("tools/call", { name: "get_artefact", arguments: { id: script } });
  assert.equal(result.isError, true);
  assert.deepEqual((await request("ping")).result, {});
  await finish();
});

test("invalid arguments and broken snapshots fail before any protocol output", async (t) => {
  const path = await fixture(t);
  function reject(args) {
    const child = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 5000 });
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /Usage:|forma.epic.v1/);
  }
  reject([]);
  reject(["forma-v3.json"]);
  reject([path, path]);
  for (const raw of [
    "{",
    JSON.stringify({ ...snapshot, schema: "draft" }),
    JSON.stringify({ ...snapshot, batches: [["a"], ["b", "c"]] }),
    JSON.stringify({ ...snapshot, batches: [["a", "b"]] }),
    JSON.stringify({ ...snapshot, artefacts: [] }),
    JSON.stringify({ ...snapshot, decisions: [] }),
  ]) {
    await writeFile(path, raw);
    reject([path]);
  }
});
