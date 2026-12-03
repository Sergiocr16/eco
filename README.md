# Eco

Local-first desktop app for orchestrating parallel coding agents — **Claude Code** and **OpenAI Codex** — on **macOS Apple Silicon**, **Windows x64**, and **Linux** (experimental). Each agent is an isolated "bubble" with its own git worktree, real terminal, file editor, dev server, and embedded browser. Your code and compute stay on your machine; identity and agent state sync through Firebase. Distributed as a native `.dmg` (about 112 MB) on macOS and an NSIS `.exe` (about 96 MB) on Windows, built with Electron 44; the Windows build auto-updates via `electron-updater`.

```
        ┌───────────────────────────────────────┐
        │                                       │
        │   Each agent is a "bubble":           │
        │                                       │
        │     · isolated git worktree           │
        │     · terminals: Claude + Codex CLIs  │
        │     · file editor + dev server        │
        │     · embedded browser                │
        │                                       │
        │   Heavy work runs locally — your      │
        │   files never leave the machine.      │
        │   Identity + agent state sync via     │
        │   Firebase (Auth + Firestore).        │
        │                                       │
        └───────────────────────────────────────┘
```

> **For agents working in this repo, the operational truth lives in [CLAUDE.md](./CLAUDE.md)** — rules, file maps, gotchas, endpoints, env vars, debug recipes. This README is the human-facing intro.

## Screenshots

**Dashboard — graph view.** Eco → projects → groups → agents, with each agent's state and live activity.

![Dashboard, graph view](docs/screenshots/desktop-graph.png)

**Dashboard — grid view.** The same agents as cards, grouped by project and by group.

![Dashboard, grid view](docs/screenshots/desktop-grid.png)

**A bubble.** Its own worktree and branch, the Claude and Codex terminals, and the Browser, Files, Notes, Server and Git panels. The ear next to the state reads the agent's last reply aloud.

![A bubble with the Claude terminal open](docs/screenshots/desktop-bubble.png)

**Apple Watch.** Browse projects and agents with the Digital Crown, read the last message, dictate a reply, and listen to it read aloud.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/watch-levels.png" width="170" alt="Projects on the watch"><br><sub>Projects</sub></td>
    <td align="center"><img src="docs/screenshots/watch-project.png" width="170" alt="Agents of a project"><br><sub>Agents of a project</sub></td>
    <td align="center"><img src="docs/screenshots/watch-agent.png" width="170" alt="An agent"><br><sub>An agent</sub></td>
    <td align="center"><img src="docs/screenshots/watch-confirm.png" width="170" alt="Confirming a dictation"><br><sub>Confirm a dictation</sub></td>
    <td align="center"><img src="docs/screenshots/watch-reading.png" width="170" alt="Reading a reply aloud"><br><sub>Reading aloud</sub></td>
  </tr>
</table>

## Table of contents

0. [Screenshots](#screenshots)
1. [What is Eco](#what-is-eco)
2. [Architecture at a glance](#architecture)
3. [Highlights](#highlights)
4. [Requirements](#requirements)
5. [Configuration](#configuration)
6. [Install + first run](#install)
7. [Build the installer](#build)
8. [Project structure](#structure)
9. [Feature tour](#tour)
10. [Voice — removed](#voice)
11. [Skills](#skills)
12. [Privacy & security](#privacy)
13. [Tech stack](#stack)
14. [Roadmap](#roadmap)
15. [License & credits](#license)

---

<a id="what-is-eco"></a>
## 1. What is Eco

Eco is a **terminal-first** orchestrator for coding-agent CLIs. Each agent is a self-contained **"bubble"** with an isolated git **worktree**, real terminals where you run **Claude Code** and **OpenAI Codex** side by side (each in its own fixed tab, plus any number of plain shells), a file editor, a dev server with auto-port, an embedded Chromium browser with its own partition, and Claude-summarized notes. There is no in-app chat panel — you drive the agents in their real terminals, exactly as you would from your own shell, with the panels (files, git, browser, dev server) wrapped around them.

When you work on a git repo, each bubble auto-creates a worktree at `~/.eco/worktrees/<bubbleId>` on its own `eco/<short>` branch (base branch chosen at creation, with per-workspace favourites). Two bubbles on the same repo never collide — separate dev server ports (race-free auto-assignment), isolated browser session, separate terminals. Closing the bubble wipes the worktree; the branch survives in the parent repo for review or merge.

Switching between bubbles A → B → A reloads nothing — each open bubble keeps its panel tree alive (webview, PTYs, files, notes, server). Cleanup only fires on explicit close.

Eco is **multi-user**: one machine runs the local backend, and team members sign in with their own Firebase account. Each user's agents and preferences sync across their devices and are isolated from everyone else's by Firestore Security Rules.

---

<a id="architecture"></a>
## 2. Architecture at a glance

Eco runs on two planes. The **local plane** does all the heavy lifting and never sends your code anywhere; the **cloud plane** holds only identity and agent metadata so the experience is multi-user and cross-device.

```
   ┌──────────────────────── CLOUD (Firebase) ────────────────────────┐
   │  Firebase Auth (email + password) ── issues ID token (JWT)        │
   │  Firestore  ── source of truth for multi-tenant app state:        │
   │     users/role · bubbles · categories · notes ·                   │
   │     review · prefs · auditLog   ── gated by firestore.rules       │
   └───────────────────────────────┬──────────────────────────────────┘
                  ID token (Bearer) │  client SDK (rules-gated)
                                    │
   ┌──────────────────────── LOCAL (127.0.0.1) ───────────────────────┐
   │  Frontend (Electron / browser, React + Vite)                      │
   │  Backend (Node + Express + ws)                                    │
   │   · verifies the Firebase ID token statelessly (JWKS, no authz)   │
   │   · git worktrees · PTYs · dev servers · file ops · git ops       │
   │   · voice transcription · notes summarizer · backup               │
   │  Disk: ~/.eco (worktrees, dev sessions, GitHub PAT, API key)      │
   └───────────────────────────────────────────────────────────────────┘
```

- **Identity is cloud.** You log in with Firebase Auth. The frontend attaches the resulting ID token to every request to the local backend (`Authorization: Bearer <jwt>`) and to WebSocket connections (subprotocol `eco.idtoken.<jwt>`).
- **Authorization is Firestore.** The local backend verifies the ID token against Google's public keys (stateless, no service account) but does **not** make authorization decisions — it serves a single machine. Who can read or write which document is enforced entirely by `firestore.rules`.
- **State is cloud, compute is local.** Your bubbles, categories, notes, review state and preferences live in Firestore and sync live across your devices. Your **code, files, terminals, dev servers and git operations are local** — they run in the backend on `127.0.0.1` and never leave the host.
- **The only external calls** are Firebase (Auth + Firestore), plus whatever the agent CLIs talk to (Anthropic for `claude`, OpenAI for `codex`) — those run in the terminals as their own processes.

---

<a id="highlights"></a>
## 3. Highlights

- **Claude + Codex side by side** — every bubble has two fixed terminal tabs, one running the **Claude Code** CLI and one running **OpenAI Codex**, plus any number of plain shells. Each is a real PTY inside the worktree. Codex is optional: if the CLI isn't installed the tab shows the install command instead of a crash, and each provider has its own auth in Settings → **Agents & API** (CLI session or API key).
- **Bubbles + worktrees** — every agent gets an isolated git worktree, PTY, and dev server. Branch lives in the parent repo after close.
- **Multi-user via Firebase** — sign in with email + password. The admin creates teammates in-app; Firestore Security Rules isolate each user's data. Roles (admin/member) live in Firestore, not in the client.
- **Cross-device state** — bubbles, categories, notes, review state and theme live in Firestore and sync live across your devices. Log in from any machine and find your work, with offline persistence for the first paint.
- **Local PIN lock** — an optional quick-unlock PIN that locks/unlocks an existing Firebase session on the device (it is a convenience lock, not account auth).
- **Cursor-style review** — agent edits freely; you review diffs after with amber/green dots, accept/revert by hunk or by file. Opt-in toggle.
- **Diff viewer with merge view** — full file shown side-by-side with diffs highlighted (`@codemirror/merge`), sync scroll, collapse unchanged regions on/off, per-chunk navigation + Accept/Reject in review mode.
- **FilesPanel** — mini-VS-Code per bubble: lazy gitignore-aware tree (**virtualized** for large repos), CodeMirror 6 editor with a **fixed multi-color IDE syntax palette**, indent guides, rainbow bracket pairs, a clickable path breadcrumb, and file-type icons. `Cmd+P` Quick Open (fuzzy, match-highlighted), `Cmd+Shift+F` global search (ripgrep, match-highlighted), **find usages** (Cmd/Ctrl+click or Shift+F12 — textual whole-word search of the symbol), save with conflict detection, image preview, and an **"↗ IDE" button** to open the current file at the exact line in VSCode / IntelliJ / WebStorm / Cursor. Eco has no built-in debugger or LSP — set breakpoints in the external IDE; find-usages is textual, not semantic.
- **NotesPanel + summarizer** — markdown notes per bubble. One click runs Claude (`claude -p`) on the last 60 KB of the PTY buffer and produces a 3-section summary (what we were doing / where we left off / next steps).
- **Dual dev server** — frontend + backend in parallel with auto-port. Eco assigns ports via `PORT` / `SERVER_PORT` / `JAVA_TOOL_OPTIONS=-Dserver.port=…` / `API_PORT` / `BACKEND_URL` env vars covering most frameworks. Backend boots first, frontend follows.
- **Browser per agent** — real Chromium `<webview>` with persisted cookies (per-bubble partition), DevTools, persisted zoom and URL.
- **Git tab** — GitHub Desktop-style layout: branch dropdown + sync, sub-tabs Changes / History / PRs. Cherry-pick, revert, hard-reset with safety prompt, op-in-progress banner with Continue/Abort.
- **Solo-bubble window** — pop a single bubble into its own window (handy on a second monitor) while the rest of the app stays put.
- **Archiving** — kill the running processes, keep the worktree and branch. Restore or permanently delete from the Archived screen.
- **GitHub PAT** — store a Personal Access Token once, validated against GitHub; auto-injected as `GH_TOKEN` + git author env into every spawned process.
- **Mobile + tablet** — the whole UI adapts to a phone: bottom navigation, single-pane splits, 44pt touch targets, and a terminal with its own touch scrolling plus a key row for `Esc` / `Tab` / `Ctrl+C` / arrows that the iOS keyboard lacks. Tablets keep the desktop layout (side rail, dock, node graph) with mobile-sized controls.
- **Installable as an app (PWA)** — from the phone browser, *Share → Add to Home Screen*. Eco gets its own icon and opens full-screen with no browser chrome.
- **Remote access from the desktop app** — a toggle in Settings → Integrations publishes Eco on your tailnet at `https://<machine>.ts.net`. Off by default; once enabled it republishes itself every time you open Eco. Only your tailnet can reach it — it is never exposed to the internet. (`npm run serve:web` still exists as the development path: a standalone backend serving `frontend/dist`.) Dev-server previews are exposed per-port over the tailnet too.
- **Apple Watch (macOS only)** — a native watchOS app to follow your agents from the wrist: browse projects → groups → agents with the Digital Crown, see each agent's state and last message, dictate a prompt to an agent that is waiting for you, and optionally hear replies read aloud. It talks to Eco through Firestore, so it works anywhere with no tailnet.
- **Admin console** — manage users (create / role / enable-disable / password reset) and watch who is working on which bubble, plus an append-only audit log. Server commands + favorite base branches are defined **by the admin per workspace**; members only start/stop.
- **Obsidian integration** — save the current bubble as a `.md` note in your vault.
- **Onboarding wizard** — multi-step setup on first run (language, theme, Claude auth, GitHub, workspace, Obsidian).
- **Bilingual** — Spanish ⇄ English UI. Detects system language; switch from Settings. Backend errors come with stable codes; the frontend translates.
- **Themes** — light and dark, plus "follow system". Flat surfaces, no glass or blur; the design standard lives in `DESIGN.md`.

---

<a id="requirements"></a>
## 4. Requirements

- **macOS Apple Silicon** (arm64), **Windows x64**, or **Linux x64** (AppImage target is experimental/untested). macOS Intel is not packaged.
- **Node 20.19+** (`nvm use 20.20.2` works). Vite 8 requires `^20.19 || >=22.12`.
- **`claude` CLI** from `@anthropic-ai/claude-code`, authenticated (`claude login` or an API key saved from Settings → Agents & API). This is the default agent. On Windows the native installer's `claude.exe` is auto-resolved; otherwise set `CLAUDE_CLI_PATH` to a real `.exe`.
- **`codex` CLI** from `@openai/codex` (optional) — `npm i -g @openai/codex` (Node 22+) or `brew install codex`, authenticated with `codex login` or an OpenAI API key saved from Settings → Agents & API. Eco resolves the binary from the usual bin dirs including nvm's, so a `which codex` miss (nvm PATH) is fine; override with `CODEX_CLI_PATH`. Without it, the Codex terminal tab just shows the install command.
- **A Firebase project** (Auth with Email/Password enabled + Firestore). The default project id used by the dev scripts is `aditum-eco`. The web config values go into `frontend/.env.local`; the backend only needs the project id to verify ID tokens. See [Configuration](#configuration).
- **git** (worktrees, branches).
- **`gh` (GitHub CLI)** — required for the **PRs sub-tab** of the Git panel. Without `gh`, the Changes/History sub-tabs work fine but `PRs` shows `pr.gh_missing`. Install with `brew install gh` (macOS) or `winget install GitHub.cli` (Windows). The GitHub PAT you save in Settings is injected as `GH_TOKEN` — it does NOT replace the `gh` binary.

---

<a id="configuration"></a>
## 5. Configuration

Eco reads configuration from two `.env` files. Copy the provided examples and fill them in.

### Frontend — `frontend/.env.local`

```bash
# Local backend wiring
VITE_ECO_BACKEND=          # leave EMPTY so calls go through the Vite proxy
VITE_ECO_TOKEN=            # optional: copy of ~/.eco/token (web dev only)

# Firebase web config (Auth + Firestore). This config is PUBLIC, not a secret —
# real security is enforced by firestore.rules. Copy the values from the Firebase
# console → Project settings → your web app.
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

`VITE_ECO_BACKEND` must be **empty** so calls use the Vite proxy (an absolute URL forces cross-origin → fragile CORS). In Electron this is ignored — the right backend URL arrives over IPC.

### Backend — `backend/.env`

```bash
ECO_WORKSPACES=/path/to/your/repo      # comma-separated; also editable from Settings
ECO_HOST=127.0.0.1                     # bind interface — never change
ECO_PORT=7000                          # overridden to 7050 (dev) / 7100 (packaged)
# CLAUDE_CLI_PATH=/Users/you/.local/bin/claude   # optional; autodetected (incl. nvm)
# CODEX_CLI_PATH=/Users/you/.local/bin/codex     # optional; autodetected (incl. nvm)
ECO_FIREBASE_PROJECT_ID=aditum-eco     # used to verify Firebase ID tokens
```

The `dev:backend` script already exports `ECO_PORT=7050` and `ECO_FIREBASE_PROJECT_ID=aditum-eco`, so for local dev you usually only need `ECO_WORKSPACES`. For the full env-var reference, see [CLAUDE.md §3](./CLAUDE.md#env).

### Firestore (optional, for rules work)

`firebase.json` configures the local emulators (Auth `:9099`, Firestore `:8085`). Run the Security Rules tests with `npm run test:rules` (executes `scripts/firestore-rules.test.mjs` against the emulator). The rules themselves live in `firestore.rules` and the composite indexes in `firestore.indexes.json`.

---

<a id="install"></a>
## 6. Install + first run

```bash
# 1) Install workspace deps (frontend + backend + electron)
npm install

# 2) Configure the two .env files (see "Configuration" above)
cp backend/.env.example backend/.env            # edit ECO_WORKSPACES
cp frontend/.env.example frontend/.env.local    # fill in VITE_FIREBASE_*

# 3a) Web mode — backend + Vite, open localhost:5173 in your browser
npm run web

# 3b) App mode — Electron window + hot-reload + DevTools
npm run dev:app

# 4) Register the first account in the app (email + password). Then promote it to
#    admin once, from a machine with a Firebase service account:
GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json \
  npm run bootstrap:admin you@example.com
```

The first admin needs the one-time `bootstrap:admin` step because the admin role is a Firestore field and nobody can promote themselves (enforced by the rules). After that, the admin creates and manages everyone else from the in-app **Admin** console.

> **macOS AirPlay Receiver owns port 7000.** Eco's dev backend uses `:7050`. To free 7000, turn off AirPlay Receiver in *Settings → General → AirDrop & Handoff*. Override at any time with `ECO_PORT=<n>`.

---

<a id="build"></a>
## 7. Build the installer

Mac, Windows and Linux **cannot be cross-built** — build each on its own OS. All three share `npm run build:all` (backend tsc + frontend vite + prepare-backend + prepare-mcp); only the final electron-builder target differs.

**macOS** (`.dmg`):

```bash
npm run dmg                       # alias for dist:mac
# → release/Eco-1.0.0-arm64.dmg   (~112 MB)
# → release/mac-arm64/Eco.app     (~296 MB installed)
```

The `.dmg` is unsigned (`identity: null`) — fine for personal use. To distribute, add Apple Developer ID code signing + notarization.

**Windows** (NSIS `.exe`), from a Windows machine with PowerShell:

```powershell
npm run dist:win
# → release/Eco Setup 1.0.0.exe   (NSIS, ~96 MB, per-user, unsigned)
# → release/win-unpacked/Eco.exe  (portable — runs without installing)
```

The installer is unsigned, so Windows SmartScreen shows "Windows protected your PC" → click *More info → Run anyway*.

**Linux** (AppImage, experimental/untested):

```bash
npm run dist:linux
# → release/Eco-1.0.0.AppImage (x64)
```

The build config (`electron/electron-builder.config.cjs`) filters native prebuilds (node-pty) per target, and the OS-dependent backend lives in `backend/src/platform.ts`. For the full Windows reference (build, prepare scripts, icon generation, gotchas) see [CLAUDE.md Appendix E](./CLAUDE.md#windows); for the macOS reinstall recipe see [CLAUDE.md Appendix B](./CLAUDE.md#debug).

### Shipping a Windows release (auto-update)

The packaged Windows app self-updates via `electron-updater` against GitHub Releases. Cutting a release is **tag-driven**:

```bash
# 1) Bump the version in BOTH package.json and electron/package.json (must match the tag).
# 2) Commit, then:
git tag vX.Y.Z && git push origin vX.Y.Z
```

The tag push triggers `.github/workflows/release-win.yml` (runner `windows-latest`): it builds the NSIS `.exe` + `latest.yml` and publishes them to the `vX.Y.Z` GitHub Release. Installed apps check on launch + every 6 h, download in the background, and prompt to restart.

Two things that make this actually reach users — both were once broken and now guarded:

- **The build needs the `VITE_FIREBASE_*` secrets.** The Firebase web config is baked into the bundle at build time (the `.exe` ships to a machine that has no `frontend/.env.local`). CI reads them from **GitHub → Settings → Secrets → Actions** (`VITE_FIREBASE_API_KEY`, `…_AUTH_DOMAIN`, `…_PROJECT_ID`, `…_STORAGE_BUCKET`, `…_MESSAGING_SENDER_ID`, `…_APP_ID`). If any is missing, `frontend/vite.config.ts` **fails the build** instead of shipping an installer where nobody can log in ("Firebase no está configurado").
- **Releases publish, not draft.** `electron-builder.config.cjs` sets `releaseType: 'release'` explicitly — the default is `draft`, and `electron-updater` only sees *published* releases. After tagging, confirm `gh release list` shows the new version as `Latest`, not `Draft`.

macOS auto-update is inert until the `.dmg` is signed + notarized. Full release detail (and the history of how these broke) in [CLAUDE.md §19](./CLAUDE.md#build).

---

<a id="structure"></a>
## 8. Project structure

```
eco/
├── README.md                  ← this file
├── CLAUDE.md                  ← operational manual (rules, gotchas, endpoints, debug)
├── package.json               ← workspace root + parallel scripts
│
├── backend/                   ← Node + Express + node-pty + git/dev-server/files ops (OS seam: src/platform.ts)
├── frontend/                  ← Vite + React + TS + Motion + Tailwind v4 (Firebase client SDK)
├── electron/                  ← Electron 44 wrapper + electron-builder.config.cjs
├── mcp-server/                ← standalone MCP stdio server (create/list bubbles from Claude Code or Codex)
├── watch/                     ← native watchOS app (SwiftUI, watch-only); see watch/README.md
├── .github/workflows/         ← release-win.yml (tag-driven NSIS build + GitHub Release for auto-update)
│
├── firestore.rules            ← Firestore Security Rules (the authorization boundary)
├── firestore.indexes.json     ← composite indexes (bubbles, categories, auditLog)
├── firebase.json              ← Firestore + emulator config (auth:9099, firestore:8085)
├── .firebaserc                ← Firebase project id (aditum-eco)
│
├── scripts/                   ← check-i18n · eco-server (Tailscale) · bootstrap-admin ·
│                                firestore-rules.test · restore-backup-to-firestore
└── release/                   ← electron-builder output (gitignored)
```

For the per-feature file map (which file does what, which hook drives which UI), see [CLAUDE.md §4](./CLAUDE.md#filemap).

---

<a id="tour"></a>
## 9. Feature tour

### Bubbles + worktrees

Every agent is a bubble. When you create one in a git workspace, a worktree is checked out at `~/.eco/worktrees/<bubbleId>` on its own branch `eco/<short>`. The agent edits there. Two bubbles on the same repo never collide. On close, the worktree is removed (with a confirmation modal if it's dirty); the branch survives in the parent repo.

### Terminal (Claude + Codex + shells)

Real shell PTYs per bubble (via `node-pty`), inside the worktree. The Terminal tab opens straight onto a tab bar:

- **Claude** — auto-launches the `claude` CLI on first open. This is where you land when you enter a bubble.
- **Codex** — auto-launches the `codex` CLI. Mounted lazily (opening the Terminal tab doesn't spawn `codex` in every bubble); if the CLI isn't installed it shows the install command instead of a crash.
- **+ Nueva** — extra plain shells (no agent), as many as you want.

Each PTY survives leaving the bubble — reconnect with a 128 KB replay buffer. `ECO_PTY_AUTOCLAUDE=0` disables the auto-launch for all of them. The "Hablar a la terminal" button dictates text into the Claude terminal (the main PTY; you review before running). Both agent CLIs get the owner's GitHub identity injected; the Codex terminal also gets `OPENAI_API_KEY` when you've saved one (scoped to that PTY only — it never reaches plain shells or the Claude terminal).

### FilesPanel

A mini-VS-Code inside the bubble's worktree: lazy gitignore-aware tree, CodeMirror 6 editor, dirty indicator, `Cmd+S` save with conflict detection (`expectedMtime`), `Cmd+F` find-in-file, `Cmd+P` Quick Open, `Cmd+Shift+F` global search via ripgrep, inline image preview. Files with unstaged changes show an amber dot in the tree. A "Send to Claude" floating button pushes selected code + path into the agent's terminal.

### NotesPanel

Markdown notes per bubble with debounced autosave. The "Summarize" button runs Claude (`claude -p`) over the last 60 KB of the PTY buffer (90 s timeout) and writes back a 3-section summary: what we were doing / where we left off / next steps. Useful before a `/clear` or when handing off.

### Git tab

GitHub Desktop-style layout. The top bar carries the current branch dropdown (searchable, Local/Remote), a sync button that adapts to the state (`Publish` / `Push` / `Pull` / `Sync` / `Fetch`), and a `⋯` menu for merge, rename, view PRs. Three sub-tabs:

- **Changes** — file list with amber/green dots from `git status --porcelain`; inline diff per file; sticky Commit-with-AI box at the bottom. Cursor-style review (opt-in setting) adds per-hunk accept / revert.
- **History** — paginated log; cherry-pick to another branch, revert, reset to here (hard requires typing `HARD RESET`), copy SHA.
- **PRs** — list with checkout; `CurrentPrBanner` on the right rail when the branch has an open PR. **Requires `gh` installed**; the GitHub PAT alone is not enough.

A floating `GitBusyToast` appears while a git op is in flight. An `OpInProgressBanner` detects cherry-pick / merge / revert in progress and offers Continue / Abort / "Resolve in Changes".

### Dev server per bubble

The **Server** tab manages gulp / Vite / Spring Boot / etc. inside the worktree. Single or dual mode (frontend + backend in parallel, defined by the admin per workspace). Each slot receives a free random port injected as env vars (`PORT`, `SERVER_PORT`, `JAVA_TOOL_OPTIONS=-Dserver.port=…`, `API_PORT`, `BACKEND_URL`, etc.) covering most frameworks. In dual, backend boots first; frontend follows when backend reports `running`. Sessions persist to disk (`~/.eco/dev-sessions.<port>.json`) and re-adopt across backend reloads via pgid. A server is reported as `running` only once its port accepts connections. The bubble header also carries a server pill to start, restart and stop it and to open its page, without switching to the Server tab.

> **Rule for commands**: do NOT hardcode ports. Use the env vars Eco injects.

### Browser per bubble

Real Chromium `<webview>` (Electron) or `<iframe>` (web dev). Per-bubble cookies via partition; persisted URL + zoom. DevTools available via right-click → Inspect. When a dev server finishes starting, the Browser panel opens on its page: the frontend if there is one, the backend when only the backend runs.

### Solo-bubble window

Pop a single bubble into its own window — useful on a second monitor or to keep one agent visible while you work elsewhere in the app. Firebase offline persistence supports multiple windows, so each window stays in sync.

### Archiving

When a bubble is no longer active but you don't want to lose its state, archive it. Eco kills the PTY and dev servers but **keeps the worktree and branch alive**. Restore from the Archived screen at any time; the bubble reappears with its tree intact. Permanent delete is a separate action and removes the worktree.

### Dashboard

Three views, with a search bar and a category **focus** filter shared by all of them:

- **Grid** — cards grouped by project, in the same order as the sidebar (projects in the order you set, agents by category). Arrows on each project header reorder projects; on a phone the last opened agent goes first inside each project.
- **Kanban** — one board per category; drag a card to another board to change its category, drag a header to reorder categories.
- **Graph** — Eco at the center, projects around it and agents around each project, with a gap between categories. Tools (terminal, browser, server…) are small moons orbiting each agent. While an agent works, particles travel Eco → project → agent and the agent glows when they arrive.

**Explore mode** (rocket button in the graph) turns the graph into a 3D scene you navigate like a map: drag or scroll to move, Shift + drag (or two fingers) to tilt, pinch to zoom. Double-click a project or an agent to fly to it; an agent seen up close shows its moons with icons and a one-sentence description of what it is working on, generated with `claude -p` from its transcript (`GET /bubble/describe`, cached in `~/.eco/bubble-descriptions.json`). In explore mode double-click only navigates — open the agent from its card.

The sidebar lists agents by project and category; drag an agent onto another of the same category to set a manual order (stored per device), in both the expanded and the collapsed sidebar.

**Admin "all users" mode**: an admin sees a **My agents / All users** toggle (members don't). In "All users" the three views switch to the whole team's agents — Grid groups them by owner, Kanban tags each card with its owner, Graph clusters by user. Other users' agents are read-only.

### Multi-user & remote team access

The first registered user becomes the **admin owner** after the one-time `bootstrap:admin` promotion. From the in-app **Admin** console, the admin creates teammates with an email + display name (Eco creates their Firebase account in the background and writes their `users/<uid>` doc with `role: member`), promotes/demotes roles, disables accounts, and triggers Firebase password-reset emails. Members never see anyone else's data — isolation is enforced by `firestore.rules`.

To expose Eco to your **Tailscale** tailnet over HTTPS, turn on *Settings → Integrations → "Publish Eco on the tailnet"*. That publishes the app's own backend — the one already serving the frontend — at `https://<machine>.ts.net`; one backend, two ingresses. It is **off by default**, and once enabled it republishes itself on every launch, so there is nothing to run by hand. (`npm run serve:web` is still the development path, where the frontend is served from a standalone backend.) A teammate — laptop, tablet or phone — opens the share URL and logs in with their Firebase account. Their bubbles, categories, notes, review state and theme are **server-authoritative in Firestore** and sync live across all their devices — start on the Mac, continue on the iPad. (Logical, trusted-team isolation — see [CLAUDE.md Appendix D](./CLAUDE.md#multitenant).)

The **Admin** console has three tabs: **Users** (create / enable-disable, roles, password reset), **Activity** (who is working on what right now, live PTY/dev indicators), and **Audit log** — an append-only record of session and agent events (login / logout, agent created / archived / deleted), filterable by user and type. The audit log is an append-only Firestore collection that never stores PINs, tokens or message text.

### From the phone

With remote access on, the same URL works from an iPhone or an iPad. The layout collapses to a single column, navigation moves to the bottom, and every split becomes one pane at a time with a List / Detail toggle. Rotate the phone and a bubble can show two panels side by side. Tablets keep the desktop layout — side rail, dock, node graph — with touch-sized controls, because they have the width for it.

The terminal is the interesting part. Touch scrolling is implemented in Eco (xterm v6 does not ship it), and a key row under the terminal sends `Esc`, `Tab`, `Shift+Tab`, `Ctrl+C`, arrows and `Enter` — none of which exist on the iOS keyboard — plus `A−`/`A+` for font size. **Rotate to landscape for terminal work**: portrait fits about 54 columns and the agent CLIs assume 80.

*Share → Add to Home Screen* installs it as a PWA: own icon, full screen, no browser bar. Expect to sign in once more the first time, because iOS gives an installed web app its own storage container separate from Safari; after that the session actually lasts longer than in the browser.

### On the Apple Watch

macOS only. In Settings → General turn on **Apple Watch** (publishes your agents' state) and, if you want to dictate, **Allow sending from the watch**. Both are per device and off by default; on Windows the option does not appear.

The watch app navigates like the graph: Eco → projects → groups → agents, laid out as a vertical tree you scroll with the Digital Crown, with the same icons and project colors as the desktop graph. Like the mobile layout, the agent (or group, or project) you opened last sits on top; whatever is waiting for you glows blue. An agent's screen shows its state and last message (also for agents whose terminal is closed), a **Listen** button, and **Dictate** — the text is confirmed on the watch, typed into the agent's terminal by Eco, and the watch buzzes when the agent answers. Reading replies aloud is optional (Options → Read replies), with a voice per language in Options → Voice. Spanish uses natural Piper voices (Mexico, Argentina, Spain) generated on the Mac itself in milliseconds (`scripts/install-local-tts.sh`); the Mac pregenerates the audio of each new reply and hands it to the watch through Firestore, so Listen plays instantly. If the Mac does not answer, the watch falls back to its own voice. While it reads, the Digital Crown sets the volume and tapping the orange circle pauses and resumes. Each bubble also has an ear button in its header (desktop and phone) that reads the last reply aloud.

The watch has no Tailscale, so everything goes through Firestore with your Eco account: the desktop app publishes a summary to `watch/{uid}` and delivers the dictations the watch leaves in `watch/{uid}/commands`. Dictation only reaches agents that are waiting for input, never a permission prompt. Build and install instructions: [`watch/README.md`](./watch/README.md).

### Onboarding

First launch shows a multi-step wizard: welcome, language, appearance (theme), Claude auth (CLI or API key), GitHub PAT (optional), workspace folder, Obsidian vault (optional), done. Skippable per step. The `eco.onboarded` flag prevents re-showing.

---

<a id="voice"></a>
## 10. Voice — removed

Eco has no voice features. Voice commands, the wake word, TTS and terminal dictation were all removed.

---

<a id="skills"></a>
## 11. Skills

Eco scans for Claude skills, commands, and sub-agents at:

- `~/.claude/{skills,commands,agents}/` (user-level)
- `<workspace>/.claude/{skills,commands,agents}/` (project-level — wins over user)
- `~/.claude/plugins/marketplaces/<m>/plugins/<p>/{skills,commands,agents}`
- `~/.claude/plugins/cache/<m>/<p>/<version>/{skills,commands,agents}` (active plugins)

The **Skills** picker in the bubble sidebar shows the count and lets you click a skill to type `/<name>` into the agent's terminal.

Eco also ships an **MCP server** (`mcp-server/`) that lets an agent create, list and message Eco bubbles from any terminal — from **Claude Code** or from **Codex**. A bubble **inherits the agent of whoever created it**: launched from Codex it starts on Codex, from Claude it starts on Claude (override with the tool's `agent` argument). Claude Code is detected automatically; Codex is declared at registration because it exposes no env marker to its MCP servers:

```bash
# Claude Code
claude mcp add eco -- node <path>/mcp-server/dist/index.js
# Codex (the ECO_MCP_AGENT marker is what makes new bubbles start on Codex)
codex mcp add eco --env ECO_MCP_AGENT=codex -- node <path>/mcp-server/dist/index.js
```

Install the Claude registration from Settings → Integrations too. See [CLAUDE.md Appendix C](./CLAUDE.md#mcp-appendix).

---

<a id="privacy"></a>
## 12. Privacy & security

- **Your code never leaves your machine.** Worktrees, terminals, dev servers, file edits and git operations run in the local backend on `127.0.0.1`. The cloud only holds identity and agent metadata.
- **Identity via Firebase Auth.** Login is email + password. The frontend sends the Firebase **ID token** as a Bearer header to the local backend and as the `eco.idtoken.<jwt>` WebSocket subprotocol. The backend verifies it **statelessly** against Google's public JWKS (no service account) and never trusts a client-supplied user id.
- **Authorization lives in Firestore Security Rules** (`firestore.rules`): each document carries an `ownerId`; members read/write only their own data; admins (role stored in `users/<uid>.role`, never a self-set field) get global read; the audit log is append-only. The local backend deliberately makes no authorization decisions — it serves one machine.
- **Local PIN lock** is a convenience layer (SHA-256, device-local) that locks/unlocks an existing Firebase session. It is not account authentication.
- **All operational state on disk is `chmod 600`**: `~/.eco/token`, `~/.eco/users/<id>/github.json`, `~/.eco/api-key`, `~/.eco/workspace-config.json`, `~/.eco/dev-sessions.<port>.json`. (`chmod` is a no-op on NTFS; security there relies on the filesystem.)
- **Bind 127.0.0.1 only.** Host check, origin whitelist, `X-Eco-Client: 1` required header. Remote access only through Tailscale Serve (never Funnel; never `0.0.0.0`).
- **Trusted-team isolation**: multi-user separation is **logical, at the app + Firestore-rules layer**. All local spawns run as the same OS user and share the Claude CLI — fine for a trusted team, not hardened sandboxing. See [CLAUDE.md Appendix D](./CLAUDE.md#multitenant).
- **Filesystem boundary**: `realpathSync` + workspace whitelist + path-traversal check on every endpoint that touches files.
- **Git op safety**: SHA / branch / tag names validated against shell metacharacters; reset hard pre-checks lost commits and requires `force: true`.

Run the backend security suite with `npm run test:security` and the Firestore rules tests with `npm run test:rules`.

---

<a id="stack"></a>
## 13. Tech stack

| Layer | Technology |
|---|---|
| Packaging | Electron 44.9 + electron-builder 26.17 — macOS arm64 `.dmg` + Windows x64 NSIS `.exe` + Linux x64 AppImage (experimental); JS build config with per-target prebuild filters |
| Frontend | Vite 8 (rolldown), React 19.3, TypeScript 7, Tailwind v4, Motion 14, Radix UI, Lucide, Sonner |
| Identity & cloud state | Firebase 13 (Auth email/password + Firestore client SDK with offline persistence); `firestore.rules` as the authorization boundary |
| Embedded browser | Chromium `<webview>` with a persisted per-bubble partition |
| Terminal | xterm.js 6 + addon-fit + addon-web-links + node-pty (real PTY) |
| Editor | CodeMirror 6 with lazy `@codemirror/language-data` packs + `@codemirror/merge` diff view |
| Agents | `claude` (Claude Code) + `codex` (OpenAI Codex) CLIs, run as real processes in per-bubble PTYs; provider auth (CLI session or API key) in Settings → Agents & API |
| Backend | Node 20.19+ (Electron's Node 24 when packaged), Express 5, ws 8, node-pty 1.1, Zod 4, helmet 8, `jose` 6 (Firebase ID-token verification), `@vscode/ripgrep` (global search) |
| Auto-update | `electron-updater` → GitHub Releases (Windows); tag-driven CI (`release-win.yml`) |
| i18n | Custom TS dictionary, bilingual ES/EN, no external lib |
| Theme | Light / dark + system; CSS variables and shared `eco-*` classes (`frontend/src/design/eco.css`) |

> `@node-rs/argon2` and `bip39` remain in the backend but power only the dormant local-PIN auth path; the live identity path is Firebase. See [CLAUDE.md Appendix D](./CLAUDE.md#multitenant).

---

<a id="roadmap"></a>
## 14. Roadmap

### Done

- **Claude + Codex terminals** — every bubble runs the `claude` and `codex` CLIs side by side in real PTYs (fixed tabs + extra shells); per-provider auth (CLI session or API key) in Settings → Agents & API; `OPENAI_API_KEY` scoped to the Codex PTY only
- **Terminal-first model** — the old in-app chat panel and its Claude Agent SDK were removed; you drive the agents in their real terminals
- **MCP agent inheritance** — bubbles created from the MCP server start on the CLI of whoever called it (Codex → Codex, Claude → Claude), overridable per call
- **Windows auto-update** — `electron-updater` + GitHub Releases, tag-driven CI (`release-win.yml`); build-time guard fails the build if the `VITE_FIREBASE_*` bundle config is missing
- **Firebase Auth + Firestore migration** — identity via Firebase email/password; multi-tenant state (users/role, bubbles, categories, notes, review, prefs, audit log) in Firestore, gated by Security Rules; the local backend verifies the ID token statelessly and handles compute only
- Per-agent git worktrees with auto-recovery on conflict
- Skills / commands / agents discovery (user + project + plugins/cache) + standalone MCP server
- Persistent PTY (128 KB replay buffer) + auto-launch of `claude`
- Branch picker (list / checkout / pull / fetch / rename) + Commit with AI (preview editable)
- Git tab (Changes / History / PRs) with cherry-pick, revert, hard-reset guard, op-in-progress banner
- Side-by-side merge-view diff + Cursor-style post-edit review (opt-in)
- **FilesPanel** with lazy gitignore-aware tree, CodeMirror 6, Quick Open, global search, conflict detection, image preview, "↗ IDE" deep-link
- **NotesPanel** with Claude `claude -p` summarizer (3-section markdown, 90 s timeout)
- **Archiving** of bubbles (keeps worktree + branch, kills PTY/servers)
- **Solo-bubble window** (single bubble in its own window, multi-window Firestore sync)
- **GitHub PAT** support with validation + masked storage + env injection (`GH_TOKEN`, `GIT_AUTHOR_*`)
- Per-agent **browser** + per-agent **dev server** (dual mode, auto-port, on-disk persistence + pgid re-adopt)
- **Live dev logs via WS push** (`dev_log` batched every 80 ms) — no polling
- Memory caps on every unbounded buffer (messages, server logs, devLog, xterm scrollback); animations paused when hidden
- Bilingual ES/EN end-to-end (UI + backend error codes); light / dark themes
- Dashboard with Grid / Kanban / Graph views, 3D explore mode with per-agent descriptions, + admin "all users" mode
- **Admin console** — create / role / enable-disable / password reset (Firebase), team activity, append-only audit log (Firestore)
- **Admin-defined server config + base branches per workspace** — set once by the admin; the ServerPanel is start/stop-only for members
- **Server mode (remote web via Tailscale)** — `npm run serve:web` serves the built app over HTTPS on the tailnet; dev-server previews exposed per-port
- **Windows x64 packaging** — NSIS `.exe` installer + portable build; OS-dependent backend primitives abstracted in `backend/src/platform.ts`; per-target prebuild filters. See [CLAUDE.md Appendix E](./CLAUDE.md#windows)
- Linux AppImage build target (experimental)
- **Apple Watch app** (macOS) — agent tree with the Digital Crown, last message, dictation through Firestore, optional read-aloud with a voice per language

### Pending

- Complete the migration so Firestore is the sole source of truth, deprecating the local doc-store fallback
- Code signing (Apple notarization for the `.dmg` / Authenticode for the `.exe`) — required to enable macOS auto-update (Windows already updates)
- Linux packaging hardening (the AppImage target is currently untested)

---

<a id="license"></a>
## 15. License & credits

Private — not for distribution.

Initial design bundle generated at [claude.ai/design](https://claude.ai/design). Logo and brand assets in `frontend/public/brand/`. Interactive terminal via [node-pty](https://github.com/microsoft/node-pty) + [xterm.js](https://xtermjs.org/). Editor via [CodeMirror 6](https://codemirror.net/). Identity & sync via [Firebase](https://firebase.google.com/).
