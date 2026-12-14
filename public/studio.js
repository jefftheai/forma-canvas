import { openQuestions, review } from "./epic.js";
import { mountQuestions } from "./questions.js";
import { mountPlan } from "./plan.js";
import { mountHandover } from "./handover.js";

const views = {
  overview: mountOverview,
  questions: mountQuestions,
  plan: mountPlan,
  handover: mountHandover,
};

export function createStudio({ project, author, api, navigate, decision, profile, prepare }) {
  const dialog = document.createElement("dialog");
  dialog.className = "studio";
  dialog.setAttribute("aria-label", "Project workspace");
  dialog.innerHTML = `
    <div class="studio-top">
      <div class="studio-bar">
        <button class="studio-back" aria-label="Back to canvas" title="Back to canvas">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7"/></svg>Canvas
        </button>
        <strong class="studio-name"></strong>
        <div class="studio-tabs" role="group" aria-label="Project views">
          <button data-tab="overview">Overview</button>
          <button data-tab="questions">Questions <span></span></button>
          <button data-tab="plan">Plan</button>
          <button data-tab="handover">Handover</button>
        </div>
        <button class="studio-user" title="Edit display name"></button>
      </div>
      <button class="studio-unsaved" hidden>Unsaved plan · Return to draft</button>
    </div>
    <div class="studio-scroll"><div class="studio-body"></div></div>
    <div class="studio-notice" role="status" hidden></div>`;
  document.body.append(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  const tabs = new Map();
  const scroll = $(".studio-scroll");
  let current, timer, projectId;

  function notice(message) {
    const el = $(".studio-notice");
    el.hidden = false;
    el.textContent = message;
    clearTimeout(timer);
    timer = setTimeout(() => (el.hidden = true), 4800);
  }
  function dirty() {
    return [...tabs.values()].some(({ view }) => view.dirty?.());
  }
  function planDirty() {
    return !!tabs.get("plan")?.view.dirty?.();
  }
  function inspect(saved) {
    const result = review(saved);
    if (planDirty()) result.blockers.unshift("Save or discard your plan edits before crystallising.");
    return result;
  }
  function close(force = false) {
    if (!dialog.open) return true;
    if (!force && dirty() && !confirm("Discard your unsaved draft and return to the canvas?")) return false;
    dialog.close();
    for (const { view } of tabs.values()) view.destroy();
    tabs.clear();
    $(".studio-body").replaceChildren();
    $(".studio-notice").hidden = true;
    clearTimeout(timer);
    projectId = current = undefined;
    return true;
  }
  function focus(id) {
    if (close()) navigate(id);
  }
  async function act(action, data = {}) {
    if (!dialog.open || projectId !== project()?.id) throw Error("Reopen the project.");
    if (action === "crystallise" && planDirty())
      throw Error("Save or discard your plan edits before crystallising.");
    return api(action, { ...data, id: projectId, author: author() });
  }
  function updateBar() {
    const p = project();
    $(".studio-name").textContent = p.name;
    $(".studio-user").textContent = author();
    const count = openQuestions(p).length;
    $("[data-tab=questions] span").textContent = count || "";
    $(".studio-unsaved").hidden = current === "plan" || !planDirty();
  }
  function go(tab = "overview", target) {
    if (!Object.hasOwn(views, tab)) return;
    if (!dialog.open) {
      prepare();
      projectId = project().id;
      dialog.showModal();
    }
    if (current) tabs.get(current).top = scroll.scrollTop;
    for (const [name, entry] of tabs) entry.root.hidden = name !== tab;
    current = tab;
    for (const button of dialog.querySelectorAll("[data-tab]"))
      button.setAttribute("aria-pressed", button.dataset.tab === tab);
    updateBar();
    if (!tabs.has(tab)) {
      const root = document.createElement("div");
      root.className = "studio-view";
      $(".studio-body").append(root);
      const view = views[tab](root, {
        project, author, initial: target, act, go, focus, notice, decision, inspect, sync,
      });
      tabs.set(tab, { view, root, top: 0 });
    } else tabs.get(tab).view.update(project(), target);
    scroll.scrollTop = target ? 0 : tabs.get(tab).top;
  }
  function sync() {
    if (!dialog.open) return;
    if (projectId !== project()?.id) return close(true);
    updateBar();
    tabs.get(current)?.view.update(project());
  }
  function fromPin(item) {
    const q = project().questions?.find((q) => q.source?.id === item.id);
    go("questions", q ? { id: q.id } : { create: true, commentId: item.id });
  }
  $(".studio-tabs").onclick = (event) => {
    const button = event.target.closest("[data-tab]");
    if (button && current !== button.dataset.tab) go(button.dataset.tab);
  };
  $(".studio-back").onclick = () => close();
  $(".studio-user").onclick = profile;
  $(".studio-unsaved").onclick = () => go("plan");
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  window.addEventListener("beforeunload", (e) => {
    if (dirty()) e.preventDefault();
  });
  return { go, fromPin, close, sync, visible: () => dialog.open };
}

function mountOverview(root, ctx) {
  root.innerHTML = `
    <div class="brief">
      <div class="brief-heading">
        <div><div class="eyebrow">Project intent</div><h1></h1></div>
        <button class="quiet" data-intent>Edit plan</button>
      </div>
      <div class="brief-layout">
        <div class="brief-column">
          <section class="brief-questions"><div class="brief-title"><h2>Open questions</h2><button data-ask>+ Ask</button></div><div data-questions></div></section>
          <section><div class="brief-title"><h2>Decisions</h2><button data-decide>View history</button></div><div data-decisions></div></section>
        </div>
        <div class="brief-column">
          <section class="brief-gate"><div class="eyebrow">Handover</div><h2></h2><p></p><button class="primary" data-check></button></section>
          <section><div class="brief-title"><h2>Plan</h2><button data-map>Open graph</button></div><div data-steps></div><div class="brief-accept"></div></section>
          <section><div class="brief-title"><h2>On the canvas</h2></div><div data-sources></div></section>
        </div>
      </div>
    </div>`;
  const $ = (selector) => root.querySelector(selector);
  $("[data-intent]").onclick = $("[data-map]").onclick = () => ctx.go("plan");
  $("[data-ask]").onclick = () => ctx.go("questions", { create: true });
  $("[data-decide]").onclick = () => ctx.decision();
  $("[data-check]").onclick = () => ctx.go("handover");
  function row(title, detail, action, tag = "") {
    const el = document.createElement("button");
    el.className = "brief-row";
    el.innerHTML = `<span></span><strong></strong><small></small>`;
    el.children[0].textContent = tag;
    el.children[1].textContent = title;
    el.children[2].textContent = detail;
    el.onclick = action;
    return el;
  }
  function list(selector, rows, empty) {
    const area = $(selector);
    area.replaceChildren(...rows);
    if (!rows.length) {
      const hint = document.createElement("p");
      hint.textContent = empty;
      area.append(hint);
    }
  }
  function update(p) {
    const { blockers, batches, current } = ctx.inspect(p);
    const active = (p.decisions ?? []).filter((d) => !d.retiredAt);
    const questions = openQuestions(p).sort((a, b) => Number(b.blocking) - Number(a.blocking));
    const latest = p.snapshots?.at(-1);
    $("h1").textContent = p.epic?.intent || "What should this project change?";
    $("[data-intent]").textContent = p.epic?.intent ? "Edit plan" : "Set the intent";
    $("[data-decide]").textContent = p.decisions?.length ? "All decisions" : "Record decision";
    list("[data-questions]", questions.map((q) => {
      const proposed = q.proposal && q.options.find((o) => o.id === q.proposal.optionId);
      const detail = proposed ? `${q.proposal.author} proposed: ${proposed.label}` : q.options.map((o) => o.label).join("  /  ");
      const state = q.blocking ? "Blocking" : "Optional";
      return row(q.title, detail, () => ctx.go("questions", { id: q.id }), `${state} · ${q.author} · ${proposed ? "Review proposal" : "Compare answers"}`);
    }), "No open questions. Ask here or turn a comment into a question on the canvas.");
    list("[data-decisions]", active.reverse().map((d) => row(d.statement, d.reason, () => ctx.decision(d.id), `✓ ${d.author}`)), "Nothing recorded yet. Proposals stay in Questions until someone agrees.");
    const gate = $(".brief-gate");
    gate.classList.toggle("ready", !blockers.length);
    gate.querySelector("h2").textContent = blockers.length
      ? `${blockers.length} ${blockers.length === 1 ? "blocker" : "blockers"} before handover`
      : current ? `Version ${latest.version} is current` : latest ? "Review the changes" : "Ready to crystallise";
    gate.querySelector("p").textContent = blockers[0] || (current
      ? "The frozen brief matches the saved project. No agent has been started."
      : "Check exactly what an agent will receive before freezing a version.");
    $("[data-check]").textContent = blockers.length ? "Check readiness" : current ? "Open handover" : "Review brief";
    const steps = new Map(p.epic?.steps.map((s) => [s.id, s]));
    list("[data-steps]", batches.map((batch, i) => {
      const group = document.createElement("div");
      group.className = "brief-batch";
      const title = document.createElement("small");
      title.textContent = `Batch ${i + 1}` + (batch.length > 1 ? " · In parallel" : "");
      group.append(title);
      for (const id of batch) {
        const button = document.createElement("button");
        button.textContent = steps.get(id).title;
        button.onclick = () => ctx.go("plan", { id });
        group.append(button);
      }
      return group;
    }), "Build the first step and connect the work that depends on it.");
    $(".brief-accept").textContent = p.epic?.acceptance ? `Done when: ${p.epic.acceptance}` : "";
    list("[data-sources]", p.items.filter((i) => ["pane", "doc"].includes(i.kind)).map((item) => {
      const linked = [...steps.values()].some((s) => s.artefactIds.includes(item.id));
      return row(item.name, `${item.kind === "doc" ? "Document" : "Design"} · ${linked ? "Linked in plan" : "Not in handover"}`, () => ctx.focus(item.id));
    }), "Add designs or documents on the canvas.");
  }
  update(ctx.project());
  return { update, destroy: () => root.replaceChildren() };
}
