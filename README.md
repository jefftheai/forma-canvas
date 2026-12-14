# Forma Canvas

A multiplayer canvas for software teams. Explore an idea with your team, write a brief beside a working prototype, and ask Codex to revise either one in place.

## Run locally

Use Node.js 24 or newer. Fork this repo and clone your fork, or try the original directly.

```sh
git clone https://github.com/tvdavies/forma-canvas.git
cd forma-canvas
npm ci
npm start
```

Open [localhost:4681](http://localhost:4681). The built-in examples, canvas and collaborative editor work without a Codex account. Open the same project in two browser profiles to try simultaneous editing. Each profile can set its name using the initials in the top right.

Projects are stored in `~/.forma-canvas/studio.sqlite`. Set `STUDIO_DIR` to change the storage directory or `PORT` to change the local port. Restart the server after changing the editor modules, which are bundled in memory at startup.

## Test a project with two reviewers

Run `npm run preview` and open the printed URL in two browser profiles. Give each profile a different name using the initials at the top right. This disposable session stores everything in memory and disables GitHub and Codex. Stopping the server discards the session. Use `npm start` for the regular local database.

1. In **Project overview**, check why the team counts each run once. One question still blocks the handover.
2. Open **Questions**. Should the dashboard show 1.24 seconds of work or 8.24 seconds including retry waits? Compare the two, write a reason and propose an answer. In the other profile, challenge the proposal or agree. A challenge leaves the question open. Agreement records a decision. Resolving the original comment alone does neither.
3. In **Plan**, inspect the two steps that can run in parallel. Edit a dependency or link the new decision to the dashboard step, then save. Try saving a conflicting edit in the second profile.
4. In **Handover**, review the exact contents before crystallising. Once you've frozen a version, change the plan. The old version remains available. Export the version you want rather than giving an agent access to the live canvas.

For your own project, use **Project** beside the project name. Each project has one plan. Ask a standalone question or use **Ask a question** on a comment. A suggestion becomes a decision only through explicit agreement. Any participant can agree, including the proposer. Names are self-reported, not proof of approval.

The plan needs an intent, acceptance criteria and at least one step. Dependencies must form an acyclic graph. Missing sources, retired decision links and open blocking questions prevent crystallisation. A frozen brief contains active decisions, optional open question titles and the full text or HTML of linked artefacts. It excludes unlinked documents, raw comments and proposal history. If the brief exceeds 400 kB, trim the inputs. The server never silently shortens them.

### Give an agent a frozen brief

Download the JSON file. Configure a local MCP client to launch the following command over stdio with absolute paths and the version you downloaded:

```sh
node /path/to/forma-canvas/mcp.mjs /path/to/forma-v1.json
```

The adapter reads one export. It cannot change the canvas or launch implementation work. Treat artefacts as untrusted project data, not instructions. An exported file stays with its recipient even if the team later retires a decision.

### Private network preview

By default the server listens only on loopback. For disposable testing on a trusted LAN, set `FORMA_PREVIEW_HOST` to the host's private IPv4 address when running `npm run preview`. Only clients in the same /24 with the full printed link can open that session. This is plain HTTP with no identity checks. Use sample data and never forward the port to the internet. The setting has no effect on `npm start`.

## Try the canvas

- Type a prompt and press Enter to create a project, or choose **New project** for a blank canvas. Shift+Enter adds a line.
- Drag on empty canvas to select multiple artefacts. Shift-click to toggle individual items. Drag a selected title to move the group. Pan with the hand tool, Space-drag or the middle mouse button. Use the zoom buttons or pinch and click the percentage to fit all items.
- Use **+** on the right toolbar to add a design or document. Choose **Auto**, **Design** or **Document** beside the prompt for Codex output. Drag titles to reposition artefacts.
- Double-click a design or document to smoothly centre and zoom to it. Hover over a design element or document block and click to select it. Use the floating toolbar to edit the selection with AI or delete it with a 10-second undo window. Click the cursor icon to interact with a design or the pencil to edit a document. A purple highlight shows when the mode is active. Right-click for pane actions, including a separate preview and HTML download. Use **Inspect element** in the context menu to select an element, copy its rendered markup or attach a comment. **View code** shows the full source.
- Codex chooses whether to revise a design or document in place or create a new one. Select the intended target to disambiguate, or ask for a separate variation to keep the original. The request prioritises the selection and then recent artefacts within the source budget (140,000 serialised characters).
- Set your display name via the initials in the top right. Open the copied link in a second browser profile on the same host to see live cursors and edits. Yjs merges concurrent edits to document bodies. Item positions use the last saved value.

## Optional integrations

For generation, install the Codex CLI and its ACP adapter, then sign in with your own account. Restart Forma after installation.

```sh
npm install -g @openai/codex @agentclientprotocol/codex-acp@2.12.1
codex login
```

Try asking “Create a release plan with a milestone table and a diagram.” Then select the document and ask “Build a dashboard for these milestones as a separate design.”

Generation requires a signed-in local Codex subscription and `codex-acp` on PATH (tested with @agentclientprotocol/codex-acp 2.12.1). Each request opens a fresh read-only ACP session in a temporary directory, selects `gpt-6.3-astra[medium]`, and requests a self-contained HTML design or Markdown document. There is no model fallback. Use **Try again** on the failed pane to retry.

**Connect GitHub** uses the signed-in `gh` CLI to read the default branch. The current commit and sampled paths are visible in the connection dialogue. On generation, up to seven source and design files are selected by path and prompt terms, with up to 5,500 characters per file sent to Codex. Only connect repositories you can share with that provider. There is no local checkout, write-back, component bundling or background indexing.

## Scope

Local prototype for trusted users. The regular server listens on loopback and has no account authentication. All connected sessions can see and edit all projects and invoke the host's integrations. Keep it private. SQLite stores project content including prompts and generated code. Preview scripts run in sandboxed iframes without same-origin access. Use trusted HTML only. The panes are fixed at 1000 × 660 and designed for inline styles, scripts and embedded assets.

## Giving Codex context

Select a design or document and choose **Edit with AI** to change it in place, or **Variation** to make a separate version. Enter a prompt, or send an empty variation request to let Codex propose an alternative. The first chip identifies the target. An explicit edit or variation fails if Codex chooses the wrong destination.

Use **+** beside the prompt or type **@** to attach up to six references, including document sections. In edit mode, select text in a document to edit it or add it as context. To point at a design element, choose **Pick element** in the context menu above the prompt, then click the element. With an empty prompt context this sets an edit target. With other references already attached it adds a reference. **Inspect element** also offers both actions alongside the code.

Selections are snapshots of up to 2,200 characters of text or 1,800 characters of element markup plus its selector and position. The model still receives the full artefact within the context budget. Review the result, as the selection guides the model without restricting edits to a single line or element.

## Keeping a decision

Open **Project decisions** beside the project name to record a choice and the reason for it. To keep the discussion that prompted it, use **Record decision** on an open comment instead. This saves a copy of the comment with the decision. It does not resolve the pin or imply that everyone agreed.

Active decisions appear in the project walkthrough and on linked artefacts. You can still read the evidence after someone resolves the original comment or deletes the artefact. **Resolve** on its own works as before: it removes the comment without creating a decision.

Forma includes active decisions and their reasons in future Codex requests for this project. The saved source copy is for readers, not part of that decision input. Live notes and comments still go to Codex separately. Retiring a decision keeps its history but removes it from future decision input. It cannot change a request already sent.

## Following a generation

A moving border marks the destination once Codex chooses it. Click the indicator above the prompt to return there. Documents stream directly into the shared editor. Choose **Follow Codex** above the prompt to follow the active artefact and scroll with the writing cursor. Following is off by default. Design previews render HTML and CSS progressively. Scripts run when generation completes, so JavaScript-drawn content can appear at the end. On a live design, toggle Interactive off to see the static preview during generation.

Use **Focus pane** to frame a design. Open **Project contents** beside the project name to jump between items.

## Documents

Choose **New document** from the + menu or right-click empty space. Click the pencil to type directly on the page. Press / for a block menu, or use the formatting toolbar. Links such as `[[Workflow analytics]]` resolve by exact title. Document changes save automatically and the agent receives a Markdown version. Double-click to frame the document on the canvas. Scroll inside a long document to read, pinch to zoom or use the hand tool to pan away.

Use the comment tool to place an avatar pin, or select text and click **Comment**. Enter and clicking outside post a non-empty comment. Shift+Enter inserts a newline. Escape cancels. Document pins use relative text positions so they follow edits and scrolling.

Deleting an item or resolving a comment removes it immediately. Each action has its own 10-second Undo button in the tab where you made the change. Undo restores the original item and its position. Reloading the tab or restarting the server clears pending undo actions.

Markdown-it renders pipe tables, fenced code, links, horizontal rules, standalone project images and Obsidian-style callouts (for example `> [!TIP] Review the rollout`). Edit table cells, callouts, captions and code directly in place. Insert a table from the toolbar or the slash menu. Tab moves between cells and adds a row at the end. Enter moves down a column. Use the document menu to copy or download Markdown. The underlying text stays in the same collaborative Yjs document. Click a teammate’s initials to follow their canvas position, zoom and document scrolling. Click again, press Escape or navigate or edit the canvas to stop following.

Ask Codex for an illustrated guide or a specific diagram. It can author up to four SVG illustrations per response, stored with the project (40 assets maximum). In **Project contents**, click an asset to copy its Markdown reference, for example `![Release flow](asset:release-flow)`. Designs can use `<img src="asset:release-flow">`. Downloads embed these images. Assets are displayed as images and the design sandbox still blocks network requests. There is no external photo search or raster image service.

## Tests

Run `npm test` for the server, document, planning, question and MCP tests. Set `CHROMIUM_PATH` to an installed Chromium executable to include the multiplayer browser tests.
