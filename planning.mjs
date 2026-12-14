import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { batchesFor, review } from "./public/epic.js";

function field(value, name, max, required = false) {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    throw Error(`${name} must be ${required ? "1" : "0"} to ${max} characters.`);
  return value.trim();
}

function links(values, name, max, valid) {
  if (!Array.isArray(values) || values.length > max || new Set(values).size !== values.length)
    throw Error(`Choose at most ${max} different ${name}.`);
  if (!values.every((id) => typeof id === "string" && id && valid(id)))
    throw Error(`Some ${name} are no longer available. Review the links and try again.`);
  return [...values];
}

export function savePlan(p, b) {
  const revision = p.epic?.revision ?? 0;
  if (revision !== b.revision) throw Error("The plan changed. Review the latest version before saving.");
  if (!Array.isArray(b.steps) || b.steps.length > 24) throw Error("A plan holds up to 24 steps.");
  const steps = b.steps.map((step) => {
    if (typeof step?.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(step.id))
      throw Error("Use a valid step ID.");
    return {
      id: step.id,
      title: field(step.title, "Step title", 140, true),
      detail: field(step.detail, "Step detail", 1000),
      dependsOn: links(step.dependsOn, "dependencies", 23, (id) => id !== step.id),
      artefactIds: links(step.artefactIds, "artefacts", 64, (id) =>
        p.items.some((i) => i.id === id && ["doc", "pane"].includes(i.kind))),
      decisionIds: links(step.decisionIds, "decisions", 16, (id) =>
        p.decisions?.some((d) => d.id === id && !d.retiredAt)),
    };
  });
  batchesFor(steps);
  p.epic = {
    revision: revision + 1,
    intent: field(b.intent, "Intent", 800),
    acceptance: field(b.acceptance, "Acceptance criteria", 1600),
    steps,
  };
}

export function crystallise(p, b) {
  const author = field(b.author, "Author", 80, true);
  const { blockers, current, input } = review(p);
  if (blockers.length) throw Error(blockers[0]);
  if (current) throw Error("The latest handover already matches this project.");
  if (!isDeepStrictEqual(b.input, input))
    throw Error("The project changed. Check the latest handover before confirming.");
  p.snapshots ??= [];
  p.snapshots.push({
    ...structuredClone(input), id: randomUUID(), version: p.snapshots.length + 1,
    author, createdAt: Date.now(),
  });
}
