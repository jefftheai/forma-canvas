function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child != null));
  return node;
}

const box = (name, ...children) => el("div", name, ...children);
const row = (...children) => box("fq-row", ...children);
const note = (text) => box("fq-note", text);
const letter = (index) => String.fromCharCode(65 + index);
const blank = () => ({ label: "", detail: "" });
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

function button(text, click, style = "quiet") {
  const node = el("button", style, text);
  node.type = "button";
  node.onclick = click;
  return node;
}

function field(label, draft, key, max, placeholder = "") {
  const input = el(max > 160 ? "textarea" : "input");
  input.value = draft[key] || "";
  input.placeholder = placeholder;
  input.maxLength = max;
  input.oninput = () => { draft[key] = input.value; };
  return el("label", "fq-field", label, input);
}

function select(label, entries, value, change) {
  const node = el("select");
  node.setAttribute("aria-label", label);
  for (const [id, text] of entries) node.add(new Option(text, id));
  node.value = value;
  node.onchange = () => change(node.value);
  return node;
}

// Parse in inert template content. Only copy visual elements, never navigation,
// resource hints, nested documents or event handlers into the sandbox.
function design(item) {
  const template = document.implementation.createHTMLDocument().createElement("template");
  template.innerHTML = item.html || "";
  for (const node of template.content.querySelectorAll("*")) {
    if (!/^(div|section|article|main|aside|nav|header|footer|figure|figcaption|ol|ul|li|dl|dd|dt|table|thead|tbody|tfoot|tr|th|td|a|span|h[1-6]|p|b|i|u|em|small|strong|blockquote|pre|code|br|hr|label|button|input|img|style|svg|g|circle|rect|line|path|polyline|polygon|text)$/i.test(node.localName)) {
      node.remove();
      continue;
    }
    for (const attr of Array.from(node.attributes)) {
      if (/^(id|class|style|value|placeholder|alt|width|height|viewBox|fill|stroke|stroke-width|d|points|x|y|x1|y1|x2|y2|cx|cy|rx|ry|r|transform|data-[\w-]+)$/.test(attr.name)) continue;
      if (node.localName === "img" && attr.name === "src" && /^data:image\//i.test(attr.value)) continue;
      node.removeAttributeNode(attr);
    }
    if (node.localName === "style") node.textContent = node.textContent.replaceAll("<", "\\3c ");
  }
  const frame = el("iframe");
  frame.title = `Static preview of ${item.name}`;
  frame.inert = true;
  frame.setAttribute("sandbox", "");
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">` + template.innerHTML;
  return box("fq-design", frame);
}

function duration(index) {
  const elapsed = index === 1;
  const bar = box("fq-timeline");
  for (const [i, seconds] of [0.5, 2, 0.5, 5, 0.24].entries()) {
    const segment = box(i % 2 ? "fq-wait" : "fq-work");
    segment.style.flexGrow = seconds;
    segment.title = `${i % 2 ? "Wait" : "Attempt"} · ${seconds}s`;
    bar.append(segment);
  }
  const metric = box("fq-metric" + (elapsed ? " fq-elapsed" : ""),
    row(box("eyebrow", "Example run"), box("fq-success", "✓ Delivered")),
    box("fq-number", elapsed ? "8.24" : "1.24", el("span", "", "s")),
    box("fq-unit", elapsed ? "Time to delivery" : "Execution time"),
    bar,
    row(box("fq-key", "3 attempts · 1.24s"), box("fq-key fq-delay", "2 waits · 7s")),
    note(elapsed
      ? "The customer waited through both retries. Count the 2s and 5s pauses."
      : "The system worked for 0.50s, 0.50s and 0.24s. Pause the timer between attempts."),
  );
  metric.setAttribute("aria-live", "polite");
  return metric;
}

export function mountQuestions(root, ctx) {
  const view = box("fq");
  root.replaceChildren(view);
  let project, questions, items, decisions, current, creating, destroyed;
  let busy = false;
  const creations = new Map();
  const drafts = new Map();
  const findItem = (id) => items.find((item) => item.id === id);
  const outcome = (q) => decisions.find((d) => d.id === q.decisionId && d.retiredAt == null);
  const status = (q) => outcome(q) ? "Agreed" : q.proposal ? "Proposed" : "Open";
  const hasOption = (o) => o && (o.label || o.detail || o.artefactId);
  const hasAnswer = (d) => d && (d.challenge || hasOption(d.option) || [...d.reasons.values()].some((r) => r.reason));
  const hasQuestion = (d) => d.title || d.options.some(hasOption) || d.blocking || d.options.length > 2;

  function update(p, target) {
    if (destroyed) return;
    project = p;
    questions = p.questions ?? [];
    decisions = p.decisions ?? [];
    items = p.items ?? [];
    if (target?.create) {
      const id = target.commentId || "";
      if (!creations.has(id)) {
        const pin = findItem(id);
        creations.set(id, {
          title: pin?.text?.slice(0, 240) ?? "", blocking: false,
          options: [blank(), blank()], commentId: id, expectedText: pin?.text,
        });
      }
      creating = creations.get(id);
    } else if (target?.id) {
      current = target.id;
      creating = null;
    }
    if (!questions.some((q) => q.id === current))
      current = (questions.find((q) => !outcome(q)) ?? questions[0])?.id;
    if (!current && !creating) return update(p, { create: true });
    render(!target);
  }

  async function save(action, payload, done) {
    if (busy) return;
    busy = view.inert = true;
    try {
      const p = await ctx.act(action, payload);
      if (!destroyed) update(p, done?.(p));
    } catch (error) {
      if (!destroyed) ctx.notice(error.message);
    } finally {
      busy = view.inert = false;
    }
  }

  function render(restoreFocus = false) {
    const focused = view.contains(document.activeElement) && document.activeElement;
    const inputs = () => [...view.querySelectorAll("input, textarea, select")];
    const index = restoreFocus && focused ? inputs().indexOf(focused) : -1;
    const entries = questions.map((q) => [q.id,
      `${status(q)}${hasAnswer(drafts.get(q.id)) ? " · Draft" : ""} · ${q.title}`]);
    for (const [id, d] of creations) {
      if (creating === d || hasQuestion(d))
        entries.push([`draft:${id}`, `Draft · ${d.title || "New question"}`]);
    }
    const jump = select("Jump to question", entries,
      creating ? `draft:${creating.commentId}` : current,
      (key) => update(project, key.startsWith("draft:")
        ? { create: true, commentId: key.slice(6) } : { id: key }));
    const top = box("fq-top", entries.length > 1 ? jump : box("eyebrow", creating ? "Draft" : "Question"));
    if (!creating || creating.commentId)
      top.append(button("+ New question", () => update(project, { create: true })));
    view.replaceChildren(top, creating ? editor(creating) : question(questions.find((q) => q.id === current)));
    const input = inputs()[index];
    if (input && input.closest("label")?.firstChild?.textContent === focused.closest("label")?.firstChild?.textContent && input.tagName === focused.tagName) {
      input.focus({ preventScroll: true });
      if (focused.selectionStart != null) input.setSelectionRange(focused.selectionStart, focused.selectionEnd);
      input.scrollTop = focused.scrollTop;
    }
  }

  function optionEditor(option, index, remove) {
    const links = [["", "No link"], ...items
      .filter((item) => item.kind === "pane" || item.kind === "doc")
      .map((item) => [item.id, `${item.kind === "pane" ? "Design" : "Doc"} · ${item.name}`])];
    if (option.artefactId && !findItem(option.artefactId))
      links.push([option.artefactId, "Source removed · choose another"]);
    return box("fq-edit-option",
      row(box("eyebrow", `Option ${letter(index)}`), remove && button("Remove", remove, "fq-link")),
      field("Answer", option, "label", 160, "What could we choose?"),
      field("Detail (optional)", option, "detail", 400, "What changes with this answer?"),
      el("label", "fq-field", "Link a design or doc", select(`Link for option ${letter(index)}`, links,
        option.artefactId || "", (value) => {
          if (value) option.artefactId = value;
          else delete option.artefactId;
        })),
    );
  }

  function editor(d) {
    const panel = box("fq-stack", el("h2", "", "New question"));
    const pin = findItem(d.commentId);
    if (d.detached) {
      panel.append(note("This question will be saved without the pin."));
    } else if (d.commentId) {
      panel.append(box("fq-source", note("From a pinned comment"), d.expectedText));
      if (!pin || pin.text !== d.expectedText) {
        panel.append(row(note(pin ? `Comment changed: ${pin.text}` : "Comment removed."),
          pin && button("Use updated comment", () => { d.expectedText = pin.text; render(); }),
          button("Detach comment", () => { d.detached = true; render(); })));
      }
    } else {
      const taken = new Set([
        ...questions.map((q) => q.source?.id),
        ...decisions.filter((d) => !d.retiredAt).map((d) => d.source?.id),
      ]);
      const pins = items.filter((i) => i.kind === "comment" && i.text?.trim() && !taken.has(i.id));
      if (pins.length) panel.append(select("Start from a pinned comment",
        [["", "Start from a pinned comment…"], ...pins.map((i) => [i.id, `${i.author || "Comment"} · ${i.text}`])],
        "", (commentId) => update(project, { create: true, commentId })));
    }
    const check = el("input");
    check.type = "checkbox";
    check.checked = d.blocking;
    check.onchange = () => { d.blocking = check.checked; };
    panel.append(field("Question", d, "title", 240, "What do we need to decide?"),
      el("label", "fq-check", check, "Block handover until we agree"),
      box("fq-grid", ...d.options.map((o, i) => optionEditor(o, i, d.options.length > 2 ? () => {
        d.options.splice(i, 1);
        render();
      } : null))),
    );
    const actions = row();
    if (d.options.length < 6) actions.append(button("+ Add option", () => { d.options.push(blank()); render(); }));
    actions.append(button("Discard draft", () => {
      creations.delete(d.commentId);
      creating = null;
      update(project);
    }, "fq-link"), button("Create question", () => {
      if (!d.title.trim() || d.options.some((o) => !o.label.trim()))
        return ctx.notice("Write a question and an answer for each option.");
      const payload = { title: d.title, options: d.options, blocking: d.blocking };
      if (d.commentId && !d.detached) {
        if (!pin || pin.text !== d.expectedText) return ctx.notice("Check the pinned comment first.");
        Object.assign(payload, { commentId: d.commentId, expectedText: d.expectedText });
      }
      const known = new Set(questions.map((q) => q.id));
      save("createQuestion", payload, (p) => {
        creations.delete(d.commentId);
        creating = null;
        const added = p.questions.findLast((q) => !known.has(q.id) && q.title === d.title.trim());
        return { id: added?.id ?? p.questions.at(-1)?.id };
      });
    }, "primary"));
    panel.append(actions);
    return panel;
  }

  function source(s) {
    const item = findItem(s.id) || findItem(s.artefactId);
    return box("fq-source", note([s.author, s.artefactName].filter(Boolean).join(" · ") || "Original comment"),
      box("fq-text", s.text), item && button("Show on canvas ↗", () => ctx.focus(item.id), "fq-link"));
  }

  function preview(id) {
    const item = findItem(id);
    if (!item) return note("Linked source removed");
    return box("fq-preview",
      item.kind === "pane" ? design(item) : box("fq-doc fq-text", item.text || "Empty document"),
      button(`${item.name} ↗`, () => ctx.focus(id), "fq-link"));
  }

  function question(q) {
    const agreed = outcome(q);
    const proposal = agreed ? null : q.proposal;
    const act = (name, fields, done) => save(name, { key: q.id, revision: q.revision, ...fields }, done);
    if (!drafts.has(q.id)) drafts.set(q.id, { reasons: new Map() });
    const d = drafts.get(q.id);
    const chosen = agreed?.optionId || proposal?.optionId;
    if (d.chosen !== chosen) {
      d.selected = chosen;
      d.chosen = chosen;
    }
    const index = Math.max(0, q.options.findIndex((o) => o.id === d.selected));
    const selected = q.options[index];
    const byline = row(box("fq-status", status(q)), note(`Asked by ${q.author} · ${date.format(q.createdAt)}`));
    if (!agreed) byline.append(button(q.blocking ? "Blocking handover · Unblock" : "Make blocking",
      () => act("setBlocking", { blocking: !q.blocking }), q.blocking ? "fq-blocking" : "quiet"));
    const panel = box("fq-stack", byline, el("h2", "", q.title));
    if (q.source) {
      const pin = q.source;
      const item = findItem(pin.id) || findItem(pin.artefactId);
      if (pin.text !== q.title || !item) panel.append(source(pin));
      else {
        const name = pin.author && pin.author !== q.author ? ` · ${pin.author}` : "";
        panel.append(button(`Show on canvas · ${pin.artefactName || "Comment"}${name} ↗`, () => ctx.focus(item.id), "fq-link fq-pin"));
      }
    }
    const challenges = [...(q.challenges ?? [])].reverse();
    if (!chosen && challenges.length) panel.append(historyEntry(q, challenges.shift()));
    const isRun = q.comparison === "duration";
    const options = box(isRun ? "fq-choices" : "fq-grid");
    q.options.forEach((o, i) => {
      const pick = button(box("fq-option-title", box("fq-letter", letter(i)), o.label), () => {
        d.selected = o.id;
        render();
        view.querySelector(".fq-pick[aria-pressed=true]").focus({ preventScroll: true });
      }, "fq-pick");
      pick.setAttribute("aria-pressed", o === selected);
      if (o.detail) pick.append(box("fq-note fq-text", o.detail));
      if (isRun && i < 2) pick.append(box("fq-time", i ? "8.24s" : "1.24s"));
      if (chosen === o.id) pick.append(box("fq-success", status(q)));
      if (!chosen && o !== selected && d.reasons.get(o.id)?.reason)
        pick.append(note("Draft reason"));
      options.append(box("fq-option" + (o === selected ? " fq-selected" : ""), pick, o.artefactId && preview(o.artefactId)));
    });
    panel.append(box("eyebrow", "Compare answers"), isRun && index < 2 ? box("fq-run", duration(index), options) : options);
    if (agreed) {
      panel.append(box("fq-response fq-agreed", box("eyebrow", `Agreed by ${agreed.author} · ${date.format(agreed.createdAt)}`),
        el("strong", "", agreed.statement), box("fq-text", agreed.reason),
        row(note(`Proposed by ${agreed.proposedBy || agreed.author}`), button("View decision", () => ctx.decision(agreed.id)))));
    } else if (proposal) {
      const label = q.options.find((o) => o.id === proposal.optionId)?.label;
      const response = box("fq-response", box("eyebrow", `Proposed by ${proposal.author} · ${date.format(proposal.createdAt)}`),
        el("strong", "", label), box("fq-text", proposal.reason));
      const stamp = JSON.stringify(proposal);
      if (d.challenging && d.stamp === stamp) {
        response.append(field("Why challenge this answer?", d, "challenge", 600, "What have we missed?"),
          row(button("Send challenge", () => {
            if (!d.challenge?.trim()) return ctx.notice("Explain the challenge first.");
            act("challengeAnswer", { reason: d.challenge }, () => { d.challenge = ""; d.challenging = false; });
          }, "primary"), button("Back", () => { d.challenging = false; render(); })));
      } else {
        response.append(note("Agreement records this proposal as a decision. A challenge reopens the question."),
          row(button("Agree and record decision", () => act("agreeAnswer"), "primary"), button("Challenge", () => {
            d.challenging = true;
            d.stamp = stamp;
            render();
          })));
      }
      panel.append(response);
    } else {
      if (!d.reasons.has(selected.id)) d.reasons.set(selected.id, {});
      const draft = d.reasons.get(selected.id);
      panel.append(box("fq-response", el("strong", "", `Propose ${letter(index)} · ${selected.label}`),
        field(`Why choose ${letter(index)}?`, draft, "reason", 600, "Explain the trade-off for the next person."),
        row(button("Propose answer", () => {
          if (!draft.reason?.trim()) return ctx.notice("Add a reason for your proposal.");
          act("proposeAnswer", { optionId: selected.id, reason: draft.reason }, () => { d.reasons.delete(selected.id); });
        }, "primary"), note("A proposal needs explicit agreement."))));
    }
    if (!agreed && q.options.length < 6) {
      if (d.option) panel.append(optionEditor(d.option, q.options.length),
        row(button("Add alternative", () => {
          if (!d.option.label.trim()) return ctx.notice("Name your alternative first.");
          act("addOption", { option: d.option }, (p) => {
            delete d.option;
            d.selected = p.questions.find((item) => item.id === q.id)?.options.at(-1)?.id;
          });
        }, "primary"), button("Discard alternative", () => { delete d.option; render(); })));
      else panel.append(row(button("+ Add alternative", () => { d.option = blank(); render(); })));
    }
    const saved = [
      ...q.options.map((o) => {
        const reason = d.reasons.get(o.id)?.reason;
        return chosen && reason && `${o.label}: ${reason}`;
      }),
      (!proposal || d.stamp !== JSON.stringify(proposal)) && d.challenge,
      (agreed || q.options.length >= 6) && hasOption(d.option) && [d.option.label, d.option.detail, findItem(d.option.artefactId)?.name].filter(Boolean).join(" · "),
    ].filter(Boolean);
    if (saved.length) panel.append(box("fq-source", note("The question changed. Your unsent draft is still here."),
      box("fq-text", saved.join("\n")), button("Discard unsent draft", () => {
        if (chosen) d.reasons.clear();
        if (!proposal || d.stamp !== JSON.stringify(proposal)) d.challenge = "";
        if (agreed || q.options.length >= 6) delete d.option;
        render();
      }, "fq-link")));
    for (const challenge of challenges) panel.append(historyEntry(q, challenge));
    return panel;
  }

  function historyEntry(q, c) {
    const label = q.options.find((o) => o.id === c.optionId)?.label;
    return box("fq-history", note(`${c.proposal.author} proposed ${label}`), box("fq-text", c.proposal.reason),
      note(`Challenged by ${c.author} · ${date.format(c.createdAt)}`), box("fq-text", c.reason));
  }

  update(ctx.project(), ctx.initial);
  return {
    update,
    dirty: () => busy || [...creations.values()].some(hasQuestion) || [...drafts.values()].some(hasAnswer),
    destroy() {
      destroyed = true;
      view.remove();
    },
  };
}
