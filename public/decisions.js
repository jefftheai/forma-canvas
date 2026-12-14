import { mountDecisionStory } from "./decision-story.js";

export function createDecisionControls({ dialog, api, icon, project, author, focus, resolve }) {
  let story;
  function clear() {
    story?.destroy();
    story = null;
    dialog.classList.remove("decision-dialog", "decision-form");
    dialog.removeAttribute("aria-label");
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open) clear();
  });

  function open(initialId, current = project()) {
    clear();
    dialog.classList.add("decision-dialog");
    dialog.setAttribute("aria-label", "Decisions");
    const root = document.createElement("div");
    dialog.replaceChildren(root);
    story = mountDecisionStory(root, {
      project: current,
      initialId,
      onClose: () => dialog.close(),
      onAdd: () => record(),
      onRetire: (decision) => record(null, decision),
      onFocus: (decision) => {
        dialog.close();
        focus(decision);
      },
    });
    if (!dialog.open) dialog.showModal();
    else root.querySelector("button")?.focus();
  }

  function record(comment, retiring) {
    clear();
    const { id } = project();
    const source = comment && { commentId: comment.id, expectedText: comment.text };
    const title = retiring ? "Retire decision" : "Record decision";
    dialog.classList.add("decision-form");
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = `
      <header><strong>${title}</strong><button aria-label="Close">${icon("x")}</button></header>
      <form>
        <div class="decision-evidence" hidden><strong></strong><blockquote></blockquote></div>
        ${retiring ? "" : `
          <label>What did you decide?
            <textarea name="statement" required maxlength="200" rows="2" placeholder="Count each completed run once."></textarea>
          </label>
          <label>Why?
            <textarea name="reason" required maxlength="600" rows="3" placeholder="Explain which trade-off mattered and where this applies."></textarea>
          </label>`}
        <p>${retiring
          ? "This decision will stay in history. Future Codex requests will no longer include it as a decision. Any open comments stay on the canvas."
          : "Everyone in this project will see this decision. Forma will include the decision and reason in future Codex requests."}</p>
        <div role="alert"></div>
        <footer><button type="button">Cancel</button><button type="submit" class="primary">${title}</button></footer>
      </form>`;
    const form = dialog.querySelector("form");
    if (project().previewComment)
      form.querySelector("p").textContent = retiring
        ? "The decision will stay in History. Open comments stay on the canvas."
        : "This saves the decision in the preview only. Nothing goes to Codex.";
    const submit = form.querySelector("[type=submit]");
    if (comment || retiring) {
      const evidence = form.querySelector(".decision-evidence");
      evidence.hidden = false;
      evidence.querySelector("strong").textContent = retiring
        ? "Current decision"
        : `From ${comment.author || "a comment"} · A copy stays after Resolve`;
      evidence.querySelector("blockquote").textContent = retiring?.statement ?? source.expectedText;
    }
    function cancel() {
      if (comment) dialog.close();
      else open(retiring?.id);
    }
    dialog.querySelector("header button").onclick = cancel;
    form.querySelector("[type=button]").onclick = cancel;
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const error = form.querySelector('[role="alert"]');
      const values = Object.fromEntries(new FormData(form));
      if (!retiring && (!values.statement.trim() || !values.reason.trim())) {
        error.textContent = "Add both the decision and the reason.";
        return;
      }
      submit.disabled = true;
      try {
        const result = await api(retiring ? "retireDecision" : "recordDecision", {
          id,
          author: author(),
          ...(retiring ? { key: retiring.id } : { ...values, ...source }),
        });
        if (dialog.open && form.isConnected && project()?.id === id)
          open(retiring?.id ?? result.decisions.at(-1).id, result);
      } catch (err) {
        error.textContent = err.message;
        submit.disabled = false;
      }
    };
    if (!dialog.open) dialog.showModal();
    form.querySelector(retiring ? "[type=button]" : "textarea").focus();
  }

  function active() {
    return (project().decisions || []).filter((d) => !d.retiredAt);
  }
  function fromComment(comment) {
    const saved = active().find((d) => d.source?.id === comment.id);
    if (saved) open(saved.id);
    else record(comment);
  }
  function sync() {
    const list = active();
    const trigger = document.getElementById("decisions");
    trigger.dataset.count = list.length;
    trigger.title = `Project decisions (${list.length})`;
    const byItem = new Map();
    const pinned = new Set();
    for (const { id, source } of list) {
      if (!source) continue;
      pinned.add(source.id);
      if (!source.artefactId) continue;
      const links = byItem.get(source.artefactId) || [];
      links.push(id);
      byItem.set(source.artefactId, links);
    }
    for (const pin of document.querySelectorAll(".comment .decision-pin")) {
      const saved = pinned.has(pin.closest("article").id);
      pin.title = saved ? "View decision" : "Record decision";
      pin.setAttribute("aria-label", pin.title);
      pin.classList.toggle("recorded", saved);
    }
    for (const bar of document.querySelectorAll("#world .artefact-tools")) {
      const ids = byItem.get(bar.closest("article").id);
      let chip = bar.parentElement.querySelector(".decision-chip");
      if (!ids) {
        chip?.remove();
        continue;
      }
      if (!chip) {
        chip = document.createElement("button");
        chip.className = "decision-chip";
        bar.before(chip);
      }
      chip.textContent = `${ids.length} decision${ids.length === 1 ? "" : "s"}`;
      chip.onclick = () => open(ids.at(-1));
    }
    if (project().previewComment) preview(pinned);
    if (dialog.open) story?.update(project());
  }
  function preview(pinned) {
    const { items, previewComment } = project();
    const comment = items.find((i) => i.id === previewComment);
    const dock = document.getElementById("dock");
    let panel = dock.querySelector(".decision-preview");
    if (!panel) {
      dock.querySelector(".composer").hidden = true;
      panel = document.createElement("section");
      panel.className = "decision-preview";
      panel.innerHTML = `<small>Preview · Changes reset on restart</small>
        <div></div><footer><button>Read decisions</button><button></button></footer>`;
      dock.append(panel);
      panel.querySelector("button").onclick = () => open();
    }
    const saved = pinned.has(previewComment);
    panel.querySelector("div").textContent = comment
      ? comment.author + ": " + comment.text
      : saved ? "The comment is gone. Its decision is still here." : "The comment is no longer on the canvas.";
    const next = panel.querySelector("button:last-child");
    next.hidden = !comment;
    next.textContent = saved ? "Resolve comment" : "Record decision";
    next.onclick = () => saved ? resolve(comment) : fromComment(comment);
  }
  return { open, sync, fromComment };
}
