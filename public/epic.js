// Browsers only expose randomUUID in secure contexts. LAN previews use HTTP.
export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (n, i) =>
    ([4, 6, 8, 10].includes(i) ? "-" : "") + n.toString(16).padStart(2, "0"),
  ).join("");
}

export function openQuestions(project) {
  const active = new Set((project.decisions ?? []).filter((d) => !d.retiredAt).map((d) => d.id));
  return (project.questions ?? []).filter((q) => !active.has(q.decisionId));
}

export function batchesFor(steps) {
  const left = new Set(steps.map((s) => s.id));
  if (left.size !== steps.length) throw Error("Each step needs a different ID.");
  for (const step of steps) {
    if (step.dependsOn.some((id) => !left.has(id)))
      throw Error(`A dependency of ${step.title} is missing.`);
  }
  const batches = [];
  while (left.size) {
    const ready = steps.filter((s) => left.has(s.id) && s.dependsOn.every((id) => !left.has(id)));
    if (!ready.length) throw Error("The plan contains a dependency loop.");
    batches.push(ready.map((s) => s.id));
    for (const step of ready) left.delete(step.id);
  }
  return batches;
}

export function review(project) {
  const { intent = "", acceptance = "", steps = [] } = project.epic ?? {};
  const blockers = [];
  if (!project.name?.trim()) blockers.push("Name this project on the canvas.");
  if (!intent.trim()) blockers.push("Describe the intent in Plan.");
  if (!acceptance.trim()) blockers.push("Add acceptance criteria in Plan.");
  if (!steps.length) blockers.push("Add at least one step in Plan.");
  let batches = [];
  try {
    batches = batchesFor(steps);
  } catch (error) {
    blockers.push(error.message);
  }
  const decisions = (project.decisions ?? []).filter((d) => !d.retiredAt).map((d) => ({
    id: d.id, statement: d.statement, reason: d.reason, author: d.author,
    ...(d.questionTitle && { questionTitle: d.questionTitle }),
    ...(d.proposedBy && { proposedBy: d.proposedBy }),
  }));
  const pending = openQuestions(project);
  for (const q of pending) {
    if (q.blocking) blockers.push(`Answer the blocking question: ${q.title}`);
  }
  const open = pending.filter((q) => !q.blocking).map(({ id, title }) => ({ id, title }));
  const artefacts = new Map();
  for (const step of steps) {
    if (step.decisionIds.some((id) => !decisions.some((d) => d.id === id)))
      blockers.push(`Replace or unlink the retired decision on ${step.title}.`);
    for (const id of step.artefactIds) {
      if (artefacts.has(id)) continue;
      const item = project.items.find((i) => i.id === id);
      if (!item || !["pane", "doc"].includes(item.kind)) {
        blockers.push(`Replace or unlink the missing artefact on ${step.title}.`);
        continue;
      }
      const content = item.kind === "pane" ? item.html : item.text;
      if (item.progress || item.failure || typeof content !== "string" || !content.trim()) {
        blockers.push(`Finish or unlink ${item.name || "the empty artefact"} on ${step.title}.`);
        continue;
      }
      artefacts.set(id, { id, name: item.name || "Untitled", kind: item.kind, content });
    }
  }
  const input = {
    schema: "forma.epic.v1", project: { id: project.id, name: project.name },
    intent, acceptance, steps, batches, decisions, openQuestions: open,
    artefacts: [...artefacts.values()],
  };
  const encoded = JSON.stringify(input);
  if (new TextEncoder().encode(encoded).length > 400000)
    blockers.push("The handover exceeds 400 kB. Link fewer artefacts or shorten their content.");
  const latest = project.snapshots?.at(-1);
  const current = !!latest && !blockers.length && Object.keys(input).every(
    (key) => JSON.stringify(latest[key]) === JSON.stringify(input[key]),
  );
  return { blockers, batches, current, input };
}
