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

## Try the canvas

- Type a prompt and press Enter to create a project, or choose **New project** for a blank canvas. Shift+Enter adds a line.
- Drag empty space to pan. Space-drag pans over a pane. Use the zoom buttons or pinch and click the percentage to fit all items.
- Use **+** on the right toolbar to add a design or document. Choose **Auto**, **Design** or **Document** beside the prompt for Codex output. Drag items to reposition them.
- Double-click a design or document to smoothly centre and zoom to it. Toggle **Interactive** to use a design on the canvas. Right-click for pane actions, including a separate preview and HTML download. Use **Inspect element** above it to select an element, copy its rendered markup or attach a comment. **View code** shows the full source.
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

Local prototype for trusted users. The server listens on loopback and has no account authentication. All connected sessions can see and edit all projects and invoke the host's integrations. Keep it private. SQLite stores project content including prompts and generated code. Preview scripts run in sandboxed iframes without same-origin access. Use trusted HTML only. The panes are fixed at 1000 × 660 and designed for inline styles, scripts and embedded assets.

## Following a generation

A moving border marks the destination once Codex chooses it. Click the indicator above the prompt to return there. Documents stream directly into the shared editor. Use **Ask Codex** in focused document mode. Design previews render HTML and CSS progressively. Scripts run when generation completes, so JavaScript-drawn content can appear at the end. On a live design, toggle Interactive off to see the static preview during generation.

Use **Focus pane** to frame a design. Open **Project contents** beside the project name to jump between items.

## Documents

Choose **New document** from the + menu or right-click empty space. Type directly on the page. Press / for a block menu, or use the formatting toolbar. Links such as `[[Workflow analytics]]` resolve by exact title. Document changes save automatically and the agent receives a Markdown version. **Focus document** opens a larger view of the same editor. Escape or **Back to canvas** restores your previous view.

Use the comment tool to place an avatar pin, or select text and click **Comment**. Enter and clicking outside post a non-empty comment. Shift+Enter inserts a newline. Escape cancels. Document pins use relative text positions so they follow edits and scrolling.

Deleting an item or resolving a comment removes it immediately. Each action has its own 10-second Undo button in the tab where you made the change. Undo restores the original item and its position. Reloading the tab or restarting the server clears pending undo actions.

Markdown-it renders pipe tables, fenced code, links, horizontal rules, standalone project images and Obsidian-style callouts (for example `> [!TIP] Review the rollout`). Edit table cells, callouts, captions and code directly in place. Insert a table from the toolbar or the slash menu. Tab moves between cells and adds a row at the end. Enter moves down a column. Use the document menu to copy or download Markdown. The underlying text stays in the same collaborative Yjs document. Codex follows the insertion point while writing. Wheel or click in the document to stop following.

Ask Codex for an illustrated guide or a specific diagram. It can author up to four SVG illustrations per response, stored with the project (40 assets maximum). In **Project contents**, click an asset to copy its Markdown reference, for example `![Release flow](asset:release-flow)`. Designs can use `<img src="asset:release-flow">`. Downloads embed these images. Assets are displayed as images and the design sandbox still blocks network requests. There is no external photo search or raster image service.

## Tests

Run `npm test` for the server and document tests. Run `CHROMIUM_PATH=/usr/bin/chromium npm test` to include the concurrent table editing test. Set the path to your installed Chromium executable.
