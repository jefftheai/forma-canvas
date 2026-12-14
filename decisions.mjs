import { randomUUID as uid } from "node:crypto";

const limit = 16;
const questionLimit = 32;

export function required(value, label, max) {
  const text = typeof value === "string" && value.trim();
  if (!text || text.length > max)
    throw Error(`${label} must be between 1 and ${max} characters.`);
  return text;
}

export function snapshot(p, { commentId, expectedText }) {
  if (commentId === undefined && expectedText === undefined) return;
  if (typeof commentId !== "string" || !commentId.trim())
    throw Error("Choose a comment first.");
  const comment = p.items.find(
    (i) => i.id === commentId && i.kind === "comment",
  );
  if (!comment) throw Error("Comment no longer exists.");
  const { id, text, author = "", target, anchor, x, y } = comment;
  if (typeof text !== "string" || !text.trim() || text !== expectedText)
    throw Error("Comment changed. Reopen it before continuing.");
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    typeof author !== "string" ||
    (target != null && typeof target !== "string") ||
    (anchor != null && typeof anchor !== "string")
  )
    throw Error("Invalid comment details.");
  if (active(p).some((d) => d.source?.id === id))
    throw Error("This comment already has an active decision.");
  if (openQuestions(p).some((q) => q.source?.id === id))
    throw Error("This comment already has an open question. Answer it in Questions.");
  const source = { id, text, author, x, y };
  if (anchor) source.anchor = anchor;
  if (target) {
    source.target = target;
    source.artefactId = target.split(" ", 1)[0];
    const item = p.items.find((i) => i.id === source.artefactId);
    if (typeof item?.name === "string") source.artefactName = item.name;
  }
  return source;
}

function active(p) {
  return (p.decisions ?? []).filter((d) => d.retiredAt == null);
}

export function openQuestions(p) {
  const ids = new Set(active(p).map((d) => d.id));
  return (p.questions ?? []).filter((q) => !ids.has(q.decisionId));
}

export function checkQuestionSpace(p, reopening = false) {
  const open = openQuestions(p).length;
  if (open >= questionLimit)
    throw Error(`Settle a question first. Only ${questionLimit} can be open.`);
  // When every decision reopens a question, leave room to retire one.
  if (
    !reopening &&
    open === questionLimit - 1 &&
    active(p).filter((d) => d.questionId).length === limit
  )
    throw Error("Retire a decision first to make room for more answers.");
}

function appendDecision(p, decision) {
  const current = active(p);
  if (current.length >= limit)
    throw Error(`Retire a decision first. Only ${limit} can be active.`);
  if (
    decision.source &&
    current.some((d) => d.source?.id === decision.source.id)
  )
    throw Error("This comment already has an active decision.");
  p.decisions ??= [];
  p.decisions.push(decision);
}

export function recordDecision(p, b) {
  const decision = {
    id: uid(),
    statement: required(b.statement, "Statement", 200),
    reason: required(b.reason, "Reason", 600),
    author: required(b.author, "Author", 80),
    createdAt: Date.now(),
  };
  const source = snapshot(p, b);
  if (source) decision.source = source;
  appendDecision(p, decision);
}

export function recordAnswer(p, question, author) {
  const { optionId, reason, author: proposedBy } = question.proposal;
  const option = question.options.find((o) => o.id === optionId);
  if (!option) throw Error("The proposed option no longer exists.");
  const decision = {
    id: uid(),
    statement: option.label,
    reason,
    author,
    createdAt: Date.now(),
    questionId: question.id,
    questionTitle: question.title,
    proposedBy,
    optionId,
  };
  if (question.source) decision.source = { ...question.source };
  appendDecision(p, decision);
  question.decisionId = decision.id;
}

export function retireDecision(p, b) {
  const decision = active(p).find((d) => d.id === b.key);
  if (!decision) throw Error("No active decision found.");
  const question = p.questions?.find((q) => q.decisionId === decision.id);
  if (question) checkQuestionSpace(p, true);
  decision.retiredBy = required(b.author, "Author", 80);
  decision.retiredAt = Date.now();
  if (question) {
    delete question.decisionId;
    delete question.proposal;
    question.revision++;
  }
}

// Keep evidence on the board and leave the artefact budget for references.
export function decisionContext(p) {
  return active(p).map(({ id, statement, reason }) => ({
    id,
    statement,
    reason,
  }));
}
