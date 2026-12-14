const empty = { revision: 0, intent: "", acceptance: "", steps: [] };
const title = (step) => step.title.trim() || "Untitled step";
const svg = "http://www.w3.org/2000/svg";

function groups(steps) {
  const done = new Set();
  const batches = [];
  while (done.size < steps.length) {
    const next = steps.filter(
      (s) => !done.has(s.id) && s.dependsOn.every((id) => done.has(id)),
    );
    if (!next.length) break;
    batches.push(next);
    for (const step of next) done.add(step.id);
  }
  return batches;
}

function sources(project) {
  return {
    artefactIds: (project.items ?? [])
      .filter((i) => i.kind === "doc" || i.kind === "pane")
      .map((i) => [i.id, i.name || "Untitled " + i.kind]),
    decisionIds: (project.decisions ?? [])
      .filter((d) => d.retiredAt == null)
      .map((d) => [d.id, d.statement]),
  };
}

export function mountPlan(root, ctx) {
  root.innerHTML = `
    <div class="fp">
      <div class="fp-bar">
        <strong>Project plan</strong>
        <span class="fp-status" role="status"></span>
        <button type="button" class="fp-reset quiet">Discard changes</button>
        <button type="button" class="fp-save primary">Save plan</button>
      </div>
      <div class="fp-alert" role="alert" hidden></div>
      <div class="fp-goals">
        <label>Goal
          <textarea maxlength="800" placeholder="What should change, and for whom?"></textarea>
        </label>
        <label>Acceptance criteria
          <textarea maxlength="1600" placeholder="How will we know it works?"></textarea>
        </label>
      </div>
      <div class="fp-hints">
        <span></span>
        <button type="button" class="quiet">View questions</button>
      </div>
      <div class="fp-bar">
        <strong>Steps</strong>
        <span class="fp-count"></span>
        <button type="button" class="fp-add quiet">+ Add step</button>
      </div>
      <div class="fp-layout">
        <div>
          <div class="fp-map" tabindex="0" role="region" aria-label="Step dependencies">
            <div class="fp-board">
              <svg aria-hidden="true"></svg>
            </div>
          </div>
          <div class="fp-caption"></div>
        </div>
        <div class="fp-editor">
          <div class="fp-bar">
            <strong class="fp-number"></strong>
            <button type="button" class="fp-earlier quiet">Earlier</button>
            <button type="button" class="fp-later quiet">Later</button>
            <button type="button" class="fp-delete">Delete</button>
          </div>
          <label>Step title
            <input type="text" maxlength="140" placeholder="Name this step" required>
          </label>
          <label>Details
            <textarea maxlength="1000" placeholder="What needs doing?"></textarea>
          </label>
          <details open><summary></summary><div></div></details>
          <details><summary></summary><div></div></details>
          <details><summary></summary><div></div></details>
        </div>
      </div>
    </div>`;
  const panel = root.firstElementChild;
  const $ = (selector) => panel.querySelector(selector);
  const [goal, acceptance, detail] = panel.querySelectorAll("textarea");
  const name = $(".fp-editor input");
  const board = $(".fp-board");
  const links = $(".fp-board svg");
  const nodes = new Map();
  let project = ctx.project();
  let refs = sources(project);
  let draft, selected, saved, error = "";
  let saving = false;
  let destroyed = false;

  const latest = () => project.epic ?? empty;
  const dirty = () => saving || saved !== JSON.stringify(draft);
  const conflict = () => latest().revision !== draft.revision;
  const current = () => draft.steps.find((s) => s.id === selected);

  function status() {
    const changed = dirty();
    const untitled = draft.steps.findIndex((s) => !s.title.trim());
    const broken = draft.steps.findIndex((s) =>
      Object.keys(refs).some((key) =>
        s[key].some((id) => !refs[key].some(([ref]) => ref === id)),
      ),
    );
    let warning = error;
    if (!saving && conflict()) {
      warning = "A newer plan was saved. Your draft is still here. Copy any edits you want to keep, then discard your draft to load the latest plan.";
    } else if (broken !== -1) {
      warning = "Step " + (broken + 1) + " has an unavailable link. Untick it before saving.";
    } else if (untitled !== -1) {
      warning = "Give step " + (untitled + 1) + " a title before saving.";
    }
    $(".fp-alert").hidden = !warning;
    $(".fp-alert").textContent = warning;
    $(".fp-status").textContent = saving ? "Saving..." : changed
      ? "Unsaved draft" : draft.revision ? "Saved · Revision " + draft.revision : "New draft";
    $(".fp-reset").hidden = !changed;
    $(".fp-save").disabled = saving || !changed || conflict() || broken !== -1 || untitled !== -1;
    $(".fp-add").disabled = saving || draft.steps.length >= 24;

    const missing = [];
    if (!draft.intent.trim()) missing.push("a goal");
    if (!draft.acceptance.trim()) missing.push("acceptance criteria");
    if (!draft.steps.length) missing.push("at least one step");
    const count = (project.questions ?? []).filter((q) =>
      q.blocking && !refs.decisionIds.some(([id]) => id === q.decisionId),
    ).length;
    const hint = $(".fp-hints");
    hint.hidden = !missing.length && !count;
    hint.querySelector("button").hidden = !count;
    hint.querySelector("span").textContent = [
      missing.length ? "For handover, add " + missing.join(", ") + "." : "",
      count ? count + " blocking " + (count === 1 ? "question remains." : "questions remain.") : "",
      "You can still save a draft.",
    ].filter(Boolean).join(" ");
  }

  function changed() {
    error = "";
    status();
  }

  function draw() {
    links.replaceChildren();
    const paths = [];
    for (const step of draft.steps) {
      const to = nodes.get(step.id);
      for (const id of step.dependsOn) {
        const from = nodes.get(id);
        const x = from.offsetLeft + from.offsetWidth;
        const y = from.offsetTop + from.offsetHeight / 2;
        const end = to.offsetLeft;
        const bottom = to.offsetTop + to.offsetHeight / 2;
        const mid = (x + end) / 2;
        // Longer edges pass above the intervening columns, never through a node.
        const route = end - x > from.offsetWidth
          ? `H ${x + 18} V 10 H ${end - 18} V ${bottom}`
          : `C ${mid} ${y}, ${mid} ${bottom}, ${end - 7} ${bottom}`;
        const path = document.createElementNS(svg, "path");
        path.setAttribute("d",
          `M ${x} ${y} ${route} H ${end - 3} m -5 -4 l 5 4 -5 4`,
        );
        if (selected === id || selected === step.id) {
          path.classList.add("fp-edge");
          paths.push(path);
        } else links.append(path);
      }
    }
    links.append(...paths);
  }

  function graph() {
    const batches = groups(draft.steps);
    nodes.clear();
    board.replaceChildren(links);
    $(".fp-count").textContent = draft.steps.length + " / 24";
    $(".fp-caption").textContent = batches.length
      ? "Arrows show what each step needs. Steps in the same column can run in parallel. Earlier and Later change list order, not dependencies."
      : "Add a step to start mapping the work.";
    $(".fp-layout").classList.toggle("fp-empty", !batches.length);
    $(".fp-map").hidden = !batches.length;
    for (const [i, batch] of batches.entries()) {
      const column = document.createElement("div");
      column.className = "fp-column";
      const heading = document.createElement("span");
      heading.textContent = "Batch " + (i + 1);
      column.append(heading);
      for (const step of batch) {
        const node = document.createElement("button");
        node.type = "button";
        node.className = "fp-node";
        node.innerHTML = "<span></span><strong></strong>";
        node.firstChild.textContent = "Step " + (draft.steps.indexOf(step) + 1);
        node.lastChild.textContent = node.title = title(step);
        node.onclick = () => {
          select(step.id);
          if (panel.clientWidth <= 800) name.focus();
        };
        nodes.set(step.id, node);
        column.append(node);
      }
      board.append(column);
    }
  }

  function options() {
    const step = current();
    if (!step) return;
    const blocked = new Set([selected]);
    // A downstream step cannot be a prerequisite.
    for (const batch of groups(draft.steps)) {
      for (const s of batch) {
        if (s.dependsOn.some((id) => blocked.has(id))) blocked.add(s.id);
      }
    }
    const choices = {
      dependsOn: draft.steps.flatMap((s, i) =>
        s === step ? [] : [[s.id, (i + 1) + ". " + title(s)]]),
      ...refs,
    };
    const headings = ["Depends on", "Artefacts", "Decisions"];
    const blanks = ["Add another step to link it.", "No documents or panes yet.", "No active decisions yet."];
    const sections = panel.querySelectorAll("details");
    for (const [i, key] of Object.keys(choices).entries()) {
      const section = sections[i];
      const list = section.lastElementChild;
      list.replaceChildren();
      const summary = () => {
        section.firstElementChild.textContent = headings[i] + " · " + step[key].length;
      };
      summary();
      const items = new Map(choices[key]);
      for (const id of step[key]) {
        if (!items.has(id)) items.set(id, null);
      }
      if (!items.size) list.textContent = blanks[i];
      for (const [id, label] of items) {
        const row = document.createElement("label");
        const box = document.createElement("input");
        const cycle = key === "dependsOn" && blocked.has(id);
        box.type = "checkbox";
        box.checked = step[key].includes(id);
        box.disabled = cycle;
        box.onchange = () => {
          if (box.checked) step[key].push(id);
          else step[key] = step[key].filter((ref) => ref !== id);
          if (!label) {
            row.remove();
            if (!list.childElementCount) list.textContent = blanks[i];
          }
          if (key === "dependsOn") {
            graph();
            highlight();
            revealNode();
          }
          summary();
          changed();
        };
        if (!label) {
          row.className = "fp-missing";
          section.open = true;
        }
        row.append(box, (label || "Unavailable: " + id) + (cycle ? " (would create a cycle)" : ""));
        list.append(row);
      }
    }
  }

  function highlight() {
    for (const [id, node] of nodes) {
      node.setAttribute("aria-pressed", String(id === selected));
    }
    draw();
  }

  function revealNode() {
    const node = nodes.get(selected);
    const map = $(".fp-map");
    const left = node.offsetLeft;
    const top = node.offsetTop;
    if (left < map.scrollLeft || left + node.offsetWidth > map.scrollLeft + map.clientWidth) {
      map.scrollLeft = left - (map.clientWidth - node.offsetWidth) / 2;
    }
    if (top < map.scrollTop || top + node.offsetHeight > map.scrollTop + map.clientHeight) {
      map.scrollTop = top - (map.clientHeight - node.offsetHeight) / 2;
    }
  }

  function select(id, reveal = false) {
    selected = id;
    const step = current();
    $(".fp-editor").hidden = !step;
    if (!step) return;
    const index = draft.steps.indexOf(step);
    $(".fp-earlier").disabled = index === 0;
    $(".fp-later").disabled = index === draft.steps.length - 1;
    $(".fp-number").textContent = "Step " + (index + 1);
    name.value = step.title;
    detail.value = step.detail;
    options();
    highlight();
    if (reveal) {
      revealNode();
      name.focus();
    }
  }

  function add() {
    if (saving || draft.steps.length >= 24) {
      ctx.notice(saving ? "Wait for the save to finish." : "A plan can have up to 24 steps.");
      return;
    }
    const id = crypto.randomUUID();
    draft.steps.push({ id, title: "", detail: "", dependsOn: [], artefactIds: [], decisionIds: [] });
    graph();
    select(id, true);
    changed();
  }

  function move(delta) {
    const index = draft.steps.indexOf(current());
    const [step] = draft.steps.splice(index, 1);
    draft.steps.splice(index + delta, 0, step);
    graph();
    select(selected, true);
    changed();
  }

  function remove() {
    const index = draft.steps.indexOf(current());
    const count = draft.steps.filter((s) => s.dependsOn.includes(selected)).length;
    const note = count ? " This also removes it as a prerequisite from " +
      count + (count === 1 ? " other step." : " other steps.") : "";
    if (!confirm("Delete step " + (index + 1) + " from the draft?" + note)) return;
    draft.steps.splice(index, 1);
    for (const step of draft.steps) {
      step.dependsOn = step.dependsOn.filter((id) => id !== selected);
    }
    graph();
    select((draft.steps[index] ?? draft.steps.at(-1))?.id, true);
    if (!draft.steps.length) $(".fp-add").focus();
    changed();
  }

  function load() {
    draft = structuredClone(latest());
    saved = JSON.stringify(draft);
    goal.value = draft.intent;
    acceptance.value = draft.acceptance;
    graph();
    select(current()?.id ?? draft.steps[0]?.id);
    changed();
  }

  async function save() {
    if ($(".fp-save").disabled) return;
    saving = panel.inert = true;
    status();
    try {
      const result = await ctx.act("savePlan", structuredClone(draft));
      if (destroyed) return;
      if (result.epic.revision > latest().revision) project = result;
      refs = sources(project);
      load();
    } catch (e) {
      error = e.message || "Could not save your plan. Your edits are still here.";
    } finally {
      saving = panel.inert = false;
      if (!destroyed) status();
    }
  }

  goal.oninput = () => { draft.intent = goal.value; changed(); };
  acceptance.oninput = () => { draft.acceptance = acceptance.value; changed(); };
  detail.oninput = () => { current().detail = detail.value; changed(); };
  name.oninput = () => {
    const step = current();
    step.title = name.value;
    const node = nodes.get(selected);
    node.lastChild.textContent = node.title = title(step);
    changed();
  };
  $(".fp-save").onclick = save;
  $(".fp-reset").onclick = () => {
    if (confirm("Discard your unsaved edits and load the latest plan?")) load();
  };
  $(".fp-add").onclick = add;
  $(".fp-delete").onclick = remove;
  $(".fp-earlier").onclick = () => move(-1);
  $(".fp-later").onclick = () => move(1);
  $(".fp-hints button").onclick = () => ctx.go("questions");

  function update(next, target) {
    const previous = refs;
    if ((next.epic?.revision ?? 0) >= latest().revision) {
      project = next;
      refs = sources(project);
    }
    if (!draft || (!dirty() && conflict())) load();
    else {
      if (JSON.stringify(previous) !== JSON.stringify(refs)) options();
      status();
    }
    if (target?.create) add();
    else if (target?.id) {
      if (nodes.has(target.id)) select(target.id, true);
      else ctx.notice("This step is not in the current draft.");
    }
  }

  const observer = new ResizeObserver(draw);
  observer.observe(board);
  update(project, ctx.initial);
  return {
    update,
    dirty,
    destroy() {
      destroyed = true;
      observer.disconnect();
      panel.remove();
    },
  };
}
