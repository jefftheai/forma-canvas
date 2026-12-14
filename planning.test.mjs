import { test } from "node:test";
import assert from "node:assert/strict";
import { savePlan, crystallise } from "./planning.mjs";
import { review } from "./public/epic.js";

function project() {
  return {
    id: "one", name: "Delivery",
    items: [
      { id: "sheet", kind: "doc", name: "Definition", text: "Customer view" },
      { id: "mock", kind: "pane", name: "Chart", html: "<h1>Outcomes</h1>" },
      { id: "unlinked", kind: "doc", name: "Draft", text: "Internal only" },
      { id: "pin", kind: "comment", text: "Private discussion" },
    ],
    decisions: [
      { id: "d", statement: "Use runs", reason: "Retries can recover", author: "Sam", source: { text: "Old comment" } },
      { id: "old", statement: "Use attempts", retiredAt: 123 },
    ],
  };
}
function step(id, dependsOn = []) {
  return { id, title: id, detail: "", dependsOn, artefactIds: [], decisionIds: [] };
}
function draft() {
  return {
    revision: 0, intent: "Measure delivery", acceptance: "One run, one outcome",
    steps: [
      { ...step("test", ["view", "api"]), decisionIds: ["d"], artefactIds: ["mock", "sheet"] },
      { ...step("view"), artefactIds: ["mock"] },
      step("api"),
    ],
  };
}
const approve = (p) => crystallise(p, { input: review(p).input, author: "Jo" });

test("legacy projects can start with an incomplete plan but cannot freeze it", () => {
  const p = { id: "x", name: "New", items: [] };
  assert.equal(review(p).blockers.length, 3);
  savePlan(p, { revision: 0, intent: "Try", acceptance: "", steps: [] });
  assert.throws(() => approve(p), /acceptance/);
  assert.equal(p.snapshots, undefined);
  assert.throws(() => savePlan(p, draft()), /changed/);
  assert.equal(p.epic.intent, "Try");
});

test("the server rejects loops, stale links, duplicate ids and invalid drafts atomically", () => {
  const p = project();
  for (const patch of [
    { steps: [step("a", ["b"]), step("b", ["a"])] },
    { steps: [step("a", ["a"])] },
    { steps: [step("a", ["absent"])] },
    { steps: [step("a"), step("a")] },
    { steps: [{ ...step("a"), decisionIds: ["old"] }] },
    { steps: [{ ...step("a"), artefactIds: ["pin"] }] },
    { steps: [{ ...step("a"), title: " " }] },
    { steps: Array.from({ length: 25 }, (_, i) => step(String(i))) },
    { intent: "x".repeat(801) },
  ]) {
    assert.throws(() => savePlan(p, { ...draft(), ...patch }));
    assert.equal(p.epic, undefined);
  }
});

test("a proposal is not an answer; optional questions carry no proposal, votes or discussions", () => {
  const p = project();
  savePlan(p, draft());
  p.questions = [{ id: "q", title: "Include waits?", blocking: true, proposal: { reason: "Guess" } }];
  assert.throws(() => approve(p), /blocking/);
  p.questions[0].blocking = false;
  approve(p);
  const frozen = p.snapshots[0];
  assert.deepEqual(frozen.openQuestions, [{ id: "q", title: "Include waits?" }]);
  assert.deepEqual(frozen.batches, [["view", "api"], ["test"]]);
  assert.deepEqual(frozen.decisions.map((d) => d.id), ["d"]);
  assert.deepEqual(frozen.artefacts.map((a) => a.content), ["<h1>Outcomes</h1>", "Customer view"]);
  assert.doesNotMatch(JSON.stringify(frozen), /Internal only|Private discussion|Old comment|Guess|Use attempts/);
  assert.equal(review(p).current, true);
  assert.throws(() => approve(p), /already/);
  p.questions[0].blocking = true;
  assert.equal(review(p).current, false);
});

test("approval is of the exact reviewed data; old versions never follow edits or retirements", () => {
  const p = project();
  savePlan(p, draft());
  const request = { input: structuredClone(review(p).input), author: "Jo" };
  assert.throws(() => crystallise(p, { ...request, input: { ...request.input, intent: "forged" } }), /changed/);
  p.items[0].text = "Revised";
  assert.throws(() => crystallise(p, request), /changed/);
  assert.throws(() => crystallise(p, { input: review(p).input, author: " " }), /Author/);
  approve(p);
  const original = JSON.stringify(p.snapshots[0]);
  p.items[1].x = 800;
  p.items[2].text = "Unrelated";
  assert.equal(review(p).current, true);
  savePlan(p, { ...draft(), revision: 1, acceptance: "Use the retry example" });
  assert.equal(review(p).current, false);
  approve(p);
  assert.deepEqual(p.snapshots.map((s) => s.version), [1, 2]);
  p.decisions[0].retiredAt = 123;
  assert.throws(() => approve(p), /retired/);
  p.items.splice(0, 1);
  assert.equal(review(p).blockers.length, 2);
  assert.equal(JSON.stringify(p.snapshots[0]), original);
});

test("oversized or in-progress linked sources block approval, never truncate", () => {
  const p = project();
  savePlan(p, draft());
  p.items[1].progress = {};
  assert.throws(() => approve(p), /Finish/);
  delete p.items[1].progress;
  p.items[1].html = "é".repeat(200000);
  assert.throws(() => approve(p), /400 kB/);
});
