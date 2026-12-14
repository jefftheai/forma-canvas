const icon = (name) =>
  `<svg aria-hidden="true"><use href="./icons.svg#${name}"/></svg>`;
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });
const retired = (decision) => decision.retiredAt != null;

export function mountDecisionStory(
  root,
  { project, initialId, onAdd, onFocus, onRetire, onClose, onQuestion },
) {
  root.innerHTML = `
    <div class="decision-story">
      <header>
        <strong>Decisions</strong><span class="project-name"></span>
        <button type="button" class="record primary">${icon("plus")}Record decision</button>
        <button type="button" class="close" aria-label="Close" title="Close" autofocus>${icon("x")}</button>
      </header>
      <div class="choices">
        <button type="button" class="current">Active <span></span></button>
        <button type="button" class="history">History <span></span></button>
        <label class="jump">
          ${icon("list")}<span></span>${icon("chevron-down")}
          <select aria-label="Jump to decision"></select>
        </label>
      </div>
      <div class="empty">
        ${icon("workflow")}
        <h2></h2>
        <p>Record what you chose and why, or start from a comment on the canvas.</p>
      </div>
      <div class="step" tabindex="0" role="region" aria-label="Decision details">
        <div class="choice">
          ${icon("check")}
          <h2 aria-live="polite" aria-atomic="true"></h2>
          <div class="byline"></div>
          <div class="retirement"></div>
          <button type="button" class="discussion"></button>
          <h3>Why</h3>
          <p></p>
        </div>
        <div class="origin">
          ${icon("message-square")}
          <strong></strong>
          <blockquote></blockquote>
          <div class="location">
            <span></span>
            <button type="button">Show on canvas${icon("arrow-up-right")}</button>
          </div>
        </div>
      </div>
      <footer>
        <button type="button" class="retire">Retire decision</button>
        <button type="button" class="back">${icon("chevron-down")}Back</button>
        <button type="button" class="next">Next${icon("chevron-down")}</button>
      </footer>
    </div>`;
  const story = root.firstElementChild;
  const $ = (selector) => story.querySelector(selector);
  const select = $("select");
  let decisions, steps, selected = initialId;
  let history = false;

  function show(index) {
    const decision = steps[index];
    if (decision?.id !== selected) $(".step").scrollTop = 0;
    selected = decision?.id;
    $(".empty").hidden = !!decision;
    $(".jump").hidden = $(".step").hidden = $("footer").hidden = !decision;
    if (!decision) {
      $(".empty").append($(".record"));
      $(".empty h2").textContent = decisions.length
        ? "No active decisions"
        : "No decisions yet";
      return;
    }
    if ($(".empty .record")) $(".close").before($(".record"));

    select.selectedIndex = index;
    $(".jump span").textContent = `${index + 1} of ${steps.length}`;
    const focused = $("footer button:focus");
    $(".back").disabled = index === 0;
    $(".next").disabled = index === steps.length - 1;
    $(".retire").hidden = history;
    if (focused?.matches(":disabled, [hidden]")) $(".step").focus();
    $(".choice h2").textContent = decision.statement;
    const credit = decision.proposedBy
      ? `Proposed by ${decision.proposedBy} · Agreed by ${decision.author}`
      : `Recorded by ${decision.author}`;
    $(".byline").textContent = `${credit} · ${date.format(decision.createdAt)}`;
    const discussion = $(".discussion");
    discussion.hidden = !decision.questionId;
    discussion.textContent = decision.questionTitle || "";
    discussion.onclick = () => onQuestion(decision.questionId);
    $(".retirement").hidden = !history;
    if (history) {
      const who = decision.retiredBy ? ` by ${decision.retiredBy}` : "";
      $(".retirement").textContent = `Retired${who} · ${date.format(decision.retiredAt)} · Excluded from future requests`;
    }
    $(".choice p").textContent = decision.reason;
    const { source } = decision;
    $(".origin").hidden = !source;
    if (source) {
      $(".origin strong").textContent = source.author
        ? `Comment from ${source.author}`
        : "Original comment";
      $("blockquote").textContent = source.text;
      showLocation(source);
    }
  }

  function showLocation(source) {
    const comment = project.items.some((item) => item.id === source.id);
    const artefact = project.items.some((item) => item.id === source.artefactId);
    $(".location span").textContent = [
      source.artefactName,
      !comment && "Comment removed",
      source.artefactId && !artefact && "Artefact removed",
    ]
      .filter(Boolean)
      .join(" · ");
    $(".location button").hidden = !comment && !artefact;
  }

  function chooseHistory(value, id) {
    history = value;
    const active = decisions.filter((d) => !retired(d));
    const past = decisions.filter(retired);
    $(".choices").hidden = !decisions.length;
    $(".current").setAttribute("aria-pressed", !history);
    $(".current span").textContent = active.length;
    $(".history").setAttribute("aria-pressed", history);
    $(".history span").textContent = past.length;
    $(".history").disabled = !past.length;
    steps = history ? past : active;
    select.replaceChildren(
      ...steps.map((d, i) => new Option(`${i + 1}. ${d.statement}`, d.id)),
    );
    show(Math.max(0, steps.findIndex((d) => d.id === id)));
  }

  $(".close").onclick = () => onClose();
  $(".record").onclick = () => onAdd();
  $(".location button").onclick = () => onFocus(steps[select.selectedIndex]);
  $(".retire").onclick = () => onRetire(steps[select.selectedIndex]);
  $(".current").onclick = () => {
    if (history) chooseHistory(false);
  };
  $(".history").onclick = () => {
    if (!history) chooseHistory(true);
  };
  $(".back").onclick = () => show(select.selectedIndex - 1);
  $(".next").onclick = () => show(select.selectedIndex + 1);
  select.onchange = () => show(select.selectedIndex);

  let previous;
  function update(next) {
    project = next;
    $(".project-name").textContent = project.name;
    decisions = project.decisions || [];
    const current = decisions.find((d) => d.id === selected);
    const snapshot = JSON.stringify(decisions);
    if (snapshot === previous) {
      if (current?.source) showLocation(current.source);
      return;
    }
    previous = snapshot;
    chooseHistory(
      current ? retired(current) : history && decisions.some(retired),
      selected,
    );
  }
  update(project);
  return { update, destroy: () => story.remove() };
}
