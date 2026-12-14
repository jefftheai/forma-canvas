import { randomUUID as uid } from "node:crypto";

const limit = 16;

function required(value, label, max) {
  const text = typeof value === "string" && value.trim();
  if (!text || text.length > max)
    throw Error(`${label} must be between 1 and ${max} characters.`);
  return text;
}

function snapshot(p, { commentId, expectedText }) {
  if (typeof commentId !== "string" || !commentId.trim())
    throw Error("Choose a comment first.");
  const comment = p.items.find(
    (i) => i.id === commentId && i.kind === "comment",
  );
  if (!comment) throw Error("Comment no longer exists.");
  const { id, text, author = "", target, anchor, x, y } = comment;
  if (typeof text !== "string" || !text.trim() || text !== expectedText)
    throw Error("Comment changed. Reopen it before recording a decision.");
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    typeof author !== "string" ||
    (target != null && typeof target !== "string") ||
    (anchor != null && typeof anchor !== "string")
  )
    throw Error("Invalid comment details.");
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

export function recordDecision(p, b) {
  const current = active(p);
  if (current.length >= limit)
    throw Error(`Retire a decision first. Only ${limit} can be active.`);
  const decision = {
    id: uid(),
    statement: required(b.statement, "Statement", 200),
    reason: required(b.reason, "Reason", 600),
    author: required(b.author, "Author", 80),
    createdAt: Date.now(),
  };
  if (b.commentId !== undefined || b.expectedText !== undefined) {
    decision.source = snapshot(p, b);
    if (current.some((d) => d.source?.id === b.commentId))
      throw Error("This comment already has an active decision.");
  }
  p.decisions ??= [];
  p.decisions.push(decision);
}

export function retireDecision(p, b) {
  const decision = active(p).find((d) => d.id === b.key);
  if (!decision) throw Error("No active decision found.");
  decision.retiredBy = required(b.author, "Author", 80);
  decision.retiredAt = Date.now();
}

// Keep evidence on the board and leave the artefact budget for references.
export function decisionContext(p) {
  return active(p).map(({ id, statement, reason }) => ({
    id,
    statement,
    reason,
  }));
}
