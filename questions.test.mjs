import test from "node:test";
import assert from "node:assert/strict";
import { mutateQuestion } from "./questions.mjs";
import { decisionContext, recordDecision, retireDecision } from "./decisions.mjs";

const create = {
  action: "createQuestion",
  title: "Which duration?",
  author: " Sam ",
  blocking: true,
  options: [{ label: "Execution" }, { label: "Elapsed", detail: "Include waiting" }],
};
const manual = { statement: "Use elapsed", reason: "Include waiting", author: "Pat" };
const pin = { commentId: "pin", expectedText: "Include waiting?" };

function project() {
  return {
    items: [
      { id: "chart", kind: "pane", name: "Runs" },
      { id: "notes", kind: "doc", name: "Notes" },
      {
        id: "pin", kind: "comment", text: pin.expectedText, author: "Jo",
        target: "chart <p>", anchor: "point", x: 9, y: 3,
      },
    ],
  };
}

function request(q, action, fields) {
  return { action, key: q.id, revision: q.revision, author: "Mo", ...fields };
}

function propose(p, q) {
  mutateQuestion(p, request(q, "proposeAnswer", {
    optionId: q.options[1].id, reason: " Include waiting ",
  }));
}

function rejects(p, body, mutate = mutateQuestion) {
  const before = structuredClone(p);
  assert.throws(() => mutate(p, body), Error);
  assert.deepEqual(p, before);
}

test("creation validates the whole request before changing a legacy project", () => {
  const p = project();
  for (const patch of [
    { author: "" }, { author: "x".repeat(81) }, { title: " " },
    { title: "x".repeat(241) }, { comparison: "cost" }, { blocking: "false" },
    { options: null }, { options: [create.options[0]] },
    { options: Array(7).fill(create.options[0]) },
    { commentId: "pin" }, { expectedText: "Missing" },
    { ...pin, expectedText: "Old text" }, { ...pin, commentId: "gone" },
    { ...pin, commentId: "chart" },
  ]) rejects(p, { ...create, ...patch });
  for (const option of [
    null, { label: " " }, { label: "x".repeat(161) },
    { label: "A", detail: 1 }, { label: "A", detail: "x".repeat(401) },
    { label: "A", artefactId: "pin" }, { label: "A", artefactId: "gone" },
  ]) rejects(p, { ...create, options: [create.options[0], option] });
});

test("only explicit agreement promotes a proposal, using original evidence and server fields", () => {
  const p = project();
  const forged = {
    id: "fake", revision: 99, createdAt: 0, proposal: manual, challenges: [manual],
    decisionId: "fake", source: { text: "fake" }, proposedBy: "fake",
    questionId: "fake", questionTitle: "fake", optionId: "fake", reason: "fake",
  };
  mutateQuestion(p, {
    ...create, ...pin, ...forged, comparison: "duration",
    options: create.options.map((o, i) => ({
      ...o, id: "fake", artefactId: i ? "notes" : "chart",
    })),
  });
  const [q] = p.questions;
  assert.equal(q.revision, 1);
  assert.equal(q.author, "Sam");
  assert.equal(q.comparison, "duration");
  assert.equal(q.proposal, undefined);
  assert.equal(q.decisionId, undefined);
  assert.deepEqual(q.challenges, []);
  assert.equal(new Set(["fake", q.id, ...q.options.map((o) => o.id)]).size, 4);
  assert.deepEqual(q.options.map((o) => o.artefactId), ["chart", "notes"]);
  const { kind, ...comment } = p.items.pop();
  const source = { ...comment, artefactId: "chart", artefactName: "Runs" };
  assert.deepEqual(q.source, source);
  propose(p, q);
  const proposal = structuredClone(q.proposal);
  const stale = request(q, "agreeAnswer");
  mutateQuestion(p, request(q, "setBlocking", { blocking: false }));
  mutateQuestion(p, request(q, "addOption", { option: { label: "Both" } }));
  assert.equal(q.blocking, false);
  assert.deepEqual(q.proposal, proposal);
  rejects(p, stale);
  rejects(p, request(q, "proposeAnswer", { optionId: q.options[0].id, reason: "No" }));
  mutateQuestion(p, request(q, "challengeAnswer", {
    author: "Jo", reason: " Too noisy ", proposal: manual, optionId: "fake",
  }));
  assert.equal(q.revision, 5);
  assert.equal(q.proposal, undefined);
  assert.deepEqual(q.challenges, [{
    optionId: q.options[1].id, reason: "Too noisy", author: "Jo",
    createdAt: q.challenges[0].createdAt, proposal,
  }]);
  assert.equal(p.decisions, undefined);
  rejects(p, request(q, "agreeAnswer"));
  propose(p, q);
  mutateQuestion(p, { ...forged, ...request(q, "agreeAnswer", { author: " Jo " }) });
  const [d] = p.decisions;
  assert.notEqual(d.id, "fake");
  assert.ok(d.createdAt > 0);
  assert.deepEqual(d, {
    id: q.decisionId, statement: "Elapsed", reason: "Include waiting", author: "Jo",
    createdAt: d.createdAt, source, questionId: q.id, questionTitle: q.title,
    proposedBy: "Mo", optionId: q.options[1].id,
  });
  assert.equal(q.revision, 7);
  assert.equal(q.proposal, undefined);
  assert.deepEqual(decisionContext(p), [{ id: d.id, statement: d.statement, reason: d.reason }]);
  rejects(p, request(q, "setBlocking", { blocking: true }));
  rejects(p, { key: d.id, author: " " }, retireDecision);
  retireDecision(p, { key: d.id, author: "Pat" });
  assert.equal(q.revision, 8);
  assert.equal(q.decisionId, undefined);
  assert.equal(q.challenges.length, 1);
  assert.deepEqual(decisionContext(p), []);
  rejects(p, request(q, "agreeAnswer"));
  propose(p, q);
  mutateQuestion(p, request(q, "agreeAnswer"));
  assert.equal(p.decisions[1].author, "Mo");
  assert.notEqual(q.decisionId, d.id);
  assert.deepEqual(p.decisions[1].source, source);
});

test("the same pin cannot be settled twice or bypass an open question", () => {
  const p = project();
  recordDecision(p, { ...manual, ...pin, questionId: "fake", proposedBy: "fake" });
  assert.equal(p.decisions[0].questionId, undefined);
  assert.equal(p.decisions[0].proposedBy, undefined);
  rejects(p, { ...create, ...pin });
  retireDecision(p, { key: p.decisions[0].id, author: "Pat" });
  mutateQuestion(p, { ...create, ...pin });
  rejects(p, { ...create, ...pin });
  rejects(p, { ...manual, ...pin }, recordDecision);
  const [q] = p.questions;
  propose(p, q);
  mutateQuestion(p, request(q, "agreeAnswer"));
  rejects(p, { ...manual, ...pin }, recordDecision);
  rejects(p, { ...create, ...pin });
});

test("stale or invalid actions never consume a revision or a pending proposal", () => {
  const p = project();
  mutateQuestion(p, create);
  const [q] = p.questions;
  const optionId = q.options[0].id;
  for (const patch of [
    { key: "other" }, { revision: "1" }, { revision: undefined }, { author: null },
    { optionId: "other" }, { reason: " " }, { reason: "x".repeat(601) },
  ]) rejects(p, request(q, "proposeAnswer", { optionId, reason: "Yes", ...patch }));
  rejects(p, request(q, "challengeAnswer", { reason: "No" }));
  rejects(p, request(q, "setBlocking", { blocking: 1 }));
  rejects(p, request(q, "addOption", { option: { label: "" } }));
  const add = () => request(q, "addOption", { option: { label: `Choice ${q.options.length + 1}` } });
  for (let i = 0; i < 4; i++) mutateQuestion(p, add());
  rejects(p, add());
  propose(p, q);
  rejects(p, request(q, "challengeAnswer", { reason: "" }));
  rejects(p, request(q, "challengeAnswer", { reason: "x".repeat(601) }));
  rejects(p, request(q, "agreeAnswer", { author: "" }));
  for (let i = 0; i < 16; i++) recordDecision(p, manual);
  rejects(p, request(q, "agreeAnswer"));
});

test("retirement can reopen a 33rd question, but creation waits until fewer than 32 are open", () => {
  const p = project();
  for (let i = 0; i < 32; i++) mutateQuestion(p, create);
  rejects(p, create);
  const [q, other] = p.questions;
  propose(p, q);
  mutateQuestion(p, request(q, "agreeAnswer"));
  mutateQuestion(p, create);
  const revision = q.revision;
  retireDecision(p, { key: q.decisionId, author: "Pat" });
  assert.equal(q.revision, revision + 1);
  assert.equal(q.decisionId, undefined);
  assert.equal(p.questions.length, 33);
  rejects(p, create);
  propose(p, other);
  mutateQuestion(p, request(other, "agreeAnswer"));
  rejects(p, create);
  propose(p, q);
  mutateQuestion(p, request(q, "agreeAnswer"));
  mutateQuestion(p, create);
  rejects(p, create);
});

test("16 active linked decisions still allow 32 open questions", () => {
  const p = project();
  for (let i = 0; i < 16; i++) {
    mutateQuestion(p, create);
    const q = p.questions[i];
    propose(p, q);
    mutateQuestion(p, request(q, "agreeAnswer"));
  }
  for (let i = 0; i < 32; i++) mutateQuestion(p, create);
  rejects(p, create);
  const [q] = p.questions;
  retireDecision(p, { key: q.decisionId, author: "Pat" });
  propose(p, q);
  mutateQuestion(p, request(q, "agreeAnswer"));
  assert.equal(decisionContext(p).length, 16);
});
