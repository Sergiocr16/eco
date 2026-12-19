# CLAUDE.md — Eco

Operations manual for any agent working in this repo. Source of truth for rules, file maps, gotchas, and decisions. If something here conflicts with `README.md`, this file wins. The README is the human-facing intro; this file is the operational truth.

## Table of contents

1. [TL;DR](#tldr)
2. [Hard rules](#rules)
3. [Environment](#env)
4. [File map by feature](#filemap)
5. [Processes & storage](#storage)
6. [WebSocket protocol](#ws)
7. [Voice pipeline — REMOVED](#voice)
8. [ServerPanel — dev server per agent](#serverpanel)
9. [BrowserPanel — webview per agent](#browserpanel)
10. [Git tab — changes, history, PRs, review](#gittab)
11. [FilesPanel — tree + editor](#filespanel)
12. [NotesPanel — notes + summarizer](#notespanel)
13. [Archiving](#archiving)
13b. [Backup & Restore](#backup)
14. [GitHub PAT](#githubpat)
15. [Auth, workspaces, worktrees, onboarding](#auth)
16. [Voice/text meta-commands — REMOVED](#metacommands)
17. [Conventions](#conventions)
18. [Pre-flight checklist](#preflight)
19. [Build & .dmg packaging](#build)
20. [Appendix A: Common errors → fixes](#errors)
21. [Appendix B: Debug commands + reading order](#debug)
22. [Appendix C: External MCP server](#mcp-appendix)
23. [Appendix D: Multi-tenant](#multitenant)
24. [Appendix E: Windows & cross-platform packaging](#windows)
25. [Appendix F: Mobile layout & PWA install](#mobile)

---

<a id="tldr"></a>
## 1. TL;DR

- **Eco** is a **cross-platform** desktop app (macOS Apple Silicon + Windows x64 + Linux x64 experimental) that orchestrates Claude conversations. Each conversation ("agent" / "bubble") gets its own git worktree, PTY, files, dev server, browser, notes. **Local-first compute** (worktrees/PTY/dev-servers/git/files never leave the host) but **cloud identity + state**: login via **Firebase Auth**, multi-tenant app state in **Firestore** (gated by `firestore.rules`). External calls: Anthropic API + Firebase (Auth + Firestore).
- **Packaged** via Electron 44 + electron-builder 26. macOS → `.dmg` arm64 (~112 MB). Windows → NSIS `.exe` x64 (~96 MB). The OS-dependent backend primitives (shell, ports, process-kill) live in `backend/src/platform.ts`; the build config is `electron/electron-builder.config.cjs` (conditional native prebuilds per target). **Full Windows + packaging detail in Appendix E — read it before touching spawn/shell/port/kill code, the electron-builder config, or the prepare scripts.**
- **User**: Sergio Castro (Florida, USA). Rules in §2 + the global `~/.claude/CLAUDE.md` apply (Obsidian vault, no auto-commits, Spanish UI but English docs).
- **Voice**: there is NO voice feature. Terminal dictation (the last one) was removed too — see the Removed table in §2. Dev servers persist across reloads.
- **Dev logs flow via WS push** (`dev_log` batched every 80 ms), not polling.
- **Multi-tenant = Firebase Auth + Firestore.** Login es **Firebase Auth** (email/password); el ID token viaja como `Authorization: Bearer <jwt>` (HTTP) y subprotocolo WS `eco.idtoken.<jwt>`. El backend local **verifica el ID token stateless** (JWKS de Google, `firebase-auth.ts`) y **NO autoriza** — `requireAdmin` solo exige que haya `req.ecoUser`. La **autorización real son las Firestore Security Rules** (`firestore.rules`); el **estado de la app vive en Firestore** (users/role, bubbles+messages, categories, notes, review, prefs, auditLog). El backend local hace solo **cómputo** (worktrees/PTY/git/dev-servers/files/voz/backup). El PIN local es un **lock** de dispositivo (SHA-256), no auth de cuenta. **Todo el detalle en Appendix D — leelo antes de tocar auth/usuarios/sync/workspace-config.** El modelo local anterior (PIN/argon2id/BIP39/sessions/doc-store) quedó **inerte** (ver §2 Removed/Legacy).

**Read in this order to ramp up:**
1. This file (especialmente Appendix D para multi-tenant)
2. `README.md` (product overview)
3. `backend/src/firebase-auth.ts` + `frontend/src/lib/firebase.ts` (auth: verificación + cliente)
4. `firestore.rules` (la frontera de autorización)
5. `backend/src/index.ts` (all endpoints)
6. `frontend/src/App.tsx` (command dispatcher + shell setup)
7. `electron/main.cjs` (.dmg lifecycle)

---

<a id="rules"></a>
## 2. Hard rules

### NEVER

| Rule | Reason |
|---|---|
| **No auto-commit or auto-push.** Leave changes in the working tree. Sergio decides when. | User chooses commit boundaries; agent commits create noise. |
| **No emojis in code or UI** unless Sergio asks. | Personal style preference, enforced. |
| **No speculative features.** Do X if Sergio asked for X — not Y "for later". | Half-finished features rot. |
| **Do not reintroduce anything in the Removed table below.** | Each item was deleted for a reason; the residue is to clean, not recover. |
| **No skipping git hooks** (`--no-verify`, `--no-gpg-sign`) unless explicitly asked. | Hooks exist for a reason. |
| **No model downgrades to save cost.** Sergio chooses the model. | |
| **No 0.0.0.0 binds, no external hostnames.** Always 127.0.0.1. The ONLY thing allowed on the public internet is the MCP connector (`mcp-server/src/http.ts` via Tailscale Funnel from the separate `eco-mcp` node, OAuth-gated, opt-in toggle — Appendix C "Conector público"). Never Funnel the backend or a dev server. | Local-first invariant. |
| **Never clear the renderer cache** (`~/Library/Application Support/Eco/*`) unless Sergio explicitly asks. Reinstalling the `.app` does NOT require it. | Wiping it logs the user out (`eco.session`) and drops browser URLs / active tabs. |

### ALWAYS

| Rule | Why |
|---|---|
| **`npm run typecheck` must pass** before any rebuild or commit (both workspaces if you touched both). | TS strict mode is the contract. |
| **`npm run check:i18n` must pass.** Every user-facing string goes through `useT`/`translate`. No exceptions. | Bilingual UI must stay coherent. See §17. |
| **Communication in Spanish.** UI text, chat messages. (Docs are English.) | User preference. |
| **User-facing errors in Spanish.** Backend returns stable `code` + `message`; frontend translates via `translateBackendError`. | |
| **Persist important state to disk** (`~/.eco/*.json` chmod 600) when it must survive a backend reload. | tsx-watch + .app reload would lose memory-only state. |
| **Validate input at the boundary.** Zod schemas for POST, regex/whitelist for any arg that hits `spawn` or path joins. | |
| **Cross-platform: never hardcode the shell, the path separator, `lsof`, `process.kill(-pgid)`, or POSIX paths.** Route OS-dependent ops through `backend/src/platform.ts` (`defaultShell`/`shellRun`/`shRun`/`pidsOnPort`/`killTree`/`killPid`/`detachForGroup`/`resolveClaudeCli`) and use `path.delimiter`. | Eco ships on macOS AND Windows. See Appendix E. |
| **In ESM use `fileURLToPath(import.meta.url)`, never `new URL(import.meta.url).pathname`.** The latter yields `/C:/…` on Windows and leaves `%20` for spaces. | Breaks path resolution on Windows (and on Mac paths with spaces). |
| **`chmodSync` to 0o600 must be in try/catch.** It's a no-op on NTFS and security relies on the FS, not POSIX mode bits. | Windows has no POSIX perms. |
| **After touching packaging or the prepare scripts, build BOTH targets** (`npm run dist:mac` on a Mac, `npm run dist:win` on Windows) — they can't be cross-built. | NSIS/dmg, node-pty + ripgrep prebuilds, and code-signing are host-specific. |

**Removed items — do NOT restore:**

| Item | Replaced by | Why removed |
|---|---|---|
| `screens/BrowserScreen.tsx` (global multi-tab browser) | `BrowserPanel` per agent | Per-agent webview is simpler and isolates cookies. |
| `backend/src/browser-proxy.ts` + `/proxy/site` | `<webview>` real (ignores XFO/CSP) | Proxy hack no longer needed in Electron. |
| Skill `/dev-up` + skill mode in ServerPanel | Direct bash mode (`/dev/start` with explicit command) | Less indirection. |
| `/dev/up`, `/dev/down` | `/dev/start`, `/dev/stop`, `/dev/restart` | Renamed for clarity. |
| `MediaRecorder` for audio capture in .dmg | PCM + manual WAV PCM16 encode | AVFoundation can't decode webm/opus. |
| `better-sqlite3` + `@types/better-sqlite3` | None (was dead dep, −13 MB) | Chat persists in localStorage. |
| Win/Linux electron targets, `arch: ["x64"]` | arm64-darwin only | macOS-only product. |
| `setInterval` polling of `/dev/logs` | WS push (`eco:dev_log` batched 80 ms) | Cuts ~80 req/min per server. |
| Auto-open of `webContents.openDevTools` in dev | Opt-in via `ECO_DEVTOOLS=1` or `Cmd+Opt+I` | DevTools always-on consumed 50–80 MB. |
| `components/ToolPermissionDialog.tsx` + `confirmEdits` setting + `tool_permission_request/response` WS messages | Cursor-style post-edit review (`eco.agent.review_mode`) | Modal-per-edit was invasive; review-after is calmer. |
| `backend/src/user-store.ts` (single-user) | `users-store.ts` (multi-tenant) | Eco es multi-usuario; identidad sale de la sesión. |
| Admin-set PIN: `POST /admin/users {pin}`, `/admin/users/:id/reset-pin`, `resetPin` | Token de activación: `createMember`(sin pin), `/auth/claim`, `/admin/users/:id/issue-claim` | El admin nunca ve ni fija PINs. |
| BIP39/`recoveryHash` para members | Reseteo por token del admin | Solo el admin dueño conserva frase. |
| localStorage `eco.dev.workspace_defaults.*`, `eco.worktree.favorites.*`, `eco.dev.cmd.*`, `eco.dev.dual.*` | `~/.eco/workspace-config.json` (admin define por workspace) | Server config server-authoritative; ServerPanel solo-consumo. |
| `CommandSlot`/`PresetMenu`/`Toggle` editables + `useDevPresets` en ServerPanel | Resumen read-only + Settings → Folders | El member no edita comandos de server. |
| Borrar la propia cuenta (`DELETE /auth/user` desde UI, `destroyUser`, DestroyDialog) | Solo lock / cerrar sesión | Decisión: nadie borra datos desde la UI. |
| "History" en el sidebar (`AppSidebar`) | — | No se usa; pantalla sigue existiendo pero oculta del menú. |
| Voice commands / meta-commands (`lib/meta-commands.ts`, `handleMetaAction`, wake word `stripWakePrefix`, `CommandFeedback`, `StatusOverlay`) | Nada — solo queda el dictado a la terminal | Liberar recursos; el mic siempre-encendido + parser de comandos ya no se usa. |
| TTS completo (`useTTS.ts`, `backend/tts.ts`, `backend/tts-macsay.ts`, endpoints `POST /tts` + `GET /tts/voices`, `Settings:SectionVoice`) | Nada | Respuestas habladas removidas. |
| Mic siempre-encendido + autostart (`eco.voice.autostart*`, `handleMicToggle`, botón mic en chat/Dashboard, `ListeningWave`, `CommandBar`) | Solo el botón "Hablar a la terminal" enciende el mic | El loop de mic/VAD en continuo gastaba CPU. |
| `lib/voice-router.ts` (target chat/pty live) + `registerPtyWriter` en RealTerminal | Botón "Hablar a la terminal" → buffer → `writeToBubblePty` | El dictado a la terminal es autocontenido vía `pty-bridge`. |
| `listener/` (sidecar Python: openWakeWord + faster-whisper) + scripts `npm run listener*` | Nada | El dictado usa Apple Speech (.dmg) / Web Speech (browser), sin Python. |
| `POST /voice/transcribed` + mensaje WS `voice_transcribed` | Nada | Solo lo usaba el listener Python. |
| Dictado a la terminal: botón "Hablar a la terminal", `DictationBar`, `hooks/useVoice.ts`, `startTerminalDictation`/`sendDictationToTerminal`, `POST /voice/transcribe-blob`, `electron/native/eco-stt.swift` + `build.sh` + `build/bin/eco-stt`, `NSSpeechRecognitionUsageDescription`, claves `detail.btn.dictat*` / `detail.dictation.*` / `voice.err.*` | Nada | No se usaba. Era la última función de voz. `NSMicrophoneUsageDescription` y el `setPermissionRequestHandler` de `main.cjs` se conservan: una página del navegador embebido puede pedir el micrófono y sin el texto macOS mata la app. |
| Paso "Voice" del OnboardingWizard | Nada | No hay preferencia de voz que configurar. |
| Sub-tabs `Shell \| Agente \| Comandos` del tab Terminal (`TerminalPanel`, `SubTabBtn`, `AgentBashLog`, `SimulatedTerminal`, `TermLineRow`, `TermLine`, claves `detail.term.*` + `detail.terminal.tab.*`) | `TerminalTabs` directo (Claude \| Codex \| Shell N) | Nadie los usaba. La terminal real (xterm+PTY) reemplaza a la simulada. **`POST /shell` + `backend/src/shell.ts` quedaron sin caller** — candidatos a borrar. |
| **Tab "Conversación" + todo el Claude Agent SDK**: `backend/src/{agent,agent-tools}.ts`, el handler `prompt`/`interrupt` de `ws-server.ts`, `ClientMessageSchema`, los `ServerMessage` `sdk_message`/`session_started`/`done`/`error`/`inject_prompt`, `client_action` `rename_bubble`/`close_bubble` (**volvieron en 2026-10 con nombres explícitos y el MCP server como único productor** — ver Appendix C); `ChatPanel`/`ChatBubble`/`ToolCallRow`/`ThinkingBubble`/`EmptyChat`, `HistoryScreen` + screen `history`, `NextActionsPanel`, `Sparkline`, `copyTranscriptToClipboard`, `collectFilesChanged`, `useEcoSocket.send`/`.interrupt`, `useBubbles.{appendMessage,updateMessage,setBubbleMessages,setBubbleSessionId,setBubbleStatus}`, eventos `eco:set_chat_draft`/`eco:focus_chat_input`, env `ECO_MODEL`/`ECO_RATE_LIMIT`/`ECO_PROMPT_TIMEOUT_MS`/`ECO_MAX_PROMPT_BYTES`, `config.model` + campo `model` de `/info` | Los agentes viven en el **PTY** (tabs Claude/Codex) | No se usaba. El SDK era la única razón del canal cliente→servidor de `/ws`. **Se conservan**: el campo `bubble.messages` (para que los docs viejos de Firestore sigan parseando), `config.anthropicApiKey` (la usan los `claude -p` de notes-summary / commit con IA / dev-server). La dependencia `@anthropic-ai/claude-agent-sdk` se eliminó después (solo aportaba el ripgrep bundleado; hoy viene de `@vscode/ripgrep`). |

If you spot any of these in live code, it's residue to clean.

**Legacy/inert — do NOT use as the live path (code still present, dormant):**

| Item | Live replacement | Status |
|---|---|---|
| Local auth: PIN (argon2id) + BIP39 recovery + activation tokens (`users-store.ts`, `/auth/{register,login,recover,claim}`) | **Firebase Auth** (email/password) → ID token; verified by `backend/src/firebase-auth.ts` (JWKS, `jose`) | Inert. Endpoints exist but are not the auth path. Don't reintroduce PIN as account auth. |
| Sessions (`sessions.ts`, `X-Eco-Session` / `X-Eco-Refresh`, `/auth/session`) | Stateless ID-token verification per request/connection | Inert. No session is minted on the Firebase path. |
| Per-user doc store (`user-docs.ts`, `GET/PUT/DELETE /user/doc(s)`, WS `doc_updated`/`doc_deleted`, `broadcastToUser`) | **Firestore** collections (frontend client SDK, `firestore.rules`) | Legacy. Used only for a one-time migration (`ensureMigrated` in `lib/user-sync.ts`). |
| Local PIN as identity | Local PIN = device **lock** only (`lib/lock-pin.ts`, SHA-256, `LockScreen.tsx`) over a live Firebase session | Repurposed — not account auth. |

> **Regla multi-tenant (Firebase)**: la identidad SALE SIEMPRE del **ID token de Firebase verificado** (`req.ecoUser.id` = uid; subprotocolo WS `eco.idtoken.<jwt>`), nunca de un userId del cliente. La **autorización vive en `firestore.rules`** (owner-based + rol admin en `users/{uid}.role`), NO en el backend local — `requireAdmin` solo exige sesión válida porque la máquina sirve a una persona. El **estado de la app es Firestore**; no reintroduzcas el doc-store local ni PIN/argon2/BIP39 como auth. La config de server por workspace y las base branches las define el **admin** (sigue server-side vía `/workspace-config`); el member la consume.

---

<a id="env"></a>
## 3. Environment

### Ports by mode

| Mode | Backend | Vite | Renderer origin |
|---|---|---|---|
| `npm run web` | `127.0.0.1:7050` | `127.0.0.1:5173` | `localhost:5173` (real browser) |
| `npm run dev:app` | `127.0.0.1:7050` | `127.0.0.1:5173` | Electron loadURL → Vite |
| Packaged `.dmg` | `127.0.0.1:7100` | served by backend | same origin as backend |
| `npm run serve:web` (server mode) | `127.0.0.1:7200` | served by backend | `https://<machine>.ts.net` via Tailscale Serve (or local `127.0.0.1:7200`) |

> **WHY 7050 in dev**: macOS Control Center owns `:7000` (AirPlay Receiver). To free 7000, *Settings → General → AirDrop & Handoff → AirPlay Receiver = off*.
> **WHY 7100 in .app**: coexists with `npm run dev` running in parallel without conflict.

Override: `ECO_PORT=<n>` for backend/electron; `ECO_BACKEND_PORT=<n>` for Vite proxy in `vite.config.ts`.

### Scripts (root `package.json`)

| Script | Purpose |
|---|---|
| `npm run web` | Backend + Vite. Open `http://localhost:5173` in a real browser. |
| `npm run dev:app` | Backend + Vite + Electron window with hot-reload + DevTools. |
| `npm run dmg` | Build `.dmg` for Mac (alias `dist:mac`). |
| `npm run dist:win` / `dist:linux` | NSIS `.exe` (x64) / AppImage (x64, experimental). |
| `npm run dev:backend` / `dev:frontend` / `dev:electron` | Single-service variants. `dev:backend` exports `ECO_FIREBASE_PROJECT_ID=aditum-eco`. |
| `npm run typecheck` | TS for both workspaces. |
| `npm run check:i18n` / `check:i18n:report` | i18n enforcement (strict / report-only). |
| `npm run test:security` | Backend security test suite. |
| `npm run bootstrap:admin <email>` | One-time: promote a Firebase user to admin (`scripts/bootstrap-admin.mjs`, needs `GOOGLE_APPLICATION_CREDENTIALS` / service-account). Writes `users/<uid>.role=admin` in Firestore. |
| `npm run test:rules` | Firestore Security Rules tests against the emulator (`scripts/firestore-rules.test.mjs`). |

All dev scripts hardcode `ECO_PORT=7050` / `ECO_BACKEND_PORT=7050` — do not export manually.

### `frontend/.env.local`

```
VITE_ECO_BACKEND=
VITE_ECO_TOKEN=<optional, copy of ~/.eco/token>
# Firebase web config (Auth + Firestore). PUBLIC, not a secret — real security is firestore.rules.
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

`VITE_ECO_BACKEND` must be **empty** so calls go through the Vite proxy. An absolute URL forces cross-origin → fragile with CORS. In Electron this env is ignored (`window.electronAPI.getConfig()` returns the right URL via IPC). The `VITE_FIREBASE_*` block is read by `frontend/src/lib/firebase.ts:readConfig()`; if `apiKey`/`projectId`/`appId` are missing, `firebaseConfigured()` returns false and login can't proceed.

### Versions required

- **Node 20.19+** (`nvm use 20.20.2`; Vite 8 requires `^20.19 || >=22.12`). The packaged app runs the backend on Electron's own Node (24.x in Electron 44), so `@types/node` tracks 24.
- **`claude` CLI** from `@anthropic-ai/claude-code`, authenticated.
- **Swift 5+** (Xcode CLT) if rebuilding the native CLI.
- **git** (worktrees, branches).
- **A Firebase project** (Auth email/password + Firestore). Default project id `aditum-eco` (`.firebaserc`). Emulators in `firebase.json` (auth `:9099`, firestore `:8085`) for `npm run test:rules`.

### Backend env vars

| Var | Default | Purpose |
|---|---|---|
| `ECO_WORKSPACES` | (none) | Allowed workspaces (CSV). Also editable from Settings. |
| `ECO_HOST` | `127.0.0.1` | Bind interface — do not change. |
| `ECO_PORT` | `7000` (overridden: 7050 dev, 7100 packaged) | HTTP/WS port. |
| `ECO_ALLOWED_ORIGINS` | (defaults + auto-include own origin) | WS origin whitelist. |
| `ECO_MAX_CONNS` | `64` | Max open connections **per WS server** (`/ws` and `/ws/pty` count separately). Shared by every terminal of every bubble, solo windows, the phone and the ephemeral `pty-bridge` sockets. When full, the upgrade is rejected with 503 — which the browser only sees as close code 1006, so the client keeps retrying. Was 12; see §6 "Liveness". |
| `ECO_FIREBASE_PROJECT_ID` | (none; dev script sets `aditum-eco`) | Firebase project id used to verify ID tokens (`firebase-auth.ts`; falls back to `FIREBASE_PROJECT_ID`/`GCLOUD_PROJECT`). Without it, `verifyFirebaseIdToken` returns null → every request 401s. |
| `ECO_PTY_AUTOCLAUDE` | `1` | Auto-launch the agent CLI (`claude`/`codex`) in each new PTY. `0` disables it for every agent. |
| `CLAUDE_CLI_PATH` | resolved (see §E) | Claude binary path override. |
| `CODEX_CLI_PATH` | resolved (see §E) | Codex binary path override. Codex is optional — if absent, the Codex terminal tab shows an install notice. |
| `CODEX_HOME` | `~/.codex` | Read (not set) by Eco to locate `auth.json` when probing Codex login. |
| `ECO_DEVTOOLS` | (empty) | `1` to auto-open Electron DevTools. |
| `ECO_FRONTEND_DIST` | (empty) | Path to `frontend/dist` — when set and existing, the backend serves the static frontend (`index.html` = `Cache-Control: no-cache`, hashed assets = immutable) + SPA fallback. Packaged .app and server mode. |
| `ECO_EXTRA_HOSTS` | (empty) | CSV of extra hostnames accepted by the host check (`config.hostAllowed`, HTTP + both WS). Server mode sets the `.ts.net` name here. |
| `ECO_PUBLIC_HOST` | (empty) | Public tailnet hostname (`<machine>.ts.net`). When set, dev-server URLs become `https://<host>:<port>` and each port is exposed via `tailscale serve`. |
| `ECO_TAILSCALE_BIN` | auto | Tailscale CLI path override. macOS bundles it at `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (not in PATH); the backend auto-detects. |

### Remote access from the desktop app (the normal path)

Settings → Integraciones → **"Publicar Eco en la tailnet"** (admin-only toggle). When on, the app's OWN backend — the same one already serving the static frontend — is published at `https://<machine>.ts.net`. **One backend, two ingresses**: Electron locally and the tailnet remotely. This replaces having to run `serve:web` in a terminal.

- **Default is OFF.** `~/.eco/tailnet.json` (`{enabled}`); absent file → `{enabled:false}`, and `restoreTailnet()` early-returns.
- **Persists across launches.** `restoreTailnet(config.port)` runs from the `server.listen` callback in `index.ts`, so if the toggle was left on the app republishes itself with no user action. Only a backend that serves the frontend does it (`servesFrontend`, i.e. `ECO_FRONTEND_DIST` exists): a dev backend (`npm run web` / `dev:app`, 7050) used to re-point `:443` at itself on every tsx-watch restart, and the remote client got the `http.client_header_required` JSON instead of the page until the toggle was cycled.
- `backend/src/tailnet.ts` — store + `startTailnet`/`stopTailnet`/`restoreTailnet`/`tailnetStatus`. `backend/src/tailscale.ts` — `servePublic(targetPort)` (`--https=443 → 127.0.0.1:<port>`, note the public and target ports DIFFER, unlike the dev-server `serveOn`), `servePublicOff`, `tailnetHostname()`.
- Endpoints `GET/POST /config/tailnet` (`requireAdmin` — it's a host resource, like Folders). Hook `frontend/src/hooks/useTailnet.ts`, UI `Settings.tsx:TailnetCard`.
- **`startTailnet` mutates `config.extraHosts` / `allowedOrigins` / `publicHost` at runtime.** Those are plain data properties on the `config` object literal, and they're the same fields `ECO_EXTRA_HOSTS`/`ECO_ALLOWED_ORIGINS`/`ECO_PUBLIC_HOST` fill in server mode. Without mutating them the host check rejects every remote request before it ever looks at the token. Setting `publicHost` also switches dev-server previews to tailnet URLs (`urlFor`/`syncServe`).
- **The `:443` mapping is NOT removed when the app quits** — only when the toggle is turned off. Tailscale Serve config is persistent, so leaving it avoids re-provisioning the TLS cert on every launch. The cost is a 502 for remote clients while Eco is closed, which is the honest answer anyway.
- **Conflicts with `npm run serve:web`**: both want `:443`, pointing at different ports (7100 vs 7200). Last one wins. Use one or the other, not both.
- Only meaningful in the packaged app, which sets `ECO_FRONTEND_DIST`. In `npm run dev:app` the backend serves no static frontend, so a remote client reaches the API but gets no HTML — use `serve:web` for remote testing during development.

### Server mode (remote web via Tailscale)

> Still the path for **development** (it builds + serves `frontend/dist` from a standalone backend). For everyday remote use from the installed app, prefer the toggle above.

`npm run serve:web` (script `scripts/eco-server.mjs`) runs Eco as a web server for the fase-0 thin-client experiment: backend on `127.0.0.1:7200` serving the built frontend, exposed to the tailnet as `https://<machine>.ts.net` via `tailscale serve` (HTTPS = secure context → mic/Web Speech work in remote Chrome). The script derives the hostname from `tailscale status --json`, builds missing dists (`--rebuild` to force), sets `ECO_ALLOWED_ORIGINS`/`ECO_EXTRA_HOSTS`, and prints the share URL. The backend keeps binding 127.0.0.1 — Tailscale Serve is the only ingress.

Remote auth: a remote browser logs in with **Firebase Auth** (email/password) like any client; the Firebase ID token is sent as Bearer/WS subprotocol and the local backend (behind Tailscale Serve) verifies it. The legacy ConnectView/`eco.token` bearer + PIN flow is inert. (Historical note: the old single-tenant fase-0 server used a shared `~/.eco/token` + PIN.)

#### Dev-server previews over the tailnet

The hard part of the whole feature, after many iterations. The final model, in `dev-server.ts` + `backend/src/tailscale.ts`:

- **`urlFor(port)`**: in server mode returns `https://<publicHost>:<port>`, else `http://127.0.0.1:<port>`.
- **Dev servers bind 127.0.0.1** in server mode (`HOST=127.0.0.1` env; Spring also gets `-Dserver.address=127.0.0.1`). This is the load-bearing detail: if a server binds `0.0.0.0` it grabs `100.x:<port>` (the tailnet IP) and `tailscale serve` can't use that port → `EADDRINUSE`.
- **`syncServe(s)`** (called from `broadcastStatus`, tracked by `servedPorts` + `proxies`) starts a local proxy (`dev-proxy.ts`) and runs `tailscale serve --bg --https=<port> https+insecure://127.0.0.1:<proxyPort>` → the dev server is reachable at `https://<host>:<port>` (HTTPS, so the HTTPS BrowserPanel embeds it without mixed-content). Cleaned on stop/forget (`unserve`: `serveOff` + close the proxy). The tailscale calls are async/non-blocking with a 30 s timeout. If the proxy fails to start, it falls back to pointing Tailscale straight at the dev server (`http://127.0.0.1:<port>`). `restoreSessions` runs at module load, before the tailnet toggle resolves `publicHost`, so `startTailnet`/`stopTailnet` call `resyncPublicExposure()` to re-derive the URL and the exposure of every live (re-adopted) dev server.
- **Why the proxy (`backend/src/dev-proxy.ts`)**: pointed at `http://`, `tailscale serve` opens a NEW TCP connection to the backend per in-flight request (its Go `Transport` keeps 2 idle conns per host). Aditum's `gulp serve` index has ~1470 `<script>` tags → ~250 simultaneous connects, and macOS RSTs everything past the `listen()` backlog (`kern.ipc.somaxconn` = 128; the `netstat -s` "listen queue overflow" counter stays at 0, don't trust it) → random 502s and `$injector:unpr`, worse on reload. Pointed at `https+insecure://`, Tailscale negotiates h2 via ALPN and multiplexes everything over ONE connection; the proxy (`http2.createSecureServer`, `allowHTTP1`) forwards to the dev server with an `http.Agent` capped at 32 keep-alive sockets. Measured with a fake 1470-script server: direct mapping 1316/1470 × 502; via the proxy 0 × 502 in 8 bursts, 1 Tailscale→proxy connection, ≤ ~32 to the dev server. WebSockets (BrowserSync, Spring's SockJS tracker) arrive as HTTP/1.1 (Go never uses h2 for an upgrade) and are tunneled raw in the `upgrade` handler. Headers pass through (`Host` from `:authority`, `X-Forwarded-*` from Tailscale, cookies, `Authorization`); hop-by-hop headers are stripped (illegal in h2 responses). Bodies are piped, not buffered. Upstream errors → 502 with a plain-text body + one throttled line in the dev server log. The cert is a self-signed EC P-256 built in DER by hand (no dependency, no `openssl` — Windows has none) at `~/.eco/dev-proxy-{cert,key}.pem`, 10 years, regenerated when unreadable, mismatched or < 30 days from expiry. Tailscale doesn't verify it but Go does parse it, so it must be valid X.509. Do NOT "simplify" back to `http://`: raising `somaxconn` needs root per machine, and `TS_DEBUG_SERVE_MAX_IDLE_CONNS_PER_HOST` needs root plus an unstable debug knob.
- **Spring `-Dserver.forward-headers-strategy=framework`**: without it the app sees the proxied request as HTTP and 302-downgrades its redirects → `ERR_TOO_MANY_REDIRECTS`. With it, Spring honors `X-Forwarded-Proto`.
- **`SmartBrowserView` mixed-content fallback**: if a dev URL is `http://` and the app is HTTPS (a server that insists on binding `0.0.0.0`, e.g. JHipster's gulp/browser-sync which ignores `HOST`), the iframe is blocked by the browser → it renders an "Abrir en pestaña nueva" overlay instead (top-level nav is not mixed-content).

> **Known limit**: gulp/browser-sync ignores `HOST=127.0.0.1` and binds `0.0.0.0`, so it can't be exposed via `tailscale serve` (port conflict). For JHipster that's fine — the Spring backend serves the built frontend from `src/main/webapp` at `/`, so previewing the **backend** shows the whole app (sans gulp live-reload). Not worth the complexity to make gulp work remotely.

Accepted caveats (fase 0, NOT multi-tenant): single shared identity (token + PIN del dueño); **the token alone already grants API access** (`POST /auth/session` mints a session from the bearer without PIN — the PIN gate is UI-level for remote clients); bubbles live in each browser's localStorage (remote client has its OWN list); `/bubbles/sync` is last-writer-wins across clients; first load of a new dev port is slow (Tailscale provisions the HTTPS cert); `tailscale serve reset` clears stale mappings; never use Funnel for the app or dev servers (tailnet-only) — the only Funnel is the OAuth-gated MCP connector (Appendix C).

> The .app (7100), server mode (7200) and dev (7050) can now run in parallel: the dev-sessions state file is namespaced by backend port (`~/.eco/dev-sessions.<port>.json`), so each backend re-adopts only its own spawned processes and never clobbers the others (this used to leave orphan Spring Boot/gulp processes holding ports). The legacy `dev-sessions.json` is intentionally NOT migrated (a still-running old .app may hold it live); it dies out once every backend runs the namespaced build.

---

<a id="filemap"></a>
## 4. File map by feature

If you're touching X, the key files are:

### Dev server per agent
- `backend/src/dev-server.ts` — session manager, spawn/kill, persistence, `scheduleLogFlush`, `forgetSession`, `urlFor`/`syncServe` (server-mode tailnet exposure). Env injected per spawn: `HOST=127.0.0.1`, `-Dserver.port`/`-Dspring.devtools.restart.enabled=false` (always) + `-Dserver.address=127.0.0.1`/`-Dserver.forward-headers-strategy=framework` + Vite allowed-hosts (server mode only).
- `backend/src/tailscale.ts` — `serveOn`/`serveOff`/`tailscaleBin` (async, non-blocking `tailscale serve` wrappers). Only used in server mode.
- `backend/src/dev-proxy.ts` — `startDevProxy(port, log)`: h2 + TLS proxy in front of each dev server that Tailscale points at (fixes the 502s on pages with hundreds of files, see §3 "Dev-server previews over the tailnet"). Only used in server mode.
- `frontend/src/components/ServerPanel.tsx` — UI (single/dual, workspace presets, xterm logs, `eco:dev_log` listener)
- `frontend/src/hooks/useDevPresets.ts` — global presets
- `frontend/src/hooks/useWorkspaceServerDefaults.ts` — per-workspace presets
- `backend/src/index.ts` `/dev/{start,stop,restart,status,logs,active}`, `/bubble/close`, `/pty/kill`

### Server mode (remote web)
- `scripts/eco-server.mjs` — `npm run serve:web` launcher (derives `.ts.net` host, builds dists, `tailscale serve --https=443`, sets env). See §3.
- `backend/src/config.ts:hostAllowed` — shared host check (replaces the 3 hardcoded copies in `index.ts`/`ws-server.ts`/`pty-server.ts`); `extraHosts`, `publicHost`.
- `backend/src/index.ts` — static serving with split cache headers (`index.html` no-cache, hashed assets immutable); `POST /bubble/send`.
- `frontend/src/screens/AuthScreen.tsx:ConnectView` + `frontend/src/lib/eco-config.ts:readStoredToken/writeStoredToken` (key `eco.token`) + `useAuth` `needs_token` state.

### Bubble detail layout (split view)
- `frontend/src/hooks/useSplitPanels.ts` — up to TWO panels open at once per bubble (`open[0]` = left/top, `ratio` = its share, clamped 0.2–0.8). A tab click selects that panel (replaces the single one, or the second when split). The open tab carries a split icon: clicking it compresses the tab to its icon (`splitPicking`, in memory, Esc cancels) and the next tab picked opens beside it (`splitWith`); with two open, both tabs fuse into one pill (`.eco-tabgroup`: anchor tab with the padlock | second panel's icon). Unlocked, clicking either half keeps only that panel (`only`) and picking another tab replaces the second panel, keeping the anchor. Locked (`group` in the state, `setLocked`), the pair stays in the bar as ONE tab while another panel is shown (`.eco-tabgroup.is-off`) and clicking it reopens both (`showGroup`); only one group at a time. Portrait phones get one panel; phone landscape (~800px) allows the split (`allowSplit = !isPhone || compact`). Orientation is a module store shared by every mounted `AgentDetail`.
- `frontend/src/screens/AgentDetail.tsx` — one 48px header row (title, state, categories, path) + tab row (split icon on the open tab, swap and orientation buttons at the right). **The panel slots are siblings in a FIXED DOM order and are placed with CSS `order`** (`slotStyle`): moving a `<webview>`/iframe node in the DOM reloads it, so swapping sides must never reorder the JSX. While the divider is dragged an overlay covers the panels, because an iframe/webview under the cursor swallows pointer events.
- Inside the detail (non-phone) the 64px left rail is not rendered (`App.tsx:hideRail`, `BubbleDock railWidth={0}`); the header's first button is the home icon (`onBack` → Dashboard; in the solo window it stays a back arrow). Other screens keep the rail.

### Categories (multi)
- `frontend/src/hooks/useCategories.ts` — store + subscribers for `eco.categories` (id, name, color). Read sync via `getCategoryById`.
- Bubble field is `categoryIds: string[]` (was single `categoryId` — auto-migrated in `useBubbles.loadStored`). Setter: `toggleBubbleCategory(id, catId)` (add/remove; `undefined` clears all).
- **A category is archived, not deleted** (`archived` / `archivedAt` on the category; Settings → Apariencia shows an archive button with a confirm when it has agents). `categoryOps().archive` (registered by `App.tsx`, like `groupOps`) marks the category first and then archives every unarchived agent that carries it; `restore` unarchives the category and only the agents archived with it (`archivedWithCategory`: `bubble.archivedAt >= category.archivedAt`), so agents archived long before stay archived. `useCategories().categories`, `getCategories()` and `getCategoryById` only return the ones in use, which is why an archived category disappears from pickers, kanban, focus, the graph and the MCP snapshot without each consumer filtering. `ArchivedScreen` shows one card per archived category (also when empty) with "restore category"; an empty one can be deleted there. An agent in an archived group is listed under its group, not its category.
- Chips: header in `AgentDetail.tsx`, cards in `Dashboard.tsx`. Dots: ring on the dock icon (`BubbleDock.tsx`, conic-gradient arcs), and on the node border in the graph (`Dashboard.tsx`, first category tints the node).

### Groups (agents working on the same thing)
- `frontend/src/hooks/useBubbleGroups.ts` — store + subscribers (`eco.groups` cache; `{id, name, archived?}`, no per-group color: a group is marked by its own icon, `IconGroup`, always drawn in the single token `--group`). A bubble belongs to at most ONE group (`bubble.groupId`), unlike categories (labels, many). Also holds the `GroupOps` registry (`assign` / `archive` / `restore` / `dissolve`) that `App.tsx` fills in, so sidebar, dashboard, detail, archived and settings call it without prop drilling.
- **Storage**: Firestore doc `categories/groups_<uid>` (key `groups` in `lib/user-sync.ts`). It lives in the `categories` collection on purpose: its rule is owner-based with a free doc id, so no rules deploy was needed. `categories` and `groups` are listened to with one owner query, because a direct listener on a doc that does not exist yet dies with permission-denied.
- `frontend/src/components/GroupUi.tsx` — `GroupMenuSection` (pick / create / clear, used by the three agent menus), `GroupChip`, `GroupOptionsMenu` (rename, archive all, delete).
- **Where it shows**: `hooks/useAgentGroups.ts:groupByWorkspace` keeps one section per project and, inside it, `subgroups` (the agents of each group, together and first) plus `loose`; the sidebar (full + mini) and the Dashboard grid draw each subgroup as a borderless tray with a different surface tone (`.eco-groupsec` = `--card` in the sidebar, `.eco-groupsec--grid` and `.eco-tilesub` = `--bg`); the dock clusters by group (`BubbleDock.tsx:wsGroups`); kanban keeps group members adjacent (`sortByGroup`) with a chip; the graph hangs each group from its project and the group's agents from the group (see "Groups in the graph" below); `ArchivedScreen` shows one card per group with "restore group".
- **Groups in the graph** (`AgentGraph/`): eco → project → group → agents. `layout.ts:childrenOf` gives each group one slot in the middle of its project's fan (the side facing away from eco), `GROUP_OUT` further out than a loose agent; the group is a `ProjectNode` with `isGroup`, `parentKey` = its project and key `<projectKey>\u0001grp:<id>`, radius `GROUP_R` (41, between `PROJECT_R` 48 and `AGENT_R` 34; use `projectR(pr)`, never `PROJECT_R`, for a node that may be a group). `belongsTo(key, parent)` is how focus, fades, `projectBox` and the offset commits treat a project together with its groups. Groups do not count as projects. Colors (`palette.ts`): only the icon (`group`) and the project → group line (`edgeGroup`) are tinted; border, glow, breadcrumb and detail card stay neutral (`projectNodeColor` returns `textSecondary`). Double-click enters a group like a project; the detail card says "Grupo" (`graph.kind.group`). In exploration mode (`useGraphMotion.ts`) a group orbits eco rigidly with its project (`orbitAll`, edge `data-orbit-gedge`), and inside a project's 3D view the project's groups and their agents rotate around the project as one rigid body (`orbitSystem`); `commitOrbit` / `commitGlobe` store a group's offset relative to its project. Known gaps: the breadcrumb of a group skips its project, and the exploration → project/group handoff was never verified on screen (headless capture stalls on that transition, with or without groups).
- **Group position in the sidebar**: groups sit first in their project by default; dragging a group by its header onto a loose agent or another group of the same project moves it (`useSubgroupReorder`). `Group.blocks` is the list as drawn (groups and loose agents interleaved) and the sidebar (full + mini) renders from it; the Dashboard grid still draws groups first. A collapsed group shows a spinner while any of its agents is working. The sidebar search filters `blocks`/`subgroups`/`loose` through `filterGroups`.
- Archiving a group archives every member and keeps `groupId`; deleting a group only clears `groupId` on its members.
- Backend only mirrors it for the MCP: `bubbles-index.ts` (`groupsByUser`, `resolveGroup`, `waitForSnapshot`), synced in `POST /bubbles/sync` (`groups` + `groupId` per bubble).

### Bubble cleanup
- `backend/src/index.ts:closeBubbleResources(bubbleId)` — kills PTY + dev servers (all 3 roles) + `forgetSession` + `removeWorktree`
- `backend/src/index.ts` endpoints `POST /bubble/close` (semantic) and `POST /pty/kill` (alias)
- `backend/src/dev-server.ts:forgetSession(bubbleId)` — wipes Map entries + disk
- `frontend/src/hooks/useBubbles.ts:removeBubble` — fires `/bubble/close`, clears `eco.*.${bubbleId}` keys

### Browser per agent
- `frontend/src/components/BrowserPanel.tsx` — UI + DevTools + persisted zoom
- `frontend/src/components/SmartBrowserView.tsx` — `<webview>` (Electron) / `<iframe>` (web) wrapper
- `frontend/src/components/BrowserPanel/DeviceFrame.tsx` + `types.ts` (`deviceSpec`, `DEVICE_MODELS`, `DEVICE_COLORS`) + `ViewportMenu.tsx` — device emulation. Presets: desktop (fluid), iPhone family (`mobile`, the legacy key), iPad family (`tablet`, the legacy key), Android phone family (`android_gestures` / `android_buttons` = navigation mode), Android tablet family (`android_tablet_gestures` / `android_tablet_buttons`), custom. Tablets have lower bars (`TABLET_BARS`), no island/punch-hole (`cutout: 'none'`), their own user agents (iPad; Android without `Mobile`) and keep the status bar when rotated. Each family has a submenu with models (`tab.deviceModel`) and frame colors (`tab.frameColor`); an id from the other family falls back to the family default. Viewport sizes come from public viewport tables, not vendor specs. The device is drawn at its real CSS size (the page keeps its true viewport width) and scaled DOWN with `transform` to fit the panel (`useFitScale`, never above 1), so it follows the split divider. **The page fills the whole device screen**; the status bar and the nav bar (home indicator / gesture pill / 3 buttons) are transparent overlays with `pointer-events: none` — no safe area is reserved. `tab.rotated` swaps the sides and hides the status bar. The tree shape is identical for desktop and device, so switching presets never remounts the `<webview>`. **What the page sees** (Electron `<webview>` only; the web iframe cannot do either): phone presets carry a `userAgent` (iPhone WebView; Android WebView + the `SWVAndroid AditumEdgeToEdge` suffixes the Aditum Android app appends, which aditum-jh reads) and `safeArea` insets equal to the drawn bars. `SmartBrowserView` applies the UA with `webview.setUserAgent` + reload (only when it changes) and the insets through IPC `eco:webview-safe-area` → `webContents.debugger` `Emulation.setSafeAreaInsetsOverride` in `main.cjs` (no public API; verified on Electron 44: survives navigations and coexists with the webview's DevTools). The handler only accepts a webview whose `hostWebContents` is the sender. **In the browser (iframe)** the same emulation is done by the tailnet preview proxy (`backend/src/dev-emulation.ts`, called from `dev-proxy.ts`): it buffers GET 200 `text/html` and `text/css` (UTF-8, ≤ 8 MB; gzip/deflate/br decoded, sent back uncompressed without `etag`), rewrites every `env(safe-area-inset-X[, f])` to `var(--eco-safe-area-inset-X, env(safe-area-inset-X[, f]))` (undefined variable = the real value, so a real phone through the same proxy is unaffected) and injects `<script src="/__eco/emulation.js">` after `<head>` (same origin, passes a `'self'` CSP; partials without `<head>` get no script). The script reads `window.name` (`eco-emu:<json>`, set by `SmartBrowserView` as the iframe `name`), redefines `navigator.userAgent`/`platform`/`maxTouchPoints` and sets the variables; inset changes arrive by `postMessage` (`eco-emulation`), a UA change remounts the iframe (`key`). Everything else still streams through `pipe`. Not covered: the HTTP `User-Agent` header the server sees, `env()` built from JS, and previews that do not go through the proxy (local `http://127.0.0.1:<port>` without the tailnet toggle, arbitrary sites). **`nativeHints`** (both paths: `webview.executeJavaScript` on dom-ready / the injected script) reproduce what the Aditum Android app injects besides the UA (`aditum-android` `MainActivity.injectSafeAreaInsets`): class `ad-android-nav-buttons` on `<html>` in 3-button mode — aditum-jh's `device-safe-area.css` then paints its own glass veil behind the buttons, so Eco draws none — and `--aditum-safe-top`.

### Agent CLIs (Claude + Codex)
Cada burbuja tiene DOS terminales de agente: `main` (auto-arranca `claude`) y `codex` (auto-arranca `codex`), más los shells planos que agregue el user. El PTY es el único lugar donde corre Codex — el tab Chat (SDK), "Commit con IA" y el resumidor de Notes siguen siendo Claude-only.
- `backend/src/platform.ts` — `resolveCli(bin, envVar)` + `resolveClaudeCli()` / `resolveCodexCli()`; `EXTRA_PATH_DIRS` (bin dirs de Homebrew/npm-global, compartidos con `security.ts:augmentedPath`).
- `backend/src/pty-server.ts` — `AgentCli` (`claude|codex|none`), `LAUNCH_COMMAND`, `sanitizeAgent`, `ptyEnv` (inyecta `OPENAI_API_KEY` **solo** si `agent==='codex'`), `scheduleAgentLaunch`.
- `backend/src/codex-auth.ts` — `getCodexAuthStatus()` (cache 5 s), `invalidateCodexAuthCache()`, `openaiEnvOverrides()`. Login = `codex login status` (exit code **autoritativo**, cubre el keyring); `~/.codex/auth.json` solo como fallback cuando el binario no responde.
- `backend/src/claude-auth.ts` — el equivalente para Claude (Keychain / `~/.claude/.credentials.json`).
- `backend/src/api-key-store.ts` — parametrizado por `KeyProvider` (`anthropic` → `~/.eco/api-key`, `openai` → `~/.eco/openai-api-key`). Los exports viejos (`readApiKey`, …) son wrappers ligados a `anthropic`.
- `backend/src/index.ts` — `GET /config/{claude-auth,codex-auth}`, `GET/POST/DELETE /config/{api-key,openai-key}`.
- `frontend/src/hooks/useCliAuth.ts` — store módulo + subscribers por proveedor (la tab bar y Settings comparten cache).
- `frontend/src/hooks/useApiKey.ts` — `useApiKey(provider = 'anthropic')`.
- `frontend/src/components/RealTerminal.tsx` — prop `agent` → query param `agent=`.
- `frontend/src/screens/AgentDetail.tsx` — `TerminalTabs` (tabs Claude/Codex fijas + shells extra), **montaje perezoso** (sin él, abrir el tab Terminal spawnearía `codex` en cada burbuja) y `CodexPane` (aviso de instalación, sin PTY, si el CLI falta). Es lo único que renderiza el tab Terminal — las sub-tabs `Shell|Agente|Comandos` se removieron (ver §2).
- `frontend/src/screens/Settings.tsx` — `SectionAgents` + `AGENT_PROVIDERS` + `CliAuthStatusCard`/`ApiKeyEditor` parametrizadas.

### Auth (Firebase — ver Appendix D)
- `backend/src/firebase-auth.ts` — **verificación stateless del ID token** contra el JWKS de Google (`jose`, `createRemoteJWKSet`); valida issuer `securetoken.google.com/<pid>` + audience `<pid>`; devuelve `{uid, email}`. Project id de `ECO_FIREBASE_PROJECT_ID`.
- `backend/src/index.ts` (middleware ~280-320) — setea `req.ecoUser = {id: uid, role: 'member', username: email}` desde el Bearer (Firebase) o el token de máquina (MCP). `requireAdmin` = solo exige `req.ecoUser` (la autorización real es Firestore). `/auth/*` legacy inertes.
- `frontend/src/lib/firebase.ts` — cliente Firebase: `getEcoAuth`/`getDb` (Firestore con offline persistence), `currentIdToken` (Bearer + WS `eco.idtoken.<jwt>`), `createUserAsAdmin` (alta sin desloguear al admin, instancia secundaria in-memory), `firebaseConfigured`.
- `frontend/src/hooks/useAuth.ts` — login/signOut con Firebase Auth + estado de lock (`unlocked|locked|setup`).
- `frontend/src/lib/lock-pin.ts` + `frontend/src/screens/LockScreen.tsx` — PIN de **lock** local (SHA-256, salteado con uid) sobre una sesión Firebase viva; NO es auth de cuenta.
- `frontend/src/screens/AuthScreen.tsx` — login/reset (email/password). `frontend/src/components/AccountMenu.tsx` — avatar + lock + cerrar sesión.
- `firestore.rules` — **la frontera de autorización** (owner-based + rol admin en `users/{uid}.role`). Ver Appendix D.
- **Legacy/inerte (dormido):** `backend/src/{users-store,sessions,auth}.ts`, `request-context.ts`, `frontend/src/lib/auth-role.ts`. `auth.ts` sigue vivo solo para el **token de máquina** (`~/.eco/token`) de procesos MCP stdio.

### Multi-tenant: Firestore + workspace config + admin (ver Appendix D)
- `frontend/src/lib/firestore-model.ts` — tipos de los docs Firestore (`BubbleDoc`, `MessageDoc`, `NoteDoc`, `PrefsDoc`, …).
- `frontend/src/lib/user-sync.ts` — hidratación + sync a **Firestore** (bubbles+mensajes, categorías, notas, review, prefs). `ensureMigrated` sube el doc-store local (`GET /user/docs`) a Firestore **una sola vez**; después todo es Firestore.
- `frontend/src/screens/AdminScreen.tsx` + `hooks/useAdmin.ts` — consola admin **directo contra Firestore**: tabs Usuarios (crear vía `createUserAsAdmin`+doc, rol via `updateDoc users/{uid}.role`, disable via `users/{uid}.disabled`, reset via `sendPasswordResetEmail`), Actividad (lee `bubbles`), Bitácora (lee `auditLog`).
- `backend/src/workspace-config.ts` + `frontend/src/lib/workspace-config.ts` — config por workspace (admin define server+baseBranches). **Sigue local** vía `GET/POST /workspace-config` (no migrado a Firestore).
- **auditLog**: colección Firestore append-only (`firestore.rules`: owner crea, nadie edita/borra, admin lee). El backend `audit-log.ts` (`~/.eco/audit-log.jsonl`) es legacy.
- **Legacy/inerte:** `backend/src/user-docs.ts` (`/user/doc(s)`) + `ws-server.ts:broadcastToUser` (`doc_updated`/`doc_deleted`) — solo para la migración one-time.

### Workspaces + worktrees
- `backend/src/worktree-manager.ts` — create/remove/prune
- `backend/src/git-ops.ts` — branches, checkout, pull, commit-with-AI, **Cursor-style review** (`acceptFile`, `acceptHunk`, `revertHunk`, `discardFile`, `readFileContents`)
- `backend/src/file-diff.ts` — `/file/diff` with `vsIndex` param (working tree vs index | HEAD)
- `frontend/src/components/BranchPicker.tsx` — UI with dirty-changes dialog
- `frontend/src/components/CommitWithAI.tsx` — `claude -p` suggests → preview → commit (clears `review.clearAll()` on success)

### Cursor-style review (post-edit)
- `frontend/src/hooks/useReviewState.ts` — `Map<bubbleId, {[path]: acceptedAt: timestamp}>` persisted to localStorage. Auto-migrates old boolean format.
- `frontend/src/components/DiffViewer.tsx` — exports `DiffPane` (inline, no overlay) + `DiffViewer` (modal wrapper). Toolbar review + "New / All" toggle (`vsIndex` true/false) + per-hunk buttons.
- `frontend/src/components/GitPanel/ChangesView.tsx` — file list with amber/green dots driven by `git status --porcelain` (`unstaged` field), pending banner with "Accept all", inline expandable diff per file. Includes `CommitWithAI`.
- `frontend/src/hooks/useGitChanges.ts` — global cache per (workspace, bubbleId) that survives unmount; snapshot + background revalidate. Polling 4 s + listens to `eco:git_refresh`.
- Setting: `eco.agent.review_mode` (default OFF, opt-in in Settings → General).
- Endpoints: `POST /file/{accept,accept-hunk,revert-hunk,discard,contents}`.

### Git tab (GitHub Desktop-style layout)
- `frontend/src/components/GitPanel/GitPanel.tsx` — tab container. Vertical layout: `GitTopBar` → sub-nav (Changes | History | PRs) → `OpInProgressBanner` → content. Active sub-tab persisted in `eco.git.subtab.<bubbleId>` (default `changes`); auto-migrates legacy `branches` → `changes`.
- `frontend/src/components/GitPanel/GitTopBar.tsx` — top bar. Three blocks: (1) **Branch chip + dropdown** searchable with Local/Remote tabs; (2) **Sync button** (`Publish`/`Push`/`Pull`/`Sync`/`Fetch` depending on state); (3) **"⋯" menu** with Merge, Rename, View PRs, Use branch name as agent name.
- `frontend/src/components/GitPanel/ChangesView.tsx` — master/detail: compact file list left (~300 px) + sticky `CommitWithAI` at bottom; persistent diff right.
- `frontend/src/components/GitPanel/HistoryView.tsx` + `CommitDetailPanel.tsx` — paginated log + per-commit Cherry-pick / Revert / Reset (hard requires typing `HARD RESET`) / Copy SHA.
- `frontend/src/components/GitPanel/PRsView.tsx` — `PullRequestsList` in wide layout.
- `frontend/src/components/GitPanel/OpInProgressBanner.tsx` — detects cherry-pick/merge/revert via `useGitOpStatus`; Continue/Abort/"Resolve in Changes".
- `frontend/src/components/GitMiniDock.tsx` — compact right-sidebar shortcut in non-Git tabs: branch chip + ahead/behind + quick commit + push + `CurrentPrBanner`.
- `frontend/src/hooks/useCurrentPr.ts` — shared store for the current branch's PR (`GET /git/pr/current`), one fetch per (workspace, bubble) for `GitMiniDock` + `CurrentPrBanner`. The PR almost always changes from the agent's terminal (`gh pr create`/`merge`), which emits no `eco:git_refresh`, so the store also refetches when the PTY goes idle (`eco:pty_busy_change` busy:false, min 10 s between idle-triggered fetches because the signal fires on every 1.5 s pause), on `visibilitychange`, every 60 s while visible, and 1.5 s after each `eco:git_refresh` (GitHub propagation after a merge). Keeps the last known value on error; cache survives unmount.
- `frontend/src/components/GitBusyToast.tsx` — floating toast for in-flight git ops; listens to `eco:git_busy { bubbleId, busy, kind, label }`; clears on matching `kind` end.
- Hooks: `useGitLog`, `useGitOpStatus` (with `peekOpStatus` sync getter for Dashboard), `useBranches`.
- Backend: `backend/src/git-history.ts` (log/show), `git-ops-advanced.ts` (cherry-pick/merge/revert/reset/abort/continue/opStatus). Endpoints: `GET /git/{log,show,op-status}`, `POST /git/{cherry-pick,merge,revert,reset,abort,continue}`.
- Validation: SHA via hex 4–40; branch/tag name without shell metacharacters. Reset hard pre-checks lost commits with `rev-list --count` → `code: 'reset.would_lose_commits'` if > 0, proceeds only with `force: true`.
- Op-in-progress detection: `git rev-parse --git-dir` resolves the real `.git` path (in worktrees it's a file, not a dir), then `existsSync(CHERRY_PICK_HEAD|MERGE_HEAD|REVERT_HEAD)`.

### FilesPanel
- `frontend/src/components/FilesPanel/{FilesPanel,FileEditor,FileTree,FileTreeNode,QuickOpen,GlobalSearch}.tsx`
- `frontend/src/components/FilesPanel/{cm-extensions,cm-theme,bracket-colors,lang-loader,file-icon}.ts(x)` — editor extensions, fixed IDE syntax palette, rainbow brackets, lazy lang packs, file-type icons.
- `backend/src/fs-{tree,search,paths}.ts` — `fs-search.ts` resolves the bundled ripgrep via `platform.ts:resolveRipgrepPath()` and supports `wholeWord` (`--word-regexp`).
- Tree virtualized with `@tanstack/react-virtual`; indent guides via `@replit/codemirror-indentation-markers`.
- Find usages (Cmd/Ctrl+click, Shift+F12) reuses Global Search with whole-word; scroll-to-path via `eco:files:reveal_path` (eco-bus). Editor: CodeMirror 6.

### NotesPanel
- `frontend/src/components/NotesPanel/{NotesPanel,NotesList,NoteEditor}.tsx`
- `backend/src/notes-summary.ts`

### Archiving
- `frontend/src/screens/ArchivedScreen.tsx`
- `frontend/src/hooks/useBubbles.ts` (archived/archivedAt flags)
- `backend/src/index.ts` `POST /bubble/archive`

### GitHub PAT
- `backend/src/github-credentials-store.ts` (`~/.eco/github.json` chmod 600)
- `backend/src/github-runtime.ts` (env injection)
- `frontend/src/hooks/useGithubCredentials.ts`
- `backend/src/index.ts` `GET/POST/DELETE /config/github`

### WebSocket de estado (`/ws`)
El Claude Agent SDK se removió con el tab de Conversación (§2). `/ws` quedó como canal **solo server → cliente**: PTY, dev servers, sync cross-device y `client_action`.
- `backend/src/ws-server.ts` — `/ws` con snapshot providers, `broadcastServerMessage`/`broadcastToUser`/`broadcastClientAction`. Sin `ws.on('message')`.
- `backend/src/protocol.ts` — `ServerMessage` + `ClientAction` (que vive acá desde que murió `agent-tools.ts`).
- `frontend/src/hooks/useEcoSocket.ts` — cliente WS con reconnect backoff. No expone `send`/`interrupt`.
- `@anthropic-ai/claude-agent-sdk` ya NO es dependencia: el ripgrep de la búsqueda global viene de `@vscode/ripgrep` (`platform.ts:resolveRipgrepPath()`).

### PTY (real terminal)
- `backend/src/pty-server.ts` — `/ws/pty`, persistent sessions with 128 KB replay
- **Auto-resume**: a fresh `main` PTY launches `claude --continue || claude` instead of `claude` when the bubble's own worktree already has a Claude transcript with a real turn (`pty-server.ts:shouldResumeClaude`), so reopening a bubble after an Eco restart lands in the previous conversation. Only in `~/.eco/worktrees/<bubbleId>`: a shared cwd (workspace without git) could resume another bubble's conversation. The `|| claude` matters: the transcript check can say yes while the CLI still answers "No conversation found to continue" and exits non-zero, which used to leave a bare shell. Skipped when the shell is PowerShell (no `||` in 5.x). Codex and plain shells are unaffected.
- `frontend/src/components/RealTerminal.tsx` — xterm.js wired
- `frontend/src/lib/terminal-theme.ts` — `buildXtermTheme`/`terminalBg`/`terminalFg`: **manda el tema del CLI que vive en la terminal, no el de Eco.** Claude Code no pinta el fondo ni manda OSC 10/11; su `/theme` (`dark`/`light*`/`custom:…`) asume que el host ya es de ese tono. La terminal de Claude toma el tono del tema de Claude: si coincide con el modo de Eco usa `bg0`/`text0` del tema de Eco, si no un neutro del tono correcto (`#0c0e14` / `#f5f5f7`); un `overrides.background` del tema custom gana. Codex, shells planos, logs del Server, el aviso de Codex y la vista previa de Settings siguen a Eco. Paleta ANSI distinta para claro y oscuro. No volver a hardcodear el fondo.
- `backend/src/claude-theme.ts` — lee `$CLAUDE_CONFIG_DIR/settings.json → theme` (custom → `themes/<id>.json` del config dir o del marketplace/caché del plugin: `base` + `overrides.background`), `watchFile` cada 2 s (el CLI reescribe con rename; `fs.watch` lo pierde en macOS) y empuja `{type:'claude_theme'}` por `/ws` (+ snapshot al conectar). `GET /config/claude-theme`. Frontend: `hooks/useClaudeTheme.ts` (store de módulo; `useEcoSocket` llama `setClaudeTheme`).
- **Apariencia → tema de Claude a juego**: `frontend/src/design/claude-theme-map.ts` mapea cada apariencia de Eco a un tema de la galería ccthemes (`/theme-gallery`, p.ej. Miel → driftwood, Grafito → graphite, Claro → github-light). `hooks/useClaudeThemeSync.ts` (montado en `App.tsx:Shell`) hace `POST /config/claude-theme {theme, fallback}` al cambiar `effectiveMode` (incluye el flip de macOS en modo Sistema); el backend (`applyClaudeTheme`, `requireAdmin`) resuelve `custom:<id>` / `custom:theme-gallery:<id>` / built-in `dark|light` si no está instalado, reescribe solo la clave `theme` de settings.json y emite `claude_theme` al instante. Toggle en Settings → Apariencia → Terminal (`eco.claude.theme_sync`). **El CLI lee `theme` solo al arrancar** (verificado en 2.1.312 con un pty: cambiar `settings.json` o el JSON del tema con una sesión abierta no repinta nada, y `/theme <nombre>` ignora el argumento y abre el picker). Para las sesiones ya abiertas, `pty-server.ts` **maneja el picker por el PTY** (`setWantedClaudeTheme` → `syncClaudeSessionsTheme` → `applyThemeViaPicker`): tipea `/theme` + Enter, lee en pantalla la fila marcada, se mueve con flechas hasta la fila del tema (`claude-theme.ts:claudeThemePickerRows`: 6 built-in + `<config>/themes/*.json` por nombre; el bloque de plugins "from theme-gallery" va después y no se modela, ahí se sube de sobra al tope y se baja) y recién con la fila verificada manda Enter; si no cuadra, Esc. **Una tecla por write cada 70 ms**: una ráfaga dispara en el CLI "Scroll wheel is sending arrow keys" y pierde teclas. Solo toca sesiones quietas: sin output ni tecleo en los últimos 2–3 s, transcript en `end_turn`/sin turno (un Enter en un diálogo de permiso lo confirmaría) y **prompt vacío en pantalla** — leído con `pty-screen.ts` (`@xterm/headless` reconstruye la pantalla desde el ring buffer; las TUIs redibujan solo las celdas que cambian, así que regex sobre el buffer crudo mentía). Lo que no está quieto se reintenta al pasar a idle y cada 15 s; tras 2 intentos fallidos se da por aplicado. `ECO_THEME_DEBUG=1` loguea cada pasada. Los `/theme` locales quedan en el transcript como `user` con `<command-name>` sin texto: `claude-transcript.ts:isLocalCommandEntry` los excluye del `turnState` (antes dejaban la sesión en `user_prompted` para siempre). Los 48 temas de la galería van **embebidos** (`backend/src/claude-themes-data.ts`, definiciones; `frontend/src/design/claude-theme-catalog.ts`, id/nombre/tono — ambos GENERADOS por `node scripts/sync-claude-themes.mjs`, MIT ccthemes): `ensureThemeInstalled` copia el elegido a `<config>/themes/<id>.json` si falta (nunca pisa un archivo existente), así funciona sin el plugin. **Elección por usuario**: bajo cada apariencia en Settings → Apariencia hay un selector visual (`components/ClaudeThemePicker.tsx`: tarjeta compacta del tema elegido → modal con tarjetas al estilo de la galería, solo las del mismo tono que la apariencia; los colores de la tarjeta salen de `preview` en el catálogo generado) con el recomendado marcado; la elección se guarda en `prefs.claudeThemes[<apariencia>] = <id>` (Firestore, `lib/prefs-sync.ts`; sin entrada = recomendado) y `claudeThemeFor(mode)` la resuelve. Cambiar el select de la apariencia activa aplica al instante (el hook también escucha `subscribePrefs`). Lo usan `RealTerminal`, el visor de logs del `ServerPanel`, el aviso de Codex y la vista previa de Settings. No volver a hardcodear `#0c0e14`.

### Apple Watch
- `watch/` — app nativa de watchOS (SwiftUI, solo reloj). Ver `watch/README.md` (flujo, compilación, `-EcoDemo`).
- `backend/src/index.ts` `GET /watch/summary` — resumen por usuario (estado real como `get_bubble`, último mensaje recortado, último mensaje completo (`reply`, también mientras trabaja) y el anterior (`prev`), leídos del transcript con cache por archivo + mtime y, sin PTY, desde el worktree propio, grupos, `tone` = color del proyecto con el mismo hash que `AgentGraph/palette.ts:projectColor`), cap 80 agentes.
- `frontend/src/lib/watch-prefs.ts` — interruptores por dispositivo `eco.watch.publish` / `eco.watch.commands` (Settings → General). **Solo macOS** (`watchBridgeSupported` → `lib/platform.ts:isMacHost`): en Windows la opción no aparece y los hooks no hacen nada. La oreja de la burbuja (`ListenReplyButton`) no usa `isMacHost` (es la plataforma del cliente: la escondería en un iPhone que entra a la Mac) sino `hooks/useWatchTts.ts:useTtsAvailable`, que pregunta al backend si tiene Piper; en Windows es siempre false. En el backend, `/watch/summary` y `/watch/tts` pasan por `macOnly` (404 `watch.unsupported` fuera de macOS) y `/config/watch-tts` devuelve `installed:false`.
- `frontend/src/hooks/useWatchPublisher.ts` — escribe el resumen en Firestore `watch/{uid}`. `hooks/useWatchRelay.ts` — tipea en el PTY los dictados de `watch/{uid}/commands` (solo agentes que esperan, pedidos < 1 min, auditados como `watch.send`).
- **Voz (Piper en la Mac)**: `backend/src/local-tts.ts` corre Piper (venv + voces `.onnx` en `~/.eco/piper`, se instala con `scripts/install-local-tts.sh`: México, Argentina, España) en un proceso de Python que queda vivo con las voces cargadas (se cierra tras 10 min sin uso) y pasa el WAV a AAC de 32 kbps con `afconvert` (`mime: audio/mp4`; la mitad que a 64 kbps, que es lo que importa porque el reloj baja cada tramo por el iPhone). Medido en un M5 Pro: frase ~60 ms, 2000 caracteres ~1,4 s. Endpoints: `GET /config/watch-tts` (requireAdmin, voces instaladas) y `POST /watch/tts` (un tramo → AAC base64; sin Piper → `tts.not_installed`). Lo consumen `hooks/useWatchSpeech.ts` (atiende `watch/{uid}/speech/{id}` en fila, parte en frases, escribe `parts/{n}`; va con el interruptor de publicar), `lib/watch-audio-prefetch.ts` (pregenera el audio de cada respuesta nueva en `watch/{uid}/audio/{bubbleId}`, uno por agente, 24 h), `lib/reply-player.ts` (botón con la oreja en el encabezado de la burbuja, `components/ListenReplyButton.tsx`) y `components/WatchVoiceCard.tsx` (Ajustes → Integraciones); fila compartida con prioridad en `lib/watch-tts.ts`. Un mensaje se lee entero desde el principio hasta 20 000 caracteres (`WATCH_TTS_MAX_TEXT`, mismo tope en la regla de `speech`); se parte en tramos por frases (el primero ≤ 150 caracteres para que arranque a sonar enseguida, los demás ≤ 500) que suenan a medida que llegan; cada llamada a `/watch/tts` lleva uno. El reloj guarda en memoria el audio pregenerado solo si tiene ≤ 8 tramos (`preloadMaxParts`); uno más largo se baja al escuchar. El servidor TTS de una Raspberry de la tailnet que se usaba antes **se quitó** (~63 s 2000 caracteres contra ~1,4 s en la Mac). En el reloj, `Speaker.swift` reproduce los tramos en cola y cae a la voz del reloj si el primero no llega en 15 s. Reglas: `match /speech/{reqId}`, `match /audio/{bubbleId}` y sus `parts`.
- El reloj no tiene Tailscale: todo pasa por Firestore. Firebase en el reloj es REST (sin SDK).

### Obsidian
- `backend/src/obsidian.ts` — save-session, vault detection
- `backend/src/index.ts` `/integrations/obsidian/save-session`

### MCP Server (Claude Code)
- `mcp-server/` — paquete standalone que se bundlea en el .dmg (ver §C)
- `backend/src/mcp-config.ts` — resolve path + install/uninstall vía `claude mcp`
- `backend/src/browser-bridge.ts` + `browser-mirror.ts`, `electron/browser-{automation,input,mirror,page-lib}.cjs`, `mcp-server/src/browser-tools.ts`, `frontend/src/components/BrowserPanel/BrowserMirror.tsx` — tools `browser_*` y espejo para clientes remotos (ver Appendix C)
- `backend/src/claude-transcript.ts` — lector del transcript JSONL de Claude Code (estado del turno + conversación)
- `backend/src/strip-ansi.ts` — `stripAnsi` + `ptyTailToText` (cola legible del PTY)
- `backend/src/index.ts` `GET/POST/DELETE /config/mcp` + todos los endpoints `MCP_FREE` (ver Appendix C)
- `frontend/src/hooks/useMcpConfig.ts`
- `frontend/src/screens/Settings.tsx` `McpCard` (en `SectionIntegrations`)
- `electron/scripts/prepare-mcp.cjs` — build pre-empaquetado (tsc + prune dev deps)

### Dashboard
- `frontend/src/screens/Dashboard.tsx` — grid + kanban + graph views, satellite pulses. **Kanban = un tablero por categoría** (+ "Sin categoría"; un agente con varias categorías aparece en cada una; solo tableros con agentes). **Arrastre nativo HTML5**: una tarjeta soltada en otro tablero cambia la categoría de origen por la de destino (las demás quedan; en "Sin categoría" se le quitan todas) y mientras se arrastra aparecen también los tableros vacíos; el encabezado de un tablero se arrastra para reordenar las categorías (`useCategories().move`, el orden es el del array sincronizado a Firestore; "Sin categoría" fijo al final). En la vista admin "todos" solo se mueven las propias y las columnas no se reordenan. **Modo focus** (`FocusControl`, en la barra de vistas junto a los íconos grilla/kanban/grafo): selector múltiple de categorías que aplica a las **tres vistas**; deja solo los agentes con **alguna** de las elegidas (OR), persistido en `eco.dashboard.focus`. En kanban además oculta los tableros de las categorías no elegidas (salvo mientras se arrastra una tarjeta). También filtra el **dock** de abajo (`App.tsx:FloatingBubbleDock`); el estado es un store de módulo compartido (`hooks/useDashboardFocus.ts`). El rail "Agentes recientes" no se filtra. Con el focus activo el núcleo "eco" se **concentra** en las categorías elegidas (brillo interior teñido + anillos de su color que convergen hacia el centro, máx. 6) y **despacha trabajo**: pulsos del color de la categoría viajan núcleo → carpeta → agente por el camino de los enlaces (máx. 40 agentes). Todo acelera si algún agente está trabajando. Grid y kanban ordenan **última abierta arriba** (`lastOpenedFirst` por `bubble.lastOpenedAt`, que setea `focusBubble` al abrir el detalle o la ventana solo; fallback `updatedAt`). Se probó "activas primero" y se descartó. **Toggle admin "Mis agentes / Todos los usuarios"** (`eco.dashboard.scope`, solo admin): en modo "todos" las 3 vistas usan `teamBubbles` (de `useTeamBubbles`, `components/AdminGraph.tsx`) — grilla agrupada por dueño, kanban con badge de dueño, graph en `groupMode="owner"`; agentes ajenos read-only y clic inerte. Tarjetas ajenas usan `lastMsgPreview`+`categoryIds` (no tienen `messages`).
- `frontend/src/components/AdminGraph.tsx` — `useTeamBubbles(ownBubbles, userId, enabled)`: combina bubbles propias (reales) + ajenas sintetizadas de `/admin/overview` (poll 5 s), con `ownerNames`.

---

<a id="storage"></a>
## 5. Processes & storage

### Processes in the packaged .app

```
Eco.app (electron main, main.cjs)
 ├─ Eco Helper (GPU)
 ├─ Eco Helper (Renderer)        ← loads frontend/dist via http://127.0.0.1:7100/
 └─ Eco backend/dist/index.js    ← Node backend (Electron binary as Node via ELECTRON_RUN_AS_NODE=1)
     ├─ spawn claude  (one per agent, when there's a prompt)
     ├─ spawn zsh PTY (one per agent)
     └─ spawn dev-server bash (one or two per agent in dual mode)
```

Backend lives in `Resources/backend/dist/`. Frontend static bundle in `Resources/frontend/dist/`.

### Disk state (chmod 600)

> **El estado de la app NO vive en disco** — vive en **Firestore** (users/role, bubbles+messages, categories, notes, review, prefs, auditLog). El backend local solo persiste lo operativo/de cómputo + credenciales:

| Path | Contents |
|---|---|
| `~/.eco/token` | 32 B token de máquina (solo para procesos MCP stdio; ver Appendix C/D) |
| `~/.eco/users/<uid>/github.json` | GitHub PAT por usuario (indexado por uid de Firebase) |
| `~/.eco/workspace-config.json` | Config por workspace (admin): `{ [ws]: { server, baseBranches } }`. `server.env` = vars de entorno del workspace (cap 50 vars / 4000 chars, sin prefijo `ECO_`), inyectadas al spawn de cada dev server. |
| `~/.eco/api-key` | Optional Anthropic API key (global, compartida) |
| `~/.eco/openai-api-key` | Optional OpenAI API key (global, compartida). Inyectada como `OPENAI_API_KEY` **solo** en el PTY con `agent=codex`. |
| `~/.eco/dev-sessions.<port>.json` | `[{bubbleId, role, pgid, port, command, ...}]` — namespaced by backend port (7050/7100/7200) so parallel backends don't clobber each other. |
| `~/.eco/obsidian.json` | `{vaultPath, enabled}` |
| `~/.eco/mcp-public.json` | `{enabled, firebaseApiKey}` — toggle del conector público del MCP (la key web de Firebase es pública; la manda el frontend al activar). |
| `~/.eco/ts-mcp/` | Estado, socket, pid y log del `tailscaled` del nodo `eco-mcp` (conector público). Borrarlo obliga a autorizar el nodo de nuevo. |
| `~/.eco/mcp-oauth.json` | Clientes OAuth registrados + **SHA-256** de los access/refresh tokens del conector público (nunca el token en claro). "Revocar accesos" lo vacía. |
| `~/.eco/piper/` | `venv/` con `piper-tts` + `voices/*.onnx`: voz para leer respuestas (reloj y burbujas), generada en la Mac (`local-tts.ts`). Lo crea `scripts/install-local-tts.sh`. |
| `~/.eco/dev-proxy-cert.pem` + `dev-proxy-key.pem` | Self-signed cert of the tailnet preview proxy (`dev-proxy.ts`). Regenerated automatically; safe to delete. |
| `~/.eco/bubbles-index.json` | Snapshot por usuario de las bubbles (`byUser`) **+ categorías** (`categoriesByUser`), lo sube el frontend vía `POST /bubbles/sync`. Es lo único que el MCP server "ve" del estado (la autoridad sigue siendo Firestore). |
| `~/.eco/backup.json` | `{enabled, folder?, retention, lastBackup?, lastError?}` — config del auto-backup (cada 2h, retención 30) |
| `~/.eco/worktrees/<bubbleId>` | Per-agent git worktree |
| **legacy** `~/.eco/users/index.json` + `~/.eco/users/<id>/user.json` | Registro de usuarios local argon2id/BIP39 — **inerte** (solo fallback PIN / migración). |
| **legacy** `~/.eco/users/<id>/docs/<key>.json` | Doc-store local — **legacy**; la autoridad es Firestore. Solo se lee en la migración one-time (`ensureMigrated`). |
| **legacy** `~/.eco/audit-log.jsonl` (+ `.1.jsonl`) | Bitácora local append-only — **legacy**; la auditoría viva es la colección `auditLog` de Firestore (la lee el admin). |

**Firebase config (en el repo, no en `~/.eco`):** `firestore.rules` (autorización), `firestore.indexes.json` (índices compuestos: bubbles, categories, auditLog), `firebase.json` (emuladores), `.firebaserc` (project id `aditum-eco`).

### Frontend localStorage

All keys use prefix `eco.`. Maintain this prefix when adding new keys:

```
eco.lock.pin.<uid>                       ← hash SHA-256 del PIN de lock por usuario (lib/lock-pin.ts)
eco.lockedUser                           ← uid/email recordado por el lock screen (pide solo PIN)
eco.security.lockOnStart                 ← '0' = no pedir el PIN de lock al abrir/recargar (Settings → Seguridad; default pide). El lock manual y por inactividad siguen pidiéndolo.
eco.onboarded                            ← '1' once the wizard finished
# Firebase maneja la sesión (ID token en IndexedDB del SDK); NO hay eco.session/eco.token/eco.refresh.
eco.detail.tab.<bubbleId>                ← last active tab (terminal|git|browser|server|files|notes). Valores legacy ('chat', 'plan') caen al default 'terminal'.
eco.detail.split.<bubbleId>              ← split view of the detail: {open:[tab, tab?], ratio, group} (hooks/useSplitPanels.ts). Falls back to the legacy eco.detail.tab.<bubbleId>.
eco.detail.splitdir                      ← 'row' | 'column', split orientation, global
eco.git.subtab.<bubbleId>                ← Git sub-tab (changes|history|prs); legacy 'branches' auto-migrates to 'changes'.
eco.git.splitter.{changes,history}.<bubbleId>  ← left column width
eco.terminals.<bubbleId>                 ← extra terminals (no Claude) [{id,label}]
eco.terminals.active.<bubbleId>          ← last explicit agent selection on this device ('main' or 'codex'). On open, a working Codex takes precedence, then a working Claude. Automatic focus does not overwrite this key. Extra shells are remembered in memory only.
eco.settings.agent_provider              ← 'claude' | 'codex' — proveedor activo en Settings → Agentes & API
eco.browser.url.<bubbleId>               ← BrowserPanel URL
eco.browser.zoom                         ← embedded browser zoom (0.25..3), GLOBAL: the last one set applies to every browser opened afterwards (lib/browser-zoom.ts). The old per-bubble eco.browser.zoom.<bubbleId> is no longer read; removeBubble still clears it.
eco.dev.config_collapsed.<bubbleId>      ← '1' collapsed (default true)
eco.dev.min.<role>.<bubbleId>            ← '1' minimized in dual
eco.dev.logheight.<bubbleId>.<role>      ← log pane height in px
eco.dev.restartmode.<bubbleId>           ← 'both'|'frontend'|'backend' for global restart in dual
eco.dev.choice.<bubbleId>                ← {main?, frontend?, backend?}: the command line this bubble uses when the workspace offers several per role (hooks/useServerCommands.ts)
eco.dev.presets                          ← user-defined global presets
eco.dev.presets.hidden                   ← built-ins hidden by user
eco.remote.<bubbleId>                    ← slug if remote control active
eco.skills.favorites                     ← Skills favorites
eco.skills.fav_collapsed                 ← '1' if Skills favorites collapsed
eco.bubbles.v1                           ← bubble state CACHE (autoridad = Firestore `bubbles/*` + subcol `messages`); se reemplaza al loguear
eco.categories                           ← categories CACHE (autoridad = Firestore `categories/<uid>`)
eco.groups                               ← agent groups CACHE (autoridad = Firestore `categories/groups_<uid>`)
eco.sidebar.group_place                  ← where each group sits inside its project in the sidebar: {anchors: {groupId: next loose agent id | '__end__'}, order: [groupId]} (hooks/useAgentGroups.ts)
eco.graph.{spread_nodes,spread_ws,scale,ws_offsets,agent_offsets,fullscreen}  ← graph view tuning
eco.dashboard.focus                      ← Dashboard focus mode (grid, kanban, graph): category ids selected (JSON array; empty = off)
eco.files.openTabs.<bubbleId>            ← FilesPanel: open file tabs
eco.files.activeFile.<bubbleId>          ← active file
eco.files.expanded.<bubbleId>            ← expanded dirs
eco.files.splitter.<bubbleId>            ← tree/editor splitter
eco.notes.splitter.<bubbleId>            ← NotesPanel list/editor splitter
eco.notes.preview.<bubbleId>             ← preview mode toggle
eco.review.accepted.<bubbleId>           ← {[path]: acceptedAt timestamp}
eco.agent.review_mode                    ← '1' to enable Cursor-style review
eco.zoom.main / eco.zoom.solo.<bubbleId> ← UI zoom per window (lib/ui-zoom.ts: native webFrame zoom in Electron, CSS `zoom` on <html> in web/PWA)
eco.term.fontsize                        ← terminal font size, global (lib/terminal-prefs.ts; Settings → Apariencia + phone A−/A+ write the same store)
eco.term.fontfamily                      ← terminal typeface id, global (lib/terminal-prefs.ts)
eco.watch.publish / eco.watch.commands   ← '1' = publish agent state for the Apple Watch / accept dictation from it (lib/watch-prefs.ts; per device)
eco.claude.theme_sync                    ← '0' disables writing the matching ccthemes theme into ~/.claude/settings.json when the Eco appearance changes (hooks/useClaudeThemeSync.ts; default on)
```

### Self-origin allowlist

The backend auto-adds its own `http://127.0.0.1:<port>` and `http://localhost:<port>` to `allowedOrigins`. The packaged .app's renderer loads from the same origin as the backend, so CORS never engages.

### Memory caps

These were tuned in 2026-05-12/13 after observing renderer growth to 1–2 GB with 5 active bubbles. Do NOT loosen without a very strong reason — you'll re-introduce the leaks.

| Structure | Cap | File | Why |
|---|---|---|---|
| `bubble.messages` in localStorage | **100** msgs | `useBubbles.ts:persist` | Quota ~5–10 MB. Nada appendea mensajes desde que se removió el chat: el campo solo sobrevive para parsear docs viejos. |
| `toolCall.output` in localStorage | **10 KB** + marker | `useBubbles.ts:thinMessageForStorage` | A single Read tool can be megabytes. |
| `serverLogs` (BrowserPanel) | **200 KB** | `BrowserPanel.tsx:SERVER_LOGS_MAX` | Noisy frameworks generate MBs. |
| `devLog` (DevTools console) | **200** entries | `BrowserPanel.tsx:DEVLOG_MAX` | Grows infinite otherwise. |
| xterm `scrollback` (Server) | **10 000** lines | `ServerPanel.tsx:TerminalLogs` | xterm is the ONLY log buffer (no React string copy — the old `slot.logs` cap is gone). Raised from 1 500 (2026-06): big stack traces pushed the original error out before the user could read it. Memory only while the Server tab is mounted. |
| xterm `scrollback` (Shell) | **2 000** lines | `RealTerminal.tsx` | |
| `s.output` ring buffer | **1 MB** (`BUFFER_MAX`) | `dev-server.ts` | Replayed via `GET /dev/logs` on panel remount; **freed on stop**. NOT persisted to disk (`persistSessions` skips `output`). Raised from 64 KB (2026-06) so large errors survive a tab switch. |
| PTY ring buffer | **128 KB** (`RING_BUFFER_MAX`) | `pty-server.ts` | Replay on reconnect. |
| `globalPromptTimestamps` | **1000** | `ws-server.ts` | Defensive cap. |
| `RAW_MAX_SIZE` (file/raw) | **5 MB** | `index.ts` | Inline image preview / raw read. |
| `AUDIT_MAX_BYTES` (audit log) | **5 MB** | `audit-log.ts` | Bitácora append-only; al superarlo rota a `.1.jsonl` (una generación, sin historia infinita). |
| File diff bytes | **512 KB** | `file-diff.ts`, `git-history.ts` | UI can't render bigger diffs usefully. |
| FS tree entries per scan | **5000** | `fs-tree.ts:MAX_ENTRIES` | Lazy-loaded; cap protects huge repos. |
| `POST /bubbles/sync` bubbles per user | **5000** | `index.ts:BubblesSyncSchema` | Archived bubbles are in the payload too (the MCP lists/deletes/confirms against this snapshot). Was 500: a real user hit it exactly (478 archived) and every sync 400'd silently → `bubbles-index.json` frozen, new bubbles invisible to the MCP. A rejected sync is now logged (backend + browser console), recorded per user (`bubbles-index.ts:noteSyncFailure`) and surfaced by `GET /bubbles` (`syncError`) and in `bubble.not_found` messages. |
| Notes summarizer context | **30 msgs**, **2 KB**/msg, **60 KB** PTY | `notes-summary.ts` | Keep prompt under Claude limits. |
| Notes summarizer timeout | **90 s** | `notes-summary.ts` | Long enough for Sonnet, short enough to fail loud. |

**Cap-on-append pattern** — always slice on concat, never use a separate truncate effect (race conditions with setState):

```ts
setSlots((prev) => ({
  ...prev,
  [role]: { ...prev[role], logs: (prev[role].logs + e.chunk).slice(-LOGS_MAX) },
}));
```

**Pause animations when hidden**: `App.tsx` toggles `eco-hidden` class on `<body>` reacting to `visibilitychange`. CSS in `index.css` applies `animation-play-state: paused !important` to the whole tree. Don't add a second pause mechanism for new costly animations — rely on this global toggle. Exception: animations that should keep running while the user IS looking (file-upload spinner, etc.) don't need a pause carve-out — they only animate during foreground anyway.

**Cleanup at bubble close — what leaks if it breaks**:

If `removeBubble` (`useBubbles.ts`) skips either step (`POST /bubble/close` OR localStorage prefix cleanup):

- **In memory**: `sessions` Map + ring buffers + PTY handles in dev-server.ts stay alive.
- **On disk**: entries in `~/.eco/dev-sessions.json` accumulate; worktrees in `~/.eco/worktrees/<bubbleId>` are not removed.
- **In localStorage**: orphan keys with the closed bubble's id (`eco.detail.tab.<id>`, `eco.browser.url.<id>`, `eco.dev.cmd.<id>.*`, `eco.files.*.<id>`, `eco.notes.*.<id>`, `eco.review.accepted.<id>`, etc.) pile up forever.

If you add a new `eco.*.${bubbleId}` key, add its prefix to the cleanup list in `useBubbles.removeBubble`.

---

<a id="ws"></a>
## 6. WebSocket protocol

### `/ws` (estado: PTY + dev servers + sync)

Auth via subprotocol: **`eco.idtoken.<jwt>`** (Firebase ID token). `verifyClient` (`ws-server.ts`) verifica el token con `verifyFirebaseIdToken`, rechaza con 401 si falla, y deja el uid en `req.ecoUid` (la identidad de la conexión). El viejo `eco.token.<bearer>`/`eco.session.<id>` es legacy.

**Client → server**: nada. Es un canal **unidireccional** desde que se removió el tab de Conversación (era el único emisor de `prompt`/`interrupt`). Los frames entrantes se ignoran; no hay `ClientMessageSchema`.

**Server → client**:
- `{type:'client_action', action}` — `open_bubble` | `archive_bubble` | `delete_bubble` | `rename_bubble` | `focus_bubble` | `set_bubble_categories`. Único productor: los endpoints del MCP server (`/bubble/create`, `/bubble/request-close`, `/bubble/rename`, `/bubble/focus`, `/bubble/categories`). Se emiten **solo a las conexiones del dueño** (`broadcastClientActionToUser`); el frontend las aplica con sus hooks (`App.tsx:onClientAction`) y el backend confirma esperando el siguiente `/bubbles/sync` (`waitForBubble`, cap 10 s).
- `{type:'pty_status', bubbleId, running}` — PTY open/closed
- `{type:'pty_busy_change', bubbleId, busy, busyAgents}` — complete, per-bubble activity on transitions and reconnect. `busy` includes shells. `busyAgents` lists working agents in Codex/Claude order. Codex follows its terminal turn, including silent tool calls. One terminal going idle or exiting cannot hide another. The sidebar, detail, dashboard and graph consume the same store in `usePtyBusyNotifier.ts`.
- `{type:'dev_status', bubbleId, role, status, port, url, command, exitCode, skill?}` — dev server state change
- `{type:'dev_log', bubbleId, role, chunk}` — dev server stdout/stderr batched every 80 ms
- **legacy** `{type:'doc_updated', key, value, updatedAt}` / `{type:'doc_deleted', key}` — push del doc-store local a otros dispositivos (`broadcastToUser`). Reemplazado por la sincronización directa de Firestore; solo sobrevive para la migración one-time.
- `{type:'heartbeat'}` — señal de vida cada 20 s (`ws-server.ts:startHeartbeat`, usado por `/ws` y `/ws/pty`). Ver "Liveness" abajo.

### Liveness y reconexión (lección aprendida, 2026-10)

El síntoma "Reconectando… (intento 259)" hasta hacer hard reload tenía esta cadena: (1) el cliente fugaba un socket por terminal en cada "wake" — el `onclose` del socket viejo seguía vivo y programaba OTRA reconexión encima de la nueva, dejando el socket del medio huérfano pero abierto; (2) el "wake" se detectaba por un salto entre ticks de 3 s, y Chromium estrangula los timers de una ventana tapada/minimizada a 1 por minuto → falsa alarma cada minuto; (3) con 12 cupos por servidor, `/ws/pty` se llenaba y cada reintento moría con 503 (invisible para el cliente). Los sockets huérfanos además seguían enganchados a la misma sesión PTY y al mismo xterm → output N veces → congelamientos.

Reglas que salen de eso — no las deshagas:

- **Identidad por socket en los clientes** (`RealTerminal.tsx`, `useEcoSocket.ts`): cada handler empieza con `if (ws !== sock) return`. Antes de soltar un socket se neutralizan sus 4 handlers (`dropSocket`) y recién después se cierra. Un solo `connect()` en vuelo (`connecting` flag) — la espera del ID token es asíncrona y sin el flag se abrían dos.
- **Muerte por silencio, no por saltos de tick**: el server manda `heartbeat` cada 20 s (más ping/pong nativo). El cliente guarda `lastFrameAt`; reconecta solo si pasaron 45 s sin frames (30 s tras un salto de tick / `visibilitychange` / `online`), y nunca mientras `document.hidden`. Un salto entre ticks por sí solo NO reconecta.
- **Server-side**: `startHeartbeat` termina sockets que no respondieron al ping anterior (`isAlive`). `trackAlive` registra `ws.on('error')` — sin listener, un error de socket era `uncaughtException` y mataba el backend entero. Un upgrade rechazado se loguea (`[ws] upgrade … rechazado 503/401`); antes era invisible.
- **Token null ≠ sin sesión**: `currentIdToken()` devuelve null también cuando Firebase no pudo renovar (sin red recién despierto). Si `hasSignedInUser()` es true se reintenta con backoff; solo sin usuario se muestra "sesión no iniciada".
- **`firebase-auth.ts`**: JWKS con `cacheMaxAge` 24 h (jose igual refetchea ante un `kid` desconocido) + cache en memoria de tokens ya verificados hasta su `exp`. Una reconexión tras el wake pasa aunque Google no responda todavía.

### `/ws/pty` (interactive terminal)

Auth same (`eco.idtoken.<jwt>`). Subprotocol with `bubbleId` + `workspace` query.

Query params: `bubble`, `workspace`, `pty` (terminal id within the bubble, default `main`), `cols`, `rows`, and **`agent=claude|codex|none`** — which agent CLI the backend auto-launches in the fresh PTY (`none` = plain shell). Default `claude`. `noClaude=1` is the legacy alias of `agent=none`. Session key is `${bubbleId}:${ptyId}`, so `main` (Claude) and `codex` are two independent PTYs in the same bubble. `ECO_PTY_AUTOCLAUDE=0` suppresses the launch for all of them.

- Client → server: `{type:'data', data}` (input), `{type:'resize', cols, rows}`
- **One PTY, one size, many viewers.** The same session can be attached from the desktop app, an iPad and the ephemeral `pty-bridge` sockets. Whoever is using it sets the size (attach or `resize`); the server tells the others with `{type:'size', cols, rows}` and they draw at that size instead of their container's (`RealTerminal`: `following`). A follower takes the size back when the user taps or types in it (`claimSize`, only with the window focused — `onData` also carries automatic terminal replies). A socket that connects with `follow=1` (unfocused/hidden window, `pty-bridge`) never resizes an already-watched PTY. Before this, every attach and every bridge socket (120x30) resized the PTY under the other clients and the agent TUI rendered misaligned until the tab was remounted.
- Server → client: `{type:'data', data}`, `{type:'snapshot', data}` (128 KB replay on reconnect), `{type:'closed', exitCode}`

### Snapshot providers

`ws-server.ts:registerSnapshotProvider(fn)` — any module can register a provider that runs on a new WS connection and replays events so the new client starts in sync. `dev-server.ts` uses this to replay `dev_status` for every live session.

---

<a id="voice"></a>
## 7. Voice pipeline — REMOVED

Terminal dictation, the last voice feature, was removed (see the Removed table in §2). There is no mic capture, no STT endpoint and no Swift CLI. Do NOT reintroduce it.

---

<a id="serverpanel"></a>
## 8. ServerPanel — dev server per agent

**Server** tab in each conversation. Manages gulp/vite/spring-boot/etc. inside the agent's worktree.

> **Multi-tenant: el panel es solo-consumo.** Los comandos y el modo single/dual los
> define el **admin por workspace** en Settings → Folders (server-authoritative, ver
> Appendix D → "Config de server por workspace"). El ServerPanel de cada burbuja
> muestra el comando **read-only** y solo deja **Iniciar / Detener / Reiniciar** — el
> member no edita comandos. Si el workspace no tiene server configurado, muestra
> "pedile al admin". `dual` y los comandos vienen de `useWorkspaceServerDefaults`
> (que ahora lee del store de `lib/workspace-config.ts`, no de localStorage).

### Single vs dual

- **Single** (default): one `main` slot. One-process projects.
- **Dual**: `frontend` + `backend` slots in parallel. Full-stack. Lo define la config del workspace (admin), no un toggle por bubble.

### Auto-port

Each slot gets a free random port via `net.createServer().listen(0)` at start (`startDevServer`). Injected as env vars covering most frameworks:

**Backend slot:**
```
PORT, SERVER_PORT, HTTP_PORT
JAVA_TOOL_OPTIONS=-Dserver.port=<port>
VITE_PORT, NEXT_PUBLIC_PORT
BROWSER_SYNC_PORT, GULP_PORT, WEBPACK_DEV_SERVER_PORT
```

**Frontend slot (dual)** — all of the above for its own port **plus** the backend URL:
```
API_PORT, BACKEND_PORT, BACKEND_URL
VITE_API_PORT, NEXT_PUBLIC_API_PORT
```

**Rule for the user**: commands MUST NOT hardcode ports.

```bash
# OK — Eco supplies server.port via JAVA_TOOL_OPTIONS or SERVER_PORT
./mvnw spring-boot:run
gulp serve

# BAD — hardcodes; Eco can't override
./mvnw spring-boot:run -Dserver.port=8081
API_PORT=8080 gulp serve
```

### Start order in dual

`runAllAction('up')` in `ServerPanel.tsx`:
1. Start backend slot.
2. `waitForRoleRunning('backend', 90_000)` — wait for `dev_status: running`.
3. Then start frontend slot.

Avoids ECONNREFUSED of the frontend proxy while the backend is still binding. `down` and `restart` run in parallel.

### Config por workspace (server-authoritative)

`useWorkspaceServerDefaults(workspace)` ahora lee del store server-side (`lib/workspace-config.ts` → `GET /workspace-config`), NO de localStorage. La define el **admin** en Settings → Folders (`WorkspaceServerConfigField`): single/dual + comando(s) + **variables de entorno**, guardado vía `POST /workspace-config` (`requireAdmin`). Todas las burbujas de ese workspace heredan esos comandos. Ver Appendix D.

**Varias líneas por rol**: además de la línea default (`server.main` / `frontend` / `backend`), el admin puede guardar otras en `server.alts.{main,frontend,backend}` (hasta 10 por rol; `workspace-config.ts:normalizeServer` las recorta, deduplica y, si falta la default, promueve la primera). Con más de una, el resumen del ServerPanel muestra un selector por rol y la elección queda por bubble en `eco.dev.choice.<bubbleId>` (se guarda el texto del comando; si el admin lo quita, la bubble vuelve a la default). `hooks/useServerCommands.ts` resuelve el comando efectivo para el ServerPanel y para la píldora del encabezado (`useDevServerControl`). El selector se bloquea con el server de ese rol vivo, porque `/dev/restart` repite el comando con el que arrancó. La tool `dev_server` del MCP sigue usando la default.

**Variables de entorno por workspace**: editor key/value en `WorkspaceServerConfigField` + botón **"Importar .env"** (`parseDotenv` en `Settings.tsx`; formato dotenv: `KEY=VALOR` por línea, `#` comenta, prefijo `export` opcional, comillas envolventes se quitan, ` #` inline comenta solo valores sin comillas). El import solo llena el draft — el admin revisa y guarda. Caps espejados del backend (`workspace-config.ts:normalizeEnv`): 50 vars, 4000 chars/valor, claves `[A-Za-z_][A-Za-z0-9_]*` sin prefijo `ECO_` (bypasearían el denylist de `buildSafeEnv`). Inyección en `dev-server.ts:customEnvFor` (se lee fresca en cada spawn — un restart toma cambios; el worktree cae al repo padre si no tiene config propia) y las vars de Eco (PORT/HOST/puertos) se aplican después y ganan. Solo los NOMBRES se listan en el log del server (los valores pueden ser secretos). El PTY NO las recibe — son solo para dev servers.

### Persistence + re-adopt

Each status change writes `~/.eco/dev-sessions.json` (via `persistSessions()` in `broadcastStatus`). On backend boot, `restoreSessions()`:
1. Read the JSON.
2. For each session, `process.kill(pgid, 0)` (signal 0 = no-op, only tests).
3. If alive → re-adopt with status `running`, print `[server re-adopted from previous session — old logs unavailable]`.
4. If dead → discard.

> **Known limitation**: the old log buffer is lost. Can't re-attach stdout of a detached process already running. User can stop/restart anyway.

### Endpoints

```
POST  /dev/start    {workspace, bubbleId, command, role}
POST  /dev/stop     {bubbleId, role}
POST  /dev/restart  {bubbleId, role}
GET   /dev/status?bubbleId=<id>&role=<role>
GET   /dev/logs?bubbleId=<id>&role=<role>     (ring buffer 64 KB)
GET   /dev/active                              (ALL live sessions)
```

`/dev/active` is used by `Dashboard.tsx` on mount to seed the "server active" indicator on each node.

### "Ready" detection

`READY_RE` in `dev-server.ts:244` matches patterns indicating bind: `Local: https?://...`, `listening on`, `ready in N`, `Started Server on port`, `[Browsersync] Access URLs|Running|...`, `Finished 'serve'|'default'|'watch'` (gulp), etc. If a new framework doesn't match, add the pattern.

A `READY_RE` match does not flip the session to `running` by itself: `markRunningWhenListening` first waits until the port accepts TCP connections (127.0.0.1 or ::1, probe every 400 ms). gulp prints `Starting 'serve'` at launch, so the status used to turn `running` a second after start and whoever opened the URL got a blank page. After 60 s without a listening port it is marked `running` anyway (a server on a port Eco did not detect).

### Port conflict + auto-repair

If the output contains `EADDRINUSE` (`PORT_CONFLICT_RE`), the backend retries up to 2 times (`MAX_RETRIES`), asking Claude (`repairPortHardcode`) to patch the config to use `process.env.PORT`.

> **Spring Boot DevTools false conflict** (`-Dspring.devtools.restart.enabled=false`, always injected): DevTools does an in-process restart (`restartedMain` thread) that re-binds the port before releasing the old one → "Port X is already in use" that is NOT a real conflict. Without the flag, `PORT_CONFLICT_RE` matched it, killed the process (`SIGTERM`, exit 143) and looped into `repairPortHardcode` — which also corrupted the JVM's MySQL/Liquibase connection. Under Eco the DevTools live-reload adds nothing (restart is manual from the panel).

---

<a id="browserpanel"></a>
## 9. BrowserPanel — webview per agent

**Browser** tab in each conversation. **One per agent** — the global browser was removed.

### Persistent webview

`SmartBrowserView` creates the `<webview>` **ONCE** on mount (`useEffect` deps `[useWebview]` WITHOUT src). When src changes, it navigates via `setAttribute('src', newUrl)` on the existing webview. No destroy+recreate → no flicker.

### Trap we already hit

If you pass inline callbacks as props, React re-creates them every render → if you include them in the webview's useEffect deps → infinite unmount/mount → constant reload.

**Fix**: store callbacks in a `cbRef` updated in its own useEffect, do NOT include them in the webview-creation effect's deps.

```tsx
const cbRef = useRef({ onTitleChange, onNavigate, onLoadFail, onLoadSuccess });
useEffect(() => {
  cbRef.current = { onTitleChange, onNavigate, onLoadFail, onLoadSuccess };
}, [onTitleChange, onNavigate, onLoadFail, onLoadSuccess]);

useEffect(() => {
  // ... create webview, use cbRef.current.onTitleChange?.(...)
}, [useWebview]);   // do NOT include callbacks here
```

### Auto-open when a dev server finishes starting

`hooks/useDevServers.ts:useAutoOpenDevPage` (mounted in `AgentDetail`) listens to `eco:dev_status` and, on a real `starting → running` transition, shows the Browser panel (`eco:switch_tab`) and navigates it (`eco:browser_navigate`, 120 ms later because the panel mounts lazily). `main` and `frontend` open their own URL. `backend` waits 2.5 s: if the frontend is starting it does nothing (the frontend opens when ready), if the frontend is already running it opens the frontend, otherwise it opens the backend. The `running` snapshot the backend replays on every WS reconnect has no `starting` before it, so it never opens anything. `BrowserPanel` no longer navigates from `eco:dev_status` itself. Only the bubble on screen switches to the Browser panel (`AgentDetail` prop `visible`, false for the keep-alive ones): a hidden bubble whose server restarts keeps its panels and only reloads its browser if it was already open.

The same module has `useDevServerControl` (start/stop/restart with the workspace config; dual starts backend, waits for `running`, then frontend) used by `components/ServerHeaderControl.tsx`, the server pill in the bubble header (hidden on phones and when the workspace has no server configured). It exists because `ServerPanel` is mounted lazily and cannot be driven from outside.

> **ServerPanel does NOT emit `eco:browser_navigate`** from its `dev_status` listener — that caused reload loops. It DOES emit on explicit user click of the URL pill or "open in Eco" button.

### Persisted zoom

`eco.browser.zoom` (0.25..3), **global**, not per bubble: the last zoom set in any browser is what every browser opens with. Store + subscribers in `lib/browser-zoom.ts` (`useBrowserZoom`), so mounted panels follow live. The write is inline in `setBrowserZoom`, NOT via useEffect — avoids HMR/unmount timing.

---

<a id="gittab"></a>
## 10. Git tab — changes, history, PRs, review

See §4 "Git tab" for the full file list. Highlights:

- **Top bar** owns the current branch and ahead/behind. The legacy "Branches" sub-tab is gone — switching lives in the dropdown.
- **Changes**: amber/green dots from `git status --porcelain` (the `unstaged` field is absolute truth, NOT `acceptedAt` from localStorage). Inline diff per file (no modal). The diff renders with **`@codemirror/merge` MergeView** (split-view side-by-side, sync scroll, full file with diffs highlighted) when the backend returns `before`/`after` (default — `withFullContent: true` in `/file/diff`); falls back to the legacy custom hunk-table renderer if not. Header toggle "Vista compacta / Archivo completo" switches `collapseUnchanged: { margin: 3, minSize: 4 }` on/off. Per-chunk navigation toolbar (◀ Chunk X/Y ▶) + Accept/Reject buttons in review mode hit `/file/accept-hunk` / `/file/revert-hunk`. Sticky `CommitWithAI` at the bottom.
- **History**: paginated log + per-commit cherry-pick / revert / reset (hard requires typing `HARD RESET`).
- **PRs**: list + checkout. `CurrentPrBanner` appears in `GitMiniDock` when the branch has an open PR. **Requires `gh` (GitHub CLI) installed** on the host (`brew install gh`); without it, every PR endpoint returns `code: 'pr.gh_missing'`. The GitHub PAT (§14) is injected as `GH_TOKEN` so `gh` authenticates without `gh auth login`, but it does NOT replace the `gh` binary.
- **GitMiniDock** (right rail in non-Git tabs): branch chip + ahead/behind + quick commit + push + `CurrentPrBanner`.
- **Bubble side panel** (`AgentDetail.tsx:AgentSidebar`, section order `git, agent, skills, obsidian`): `GitMiniDock` (branch + the branch's PR: task id and name parsed from the PR title by `taskFromPrTitle`, check summary and conflicts; `currentPullRequest` asks `gh` for `statusCheckRollup` and `summarizeChecks` counts only the latest run of each check), then `components/AgentSidebarCards.tsx:AgentStateCard`: real agent state (opens the terminal), a segmented ring with the context used and the count of changed files (opens the Git tab). State and context come from `GET /bubble/status?git=0` (refetched on `eco:pty_busy_change`, every 15 s and on `visibilitychange`; needs the bubble in the `/bubbles/sync` snapshot). `contextTokens` = input + cache tokens of the last assistant entry in the transcript; the window is assumed 200k, or 1M once usage exceeds 200k, because the transcript does not record it. The old Stats, quick-action and changed-file-list sections were removed.
- **GitBusyToast**: floating toast for in-flight ops; listens to `eco:git_busy { bubbleId, busy, kind, label }`; clears only when matching `kind` ends (FIFO if two ops overlap).

### Cursor-style review

Setting `eco.agent.review_mode` (opt-in, default OFF) switches to "agent edits freely → user reviews after":

- Agent never paused; `permissionMode` stays `acceptEdits` with only workspace-bounds gate.
- Persistent banner: `N pending changes — [Accept all]`.
- Amber dot on files with unstaged changes; green dot on accepted.
- Inline diff per file with per-hunk Accept/Revert.
- "New / All" toggle switches scope (working tree vs index | HEAD).
- Auto-invalidation: if the agent edits an accepted file again, `useReviewState` checks `bubble.messages` for `createdAt > acceptedAt` and demotes back to pending.
- `CommitWithAI` calls `review.clearAll()` on success.

State persists per bubble in `eco.review.accepted.<bubbleId>` as `{[path]: timestamp}`. Auto-migrates from the old boolean format.

> **WHY `git apply --cached` not a parallel staging area**: git already has a perfect staging area — the index. Accepting a hunk = `git apply --cached <patch>` against the index, without touching the working tree. `git diff` (no args) shows working-tree-vs-index → only unaccepted changes remain visible. On commit, `git add -A && git commit -F -` picks everything up. No parallel store, no sync logic, no scope creep. The only localStorage carried is `acceptedAt: timestamp` per path to detect agent re-edits.

> **WHY `discardFile` has 3 branches**: after review a file can be in 3 states:
> 1. **Tracked + modified vs HEAD**: `git checkout HEAD -- <path>`.
> 2. **Staged-but-new**: not in HEAD → `git rm -f -- <path>` (drops from index + fs).
> 3. **Untracked pure**: `unlinkSync` directly.
> Detection: `git cat-file -e HEAD:<path>` (HEAD) and `git ls-files --error-unmatch -- <path>` (index).

> **WHY the amber/green dot reads `git status --porcelain` and not just `acceptedAt`**: localStorage can lie — if `git add` failed or the agent edited again without the effect noticing, local would say "accepted" but git would still have unstaged changes. `accepted ∧ ¬hasUnstaged` closes the gap.

---

<a id="filespanel"></a>
## 11. FilesPanel — tree + editor

**Files** tab in each conversation. Mini-VS-Code inside the agent's worktree. Resizable split: tree left, tabbed editor right.

- **Lazy gitignore-aware tree**: backend uses `git ls-files --cached --others --exclude-standard` (fast, respects `.gitignore`) or a manual walker with `EXCLUDED_DIRS` if not a git repo. Cap **5000** entries per bubble (`MAX_ENTRIES` in `fs-tree.ts`). Expands on-demand on dir click. Toolbar: Expand all / Collapse all / Refresh.
  - **Virtualized**: `FileTree.tsx` flattens the expanded tree to a linear `{entry, depth}[]` row list and renders it with `@tanstack/react-virtual` (only viewport rows mount). `FileTreeNode.tsx` is a flat `React.memo` row (no recursion) — fluid with thousands of files. Because off-viewport nodes aren't in the DOM, scroll-to-path goes through the `eco:files:reveal_path` eco-bus event → `virtualizer.scrollToIndex` (not `querySelector`+`scrollIntoView`). File-type icons via `file-icon.tsx:FileTypeIcon`.
- **CodeMirror 6 editor**: ~138 KB gzip (+1.5 MB in .dmg, vs ~15 MB for Monaco). Eager syntax highlighting for TS/JS/JSON/CSS/HTML/MD; the rest lazy via `@codemirror/language-data`. Neutral background (pure black/white) so contrast holds across themes.
  - **IDE-style syntax**: `cm-theme.ts` ships a **fixed multi-color palette** (VSCode Dark+/Light+: `PALETTE_DARK`/`PALETTE_LIGHT`) — keywords violet, strings green, numbers orange, functions yellow, types teal — **independent of the theme accent** (the accent only tints the editor "chrome": cursor, selection, active line, brackets). Do NOT revert this to the old accent-tinted monochrome highlight.
  - **Indent guides** via `@replit/codemirror-indentation-markers` (colors from the accent). **Bracket-pair colorization** (rainbow brackets) via `bracket-colors.ts` — a `ViewPlugin` decorating brackets by nesting depth (classes `.eco-bracket-d0..d5`, palette `BRACKET_COLORS_DARK/LIGHT` in `cm-theme.ts`). Best-effort char-scan (doesn't skip strings/comments), viewport-only with a 150 KB seed cap.
  - **Breadcrumb** above the editor (`Breadcrumb` in `FileEditor.tsx`): segmented clickable path; folder segments call `onRevealDir` → `revealDir` in FilesPanel; last segment shows the file-type icon. Tabs also show the file-type icon.
- **Explicit save** with `Cmd+S` + dirty indicator. `POST /file/save` takes `expectedMtime` to detect conflicts. On conflict, the UI opens a Reload / Overwrite dialog.
- **Unstaged changes visible from the tree**: combines editor dirty + git status. Files in either state show amber; ancestor folders show a dimmed dot. On commit, dots clear.
- **Find-in-file** (`Cmd+F`, CodeMirror native) + **Quick Open** (`Cmd+P`, fuzzy filter over cached tree, `maxDepth=6` on first open; matched chars highlighted, file-type icons, recently-opened boost via `recentPaths`) + **Global Search** (`Cmd+Shift+F`, ripgrep with `grep -rn` POSIX fallback, 8 s timeout, 500 hits cap, 200 ms debounce, match highlighted in preview, click navigates to line/column).
- **Find usages** (textual, NOT semantic — there is no LSP): **Cmd/Ctrl+click** on a symbol, or **Shift+F12** with the cursor on it, grabs the word under cursor (`view.state.wordAt`) and opens Global Search seeded with that word + **whole-word** on (`onFindUsages` in FilesPanel → `searchSeed` → `GlobalSearch` `seed` prop). Whole-word uses ripgrep `--word-regexp` (`-w` for grep) — see the `wholeWord` flag on `/fs/search`. Finds the literal word everywhere (incl. comments/strings/homonyms); good for unique names, noisy for generic ones. Wired in `cm-extensions.ts` (`triggerFindUsages` + `domEventHandlers` mousedown + `Shift-F12` keymap).
- **Send to Claude**: text-selection floating button → switches to Terminal and types the snippet (path + fenced code) to the agent's PTY without trailing newline.
- **Image preview**: PNG/JPG/GIF/WEBP/SVG/ICO/BMP rendered inline via `GET /file/raw` (extension whitelist + **`RAW_MAX_SIZE` 5 MB** cap).
- **Deep-link from Git → Changes**: each row has "Open in Files" → switches tab, expands ancestors, scrolls, opens.
- **Open in IDE**: button "↗ VSCode/IntelliJ/Cursor/WebStorm" in the tabs toolbar opens the active file in the configured external IDE at the exact line of the cursor, via URI scheme (`vscode://file/<abs>:<line>:<col>`, `cursor://file/...`, `idea://open?file=...&line=...`). Setting at Settings → General → Editor externo (`auto` | `vscode` | `cursor` | `intellij` | `webstorm` | `none`). Helper in `frontend/src/lib/ide-uri.ts`. Bridge: `electronAPI.openExternal(url)` → `ipcMain.handle('eco:open-external')` → `shell.openExternal`. Browser fallback uses `window.open(uri, '_blank')` so the OS protocol handler triggers.

### Debugger: por qué NO

Eco does **NOT** ship a functional debugger (breakpoints, step-over, variable inspection). Rationale:

- A real debugger requires implementing the **Debug Adapter Protocol (DAP)** client (frontend), a server-side adapter relay (backend), and per-language debug adapters (Node `--inspect`, Java JDWP, Python debugpy, etc.).
- Plus a full debug UI: gutter breakpoints, scopes/variables panel, call stack panel, watch expressions, debug controls (continue / step-in / step-out / step-over / pause / restart).
- Estimated cost: **2000+ LOC** sustained + permanent maintenance per language adapter we want to support. Out of scope for Eco's roadmap.

**Functional alternative shipped**: the **"↗ IDE" button** in the FileEditor opens the active file in VSCode / IntelliJ / WebStorm / Cursor at the exact line, via URI scheme. The user sets real breakpoints in the external IDE — which already has a mature debugger for every language. This is a one-click bridge, not a half-baked in-house debugger.

If you ever consider re-evaluating, the integration points to know:
- `backend/src/dev-server.ts` spawns dev servers with `spawn()` — no `--inspect` / `-agentlib:jdwp` flags injected today. Would need a per-bubble setting + dynamic env vars.
- `backend/src/pty-server.ts` is unrelated (it's the interactive shell, not the runtime).
- `frontend/src/components/FilesPanel/cm-extensions.ts` is where a `gutterBreakpoints` extension would live if we ever add visual breakpoints.

### Endpoints

```
POST /fs/tree       {workspace, bubbleId, path, maxDepth}
POST /fs/search     {workspace, bubbleId, query, regex?, caseSensitive?, wholeWord?, includePattern?, maxResults?}
POST /file/contents {workspace, bubbleId, path}     (cap 512 KB)
POST /file/save     {workspace, bubbleId, path, content, expectedMtime}
GET  /file/raw      ?workspace&bubbleId&path        (5 MB cap, whitelist)
```

### Security

`resolveSafePath` in `fs-paths.ts` does `realpathSync` + workspace whitelist + path-traversal check on every endpoint that touches the filesystem. Symlink escapes blocked.

> **WHY relative paths in the tree**: `useGitChanges` returns absolute worktree paths. FilesPanel normalizes to worktree-relative so tree lookups match. The `gitCapture` helper guarantees this normalization for every git status / diff call. See §17.

---

<a id="notespanel"></a>
## 12. NotesPanel — notes + summarizer

**Notes** tab in each conversation. Per-bubble markdown notes with split list / editor view. Debounced autosave (400 ms) + sync flush on unmount.

- Each note has `createdAt` / `updatedAt`. Persisted in localStorage (bodies inline via `loadNotes()`).
- "Summarize" button: `POST /notes/summarize` → spawns `claude -p` with last 30 messages (each capped at 2 KB) + last 60 KB of the PTY ring buffer. ANSI stripped. **Timeout 90 s.** Output is a 3-section markdown: what we were doing / where we left off / next steps.

### Caps (`backend/src/notes-summary.ts`)

```
MAX_MESSAGES     = 30
MAX_TEXT_PER_MSG = 2000   // bytes
MAX_PTY_BUFFER   = 60_000 // bytes
TIMEOUT_MS       = 90_000
```

### Endpoint

```
POST /notes/summarize  {bubbleId, bubbleTitle, workspace, messages: SlimMessage[]}
```

### localStorage

```
eco.notes.splitter.<bubbleId>
eco.notes.preview.<bubbleId>
```

Plus note bodies stored inline per bubble.

> **WHY PTY direct from the ring buffer**: avoids round-tripping kilobytes through HTTP. The summarizer sees exactly what the user saw — including command output, exit codes, errors — without the frontend serializing it all.

> **WHY `claude -p` and not the SDK**: `claude -p` is a one-shot CLI invocation. The summary call shouldn't share session state with the agent (no context pollution, no risk of triggering tools). CLI is the cleanest isolation.

---

<a id="archiving"></a>
## 13. Archiving

Bubbles can be **archived** instead of deleted. Archiving:

- Sets `archived: true` and `archivedAt: <ISO timestamp>` on the bubble.
- Calls `closeBubbleResources(bubbleId, { keepWorktree: true })` — kills PTY + dev servers (all 3 roles) + `forgetSession` on the Map.
- **Keeps the worktree** at `~/.eco/worktrees/<bubbleId>` and the `eco/<short>` branch in the parent repo.

Restore: unarchive from `ArchivedScreen` → flip the flag, the bubble reappears in the Dashboard with its worktree intact.

Permanent delete: separate action in `ArchivedScreen`, also removes the worktree.

### Endpoint

```
POST /bubble/archive  {bubbleId}
```

### Files

- `frontend/src/screens/ArchivedScreen.tsx` — list + search (title/workspace) + unarchive / delete actions
- `frontend/src/hooks/useBubbles.ts` — `archived` / `archivedAt` flags, sort by `archivedAt` desc
- `backend/src/index.ts` `closeBubbleResources` with `keepWorktree` option

> **WHY keep the worktree**: archived ≠ deleted. The `eco/<short>` branch stays alive for later review or merge; restoring an archived bubble can resume mid-task without re-cloning state.

---

<a id="backup"></a>
## Backup & Restore

Settings → **Backup** (solo admin) permite exportar e importar el estado **local** de Eco a un `.zip`. Auto-backup **cada 2h, retención 30** configurable.

> **Nota (post-migración a Firestore):** el estado de la app (bubbles+mensajes, categorías, notas, review, prefs) **ya NO vive en `~/.eco/users/<id>/docs/`** — vive en **Firestore** y se respalda/exporta desde ahí. Lo que sigue describe el formato del zip que aún captura los archivos locales (token, api-key, workspace-config, github por usuario, worktrees); las referencias a `docs/<key>.json` con "bubbles+mensajes" son **legacy** (solo relevantes para restaurar un backup viejo, pre-Firestore).

### Qué se incluye en el .zip

```
eco-backup-YYYY-MM-DD-HHMM.zip
├── version.txt          ← "1"
├── metadata.json        ← localStorage (claves eco.* del navegador) + eco snapshot:
│                            archivos planos ~/.eco/*.json + api-key
│                            + users/** : index.json, <id>/user.json, <id>/github.json,
│                              y <id>/docs/<key>.json  ← bubbles+mensajes, categorías, notas, review
└── worktrees/<bubbleId>/
    ├── HEAD.txt         ← "branch\nsha"
    └── diff.patch       ← `git diff HEAD --binary` (vacío si limpio)
```

> **Multi-tenant**: el snapshot recorre un nivel de subcarpeta para capturar `users/<id>/docs/` — ahí vive el contenido real de cada usuario (estado cross-device). Sin eso, el backup quedaba **vacío de bubbles** (era un bug). `restoreEcoState` acepta rutas `<id>/docs/<key>.json` (3 segmentos) y el schema de `/backup/restore` acepta `eco.users` como objeto anidado.

**NO se incluye**: `~/.eco/token` (regenerable, security risk si el zip se filtra), archivos untracked de worktrees, `~/.claude/projects/*` (sesiones del CLI de Claude, viven fuera de Eco).

### Endpoints

```
POST /backup/snapshot    {bubbleIds?} → {eco, worktrees}
POST /backup/restore     {eco?, worktrees?} → {eco: {restored, errors}, worktrees: [{bubbleId, ok, warning?}]}
GET  /backup/config       → {enabled, folder?, retention, lastBackup?, lastError?}
POST /backup/config       → guarda + devuelve el config completo
DELETE /backup/config     → resetea a default disabled
```

### Files

- `backend/src/backup.ts` — `snapshotEcoState`, `restoreEcoState`, `collectWorktreeStates`, `applyWorktreeStates`, `readBackupConfig`/`writeBackupConfig`.
- `frontend/src/lib/backup.ts` — `collectLocalStorage`/`restoreLocalStorage`, `buildBackupZip`/`parseBackupZip` (fflate), `backupFilename`, `getElectronBackupAPI`, `u8ToBase64`/`base64ToU8`.
- `frontend/src/screens/Settings.tsx` `SectionBackup` — UI con cards: manual (export/import), auto-daily (toggle + folder picker + retention), info.
- `frontend/src/hooks/useBackupScheduler.ts` — montado en `App.tsx:Shell`. Cada 1h chequea config; si `enabled && now-lastBackup > 24h && !document.hidden`, dispara backup. Borra los más viejos según `retention`. Pausa con visibilitychange.
- `electron/main.cjs` + `electron/preload.cjs` — IPC handlers `eco:save-dialog`, `eco:open-dialog`, `eco:write-binary`, `eco:read-binary`, `eco:list-dir`, `eco:delete-file`. Allowlist bloquea `/System`, `/Library`, `/usr`, `/bin`, `/sbin`, `/etc`, `/private/etc`, `/private/var`, `~/.eco`.

### Restore flow

1. Frontend lee el zip vía `parseBackupZip` y muestra modal de confirmación (lista cantidades de claves localStorage / archivos eco / worktrees).
2. Si confirma: `POST /backup/restore` con `eco` + `worktrees`. Backend escribe los `~/.eco/*` (chmod 0o600) y aplica `git apply` por worktree (con `--check` previo para detectar conflicts — warnings por worktree que falló).
3. Renderer hace `restoreLocalStorage(metadata.localStorage)` (limpia eco.* excepto `eco.session`, escribe los del backup).
4. `window.location.reload()` para que todos los componentes lean state fresco.

### Retención rolling

Default 7. Configurable 7/14/30/90. El scheduler lista archivos del folder con `BACKUP_FILE_REGEX = /^eco-backup-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/`, ordena descendente por mtime, borra todos los pasados el N.

> **WHY ZIP y no JSON puro**: el diff binario de worktrees (con `--binary`) puede ser grande. Comprimirlo en zip baja típicamente 10x. Además fflate trae una API más limpia que el manejo manual de Base64 que requeriría JSON.

> **WHY no incluimos el token**: si el zip se filtra (lo subís a Drive, te lo mandás por email), un atacante con acceso al zip + tu IP del backend podría auth. El user.json tiene PIN argon2id que sí es seguro de backupear.

---

<a id="githubpat"></a>
## 14. GitHub PAT

Personal Access Token stored locally for the agent's spawned processes (gh CLI, git push over HTTPS, PR listing).

> **The PAT is NOT a substitute for the `gh` CLI binary.** The PAT becomes `GH_TOKEN` in the env of every spawn, which lets `gh` (if installed) authenticate without `gh auth login`. If `gh` is not installed at all (`pr.gh_missing`), no PAT will fix it — install `gh` first (`brew install gh`).

### Storage

`~/.eco/github.json` (chmod 600) — `{pat, username, email, validatedAt}`. Validated **once** on save against `api.github.com/user`. Accepted prefixes: `ghp_`, `github_pat_`, `gho_`, `ghu_`, `ghs_`, `ghr_`.

### Env injection

`github-runtime.ts` injects into every spawned Claude / PTY / dev server:

```
GH_TOKEN, GITHUB_TOKEN
GIT_AUTHOR_NAME,  GIT_AUTHOR_EMAIL
GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL
```

### Endpoints

```
GET    /config/github   → {hasToken, username, email, maskedPat, validatedAt}
POST   /config/github   → validates + saves, may return {needEmail: true} if GitHub hides email
DELETE /config/github   → wipes ~/.eco/github.json
```

The frontend never sees the raw token after save — `maskedPat` is prefix + last 4.

### Hook

`useGithubCredentials` (status, username, email, maskedPat, validatedAt, error). Consumed by `Settings.tsx` (GitHub section) and `OnboardingWizard.tsx` (`StepGithub`).

> **WHY no re-validation per request**: PATs don't rotate often. Re-validating on every call would burn GitHub rate limit and add latency. The user can re-validate manually from Settings.

---

<a id="auth"></a>
## 15. Auth, workspaces, worktrees, onboarding

### Auth

> **Multi-tenant = Firebase Auth + Firestore**: el modelo completo (verificación del ID token,
> roles en Firestore, alta in-app, deshabilitar, bootstrap del primer admin) está en **Appendix D**.
> Resumen acá:

- **Identidad = Firebase Auth** (email/password). El frontend (`lib/firebase.ts`, `useAuth.ts`) obtiene el ID token y lo manda como `Authorization: Bearer <jwt>` (HTTP) y subprotocolo WS `eco.idtoken.<jwt>`.
- El backend **verifica el ID token stateless** (`firebase-auth.ts`, JWKS de Google, `jose`) → `req.ecoUser.id = uid`. NO autoriza: `requireAdmin` solo exige sesión válida; la autorización real son las **Firestore Security Rules**.
- **Rol** (`admin`/`member`) vive en Firestore `users/{uid}.role` (no es custom claim). El **primer admin** se promueve una vez con `npm run bootstrap:admin <email>` (firebase-admin). El admin da de alta a los demás **in-app** (`createUserAsAdmin` + doc Firestore); nadie se auto-promueve.
- **Lock screen**: el PIN local (`lib/lock-pin.ts`, SHA-256 por uid) bloquea/desbloquea una sesión Firebase viva en el dispositivo — es conveniencia, NO auth de cuenta. `eco.lockedUser` recuerda al último usuario.
- **Deshabilitar/habilitar** desde la consola admin (`users/{uid}.disabled` en Firestore). Reset de contraseña = `sendPasswordResetEmail` de Firebase.
- **Token de máquina** `~/.eco/token` sobrevive solo para procesos **MCP stdio** (allowlist chico; ver Appendix C/D).
- **Legacy/inerte:** PIN/argon2id/BIP39, sessions (`X-Eco-Session`/`X-Eco-Refresh`), `/auth/{register,login,claim,recover,session}` — código dormido, no es el camino vivo.

### Workspaces

Configured via `ECO_WORKSPACES` env or Settings → Folders. **The workspace must be a git repo** for worktree creation. Pointing at a parent directory (e.g. `~/Documents/GitHub` containing many repos) means Eco can't create a worktree and the agent's commands will fail.

> `frontend/src/hooks/useWorkspaces.ts` is a **module-level store + subscribers** (like `useCategories`), not per-instance. Adding a folder in Settings refreshes the list everywhere at once — including the "create agent" picker — with no app restart. Before this, each `useWorkspaces()` call fetched once on mount, so a new folder only showed after a relaunch.

### Worktrees

Each agent with a git workspace gets:
```
~/.eco/worktrees/<bubbleId>  ← worktree on branch eco/<short>
```

The Claude agent, PTY, `git status` polling, and `git diff` operate inside the worktree. Two agents on the same repo are isolated.

On bubble close: PTY dies, worktree is removed (`git worktree remove --force`), **the `eco/<short>` branch stays alive** in the parent repo to merge or review.

List orphan branches: `git -C <repo> branch | grep eco/`

> **El prune de worktrees (`pruneCleanWorktrees`) es asíncrono y nunca debe volver a `spawnSync`.** Corre al arrancar, cada 15 min y vía `POST /worktrees/prune`, y hace ~6 `git` por entrada de `~/.eco/worktrees/`. Con 300+ entradas la versión síncrona bloqueaba el event loop ~95 s en cada arranque y en cada tick (PTYs, WS y dev-logs congelados, "Reconectando…" en las terminales), y en el `shutdown` tardaba más que el SIGKILL de Electron (1.5 s) dejando el proceso vivo escuchando sin responder. Ahora usa `runGitAsync` (secuencial, un solo barrido en vuelo) y el cierre ya no poda.

### OnboardingWizard

`frontend/src/screens/OnboardingWizard.tsx` — modal with 8 linear steps:

1. Welcome
2. Language
3. Appearance (theme + accent)
4. Claude auth (CLI or API key)
5. GitHub (PAT optional)
6. Workspace folder
7. Obsidian vault (optional)
8. Done

Back/Next nav, each step optional. `eco.onboarded=1` flag prevents re-showing. Obsidian vault auto-detected when possible. (The old Voice step was removed along with the rest of the voice features.)

---

<a id="metacommands"></a>
## 16. Voice/text meta-commands — REMOVED

The whole meta-command system (wake word + `Eco …` navigation/agent/tab/server/confirm/obsidian voice commands, `meta-commands.ts`, `handleMetaAction`, `parseMetaCommand`, `CommandFeedback`, the `StatusOverlay` "estado/ayuda" overlay) was **removed**. Do NOT reintroduce it (see the Removed table in §2). There is no wake word and no typed-command parser. Terminal dictation was removed later as well — see §7.

---

<a id="conventions"></a>
## 17. Conventions

### TypeScript

- **Strict mode always.** `tsc --noEmit` must pass before any build/PR.
- **No `any`** except `as unknown as ...` for intentional narrowing at boundaries.
- **Discriminated unions** preferred over `enum`.
- **Zod at boundaries** (POST body, query params).

### Modules

- **Backend ESM**: derive module paths with `fileURLToPath(import.meta.url)` (NOT `new URL(import.meta.url).pathname` — breaks on Windows); `.js` extensions in relative imports.
- **Frontend Vite ESM**: alias `@/...` for `src/`.
- **Electron CJS**: `main.cjs` and `preload.cjs` (the main process requires CJS).

### Errors

- `AppError` or `errResponse(res, status, code, message)` with a stable `code`.
- Frontend translates via `translateBackendError` in `backend-errors.ts`.
- Never leak stack traces to the client.

### React

- Hooks `useXxx` named consistently. One per feature.
- Inline JSX callbacks → `useCallback` only if passed to children that have them in deps.
- Callbacks that MUST NOT re-trigger effect remounts → store in refs (`onPhraseRef`, `cbRef`).
- Cross-component comms: **eco-bus** (`lib/eco-bus.ts` with `on`/`emit`) instead of prop drilling. Listeners that fire more events on receipt MUST guard against duplicates (last-url ref).

### Comments

- **No WHAT comments.** Identifiers say the WHAT.
- **Non-obvious WHY only**: workarounds, gotchas, decisions that would surprise a reader.
- **No task/PR/user references** in comments (those live in commits/PRs).
- **No multi-paragraph docstrings.** 1–2 lines max.
- **Keep comments fresh** or delete them.

### Security

- `realpathSync` + workspace whitelist + path-traversal check on every endpoint that touches the filesystem.
- Bash blacklist in `security.ts`. Spawned processes (PTY/dev-server/git/`claude -p`) inherit the **full user environment** via `buildSafeEnv` (passthrough + denylist of the `ECO_` prefix), so any installed toolchain (`JAVA_HOME`, NVM, pyenv, GOROOT, …) works in the terminals — an interactive PTY already grants a full shell, so an env allowlist added no real security and broke libraries. Only `PATH` is rewritten (augmented) and `extras` (git identity, API key) override last.
- Claude tools via explicit allowlist; MCP `mcp__*` permitted as configured by the user.
- Header `X-Eco-Client: 1` required. Minimal CSRF defense.
- Origin whitelist with auto-include of own origin.
- Rate limit per endpoint where applicable (`ECO_RATE_LIMIT`).

### Dependencies (lessons from the 2026-10 upgrade)

- **`@anthropic-ai/claude-agent-sdk` was removed** (nothing imported it once the chat tab went; 0.3 also dropped `vendor/ripgrep`). ripgrep now comes from **`@vscode/ripgrep`** (1.18+): it declares one optional package per platform (`@vscode/ripgrep-<platform>-<arch>`, `bin/rg[.exe]`) and npm installs only the host's, with no postinstall download. `platform.ts:resolveRipgrepPath` resolves that package directly. Because the build host is the target (mac on Mac, win on the Windows runner), no per-arch filter is needed in `electron-builder.config.cjs`.
- **zod 4**: `parsed.error.issues` (not `.errors`); `z.record(keySchema, valueSchema)` needs both args; `z.toJSONSchema()` replaces `zod-to-json-schema`.
- **Express 5**: the SPA fallback is `app.get('/{*splat}')` (`'*'` is invalid in path-to-regexp 8); `req.params.x` is typed `string | string[]`, so coerce with `String(...)`.
- **TypeScript 7**: `baseUrl` is gone (`paths` are relative to the tsconfig); lib.dom now declares `SpeechRecognitionEvent`/`ErrorEvent`/`ResultList` (see `useVoice.ts` — only `SpeechRecognition` itself stays local); `mcp-server/tsconfig.json` needs `"types": ["node"]` explicitly.
- **Vite 8 (rolldown)**: `build.rollupOptions.output.manualChunks` must be a function; use `import.meta.dirname` instead of `__dirname` in `vite.config.ts`.
- **React 19 types**: there is no global `JSX` namespace — `import type { JSX } from 'react'`.
- **motion 14 + SVG**: a `motion.<svg element>` with a `transform` animation (rotate/scale) now gets `transform-origin: 50% 50%` + `transform-box: fill-box` (the center of its own bbox), and motion **overwrites** any `transformOrigin` you put in `style`. That is fine for a circle scaling about itself (the hub), but a group that must orbit the node origin (`SatellitesLocal`) went off-center. For those, pass `style={{ originX: '0px', originY: '0px', transformBox: 'view-box' }}` — `originX/originY` are the values motion honors, and `view-box` resolves them in user space.
- **npm workspaces gotcha**: `npm install --workspace frontend <pkg>` can leave `@types/react` (or `vite`) **nested** under `frontend/node_modules` while root libs (motion, radix, `@tailwindcss/vite`) resolve the root copy → callbacks typed `any` / peer mismatches. After a major bump, check `npm explain <pkg>` and make sure a single copy lives at the root (drop the nested lock entries + `npm install`).
- **Electron 42+** no longer downloads the binary on `postinstall`: run `node node_modules/electron/install.js` once after a fresh install (or `npx install-electron`). **Electron 44** requires macOS 13+. On macOS, notifications go through `UNNotification`, so on the **unsigned** `.dmg` `new Notification()` from the main process emits `failed` instead of showing — signing fixes it; Windows is unaffected.

### `gitCapture` helper

`backend/src/index.ts:gitCapture(cwd, args, timeoutMs = 5000)` — wraps `git -C <cwd> <args>` with timeout + graceful error handling. Returns `{ok, out}`. Treats exit 0 OR 1 as `ok` (the 1 case covers `check-ignore` with no match — not an error). Use this instead of bare `spawn('git')` for any read-only git query in worktrees. Avoids PTY hangs in slow/big repos.

### i18n

Rule: any user-facing string MUST live in `frontend/src/lib/i18n.ts` (both `es` and `en`) and be consumed via `useT()`. No exceptions.

| Counts | Doesn't count |
|---|---|
| JSX text, `placeholder`, `title`, `aria-label`, `alt`, toasts, confirms, alerts, tooltips, fallback error messages | `console.*`, internal backend logs, IDs, paths, URLs, MIME types, event names, CSS class names, technical codes used as labels (`OPEN`, `MERGED`, `HARD RESET`) |

- Namespaces by feature: `git.*`, `commit.*`, `push.*`, `prs.*`, `branch.*`, `dock.*`, `browser.*`, `server.*`, `settings.*`, `dash.*`, `detail.*`, `time.*`, `common.*`, etc.
- Sub-keys: `.title`, `.sub`, `.label`, `.placeholder`, `.btn`, `.btn.*`, `.err.*`, `.confirm.*`, `.loading`, `.tooltip`. Kebab-case.
- Interpolation with `{{var}}`: `tr('git.commit.count', { count: 5 })`.
- Pluralization: separate keys `_one` / `_many` (and `_zero` when applicable).
- Reuse via `common.*` for cross-feature strings.

Workflow when adding a component:

1. Plan keys, add to `i18n.ts` per namespace.
2. `import { useT } from '@/hooks/useI18n'`, `const tr = useT()`.
3. Every visible string through `tr('namespace.key')`.
4. Run `npm run check:i18n` before commit.

For lang-sensitive strings outside React components (e.g. `formatRelTime`), follow the pattern in `frontend/src/components/GitPanel/shared.tsx`: pure fn taking explicit `lang` + `useFormatRelTime()` hook returning the wrapper with the active lang.

Enforcement: `scripts/check-i18n.mjs` regexes `frontend/src/**/*.{ts,tsx}`, exits 1 on hardcoded Spanish in JSX or known UI attributes. Allowlist: `scripts/.i18n-allowlist` — `path:fragment` per line for escape hatches. Files currently on the allowlist as visible tech-debt (not bugs — clean them gradually): `App.tsx`, `DiffViewer`, `PullRequestsList`, `SkillsPicker`, `GitPanel/ResizableSplit`. ~600+ keys already in `i18n.ts` across `auth.*`, `nav.*`, `dashboard.*`, `settings.*`, `server.*`, `browser.*`, `git.*`, `prs.*`, `commit.*`, `branch.*`, `discard.*`, `dock.*`, `time.*`, etc.

Backend errors: backend returns `{ok:false, code:'STABLE_CODE', message:'…'}`, frontend `translateBackendError(code)` in `backend-errors.ts`. New `AppError` → add `code` to the `berr.*` dictionary in `i18n.ts` with both languages.

---

<a id="preflight"></a>
## 18. Pre-flight checklist (PR gate)

If any fails, the PR is not ready.

1. `cd frontend && npx tsc --noEmit` → 0 errors
2. `cd backend && npx tsc --noEmit` → 0 errors
3. `npm run check:i18n` → 0 hits
4. `npm run web` boots; frontend loads; login works
5b. Terminales de agente. Abrir una burbuja nueva de Codex y comprobar que la pestaña seleccionada corresponde a ese agente. Elegir otra pestaña de agente y reiniciar Eco. Al abrir la misma burbuja se recupera la selección local. Una shell de `+ Nueva` no cambia la preferencia. En Codex, comprobar que se recupera el último chat del worktree incluso tras interrumpir el primer turno, sin enviar el mensaje de nuevo. Si falta el CLI se muestra el aviso de instalación. En Claude se conserva `/resume`.
6. ServerPanel single: `echo hola` → starts → idle (echo exits) → no crash
7. ServerPanel dual: toggle on, valid commands → backend boots first, frontend follows with correct `API_PORT`
8. Browser panel: navigate to `localhost:7100/health` → JSON → switch tab → return → no reload
9. `npm run dmg` produces `.dmg` without errors; bundle contains `Resources/mcp-server/dist/index.js`
10. Installed .app launches; login works.
11. Dev server persistence: with a server running, kill backend → `~/.eco/dev-sessions.json` has the entry → relaunch backend → server appears as running
12. Git tab: in a worktree-bubble, open Git → cycle the 3 sub-tabs (Changes/History/PRs) with no console errors. Cherry-pick a commit → green. Trigger cherry-pick with conflict → `OpInProgressBanner` appears → Abort → state clean. Reset hard requires typing `HARD RESET`. PRs sub-tab requires `gh` installed (`which gh` from terminal); without it, `pr.gh_missing` is the expected error.
13. Language toggle: Settings → EN; cycle Dashboard / AgentDetail / Git / Server / Browser — no Spanish leftover. Back to ES — no English leftover.

---

<a id="build"></a>
## 19. Build & packaging

> **macOS** below. For the **Windows NSIS `.exe`** build (`npm run dist:win`), the
> electron-builder JS config, the native-prebuild filtering per target, the
> `prepare-backend` hoisted-install fix, and every Windows gotcha (claude CLI
> resolution, `buildSafeEnv` env keys, single-instance lock, the `icon.ico`
> generator, install/SmartScreen notes), see **Appendix E**. Both share
> `npm run build:all`; only the final `electron-builder` target differs.

### Auto-update (electron-updater → GitHub Releases)

The packaged app self-updates against the **public** repo `Sergiocr16/eco` via `electron-updater` (config: `publish` block in `electron-builder.config.cjs`). Wired in `electron/main.cjs` (`setupAutoUpdater`, IPC `eco:check-updates` / `eco:install-update`, gate `UPDATES_ENABLED = app.isPackaged && process.platform === 'win32'`), `electron/preload.cjs` (bridge), `frontend/.../UpdateBanner.tsx` + `Settings.tsx:UpdatesRow`. Public repo → no runtime token needed to download.

- **Windows only** for now. **macOS auto-update is inert**: electron-updater requires a signed + notarized app (`identity:null` today). To enable later: Developer ID cert + `afterSign` with `@electron/notarize`, then flip `UPDATES_ENABLED` to include darwin (the `zip` mac target is already in the config).
> **Un tag no publica solo si el provider queda en `draft`.** El default de
> electron-builder es `releaseType: 'draft'`, y `electron-updater` lee la última
> release **publicada**. v1.0.4 y v1.0.5 se subieron en borrador y los usuarios
> siguieron en v1.0.3 sin señal de error. Ahora `electron-builder.config.cjs`
> fija `releaseType: 'release'` explícito. Chequeo post-tag: `gh release list`
> debe mostrar la versión nueva como `Latest`, no como `Draft`.

> **Los releases de CI necesitan los secrets `VITE_FIREBASE_*`.** La config web de
> Firebase se hornea en el bundle en build-time; el `.exe` llega a una máquina sin
> `frontend/.env.local`. Sin los secrets, el bundle sale sin Firebase y el usuario
> ve "Firebase no está configurado" al abrir. **Pasó de v1.0.1 a v1.0.4** (el
> workflow nunca las tuvo y el build no se quejaba). Desde v1.0.5 el guard de
> `frontend/vite.config.ts:assertFirebaseConfigured` valida **forma** (no solo
> presencia — un secret cargado como `-` pasaba el check de "no vacío") y hace
> fallar el build. Los 6 secrets viven en Settings → Secrets → Actions.

- **Release flow — automated (preferred)**: the GitHub Actions workflow `.github/workflows/release-win.yml` (runner `windows-latest`) builds + publishes on a **tag push `v*`** or manual dispatch. To cut a release: bump the version in `electron/package.json` (keep root `package.json` in sync), commit, then `git tag vX.Y.Z && git push origin vX.Y.Z`. CI runs `npm run build:all` + `electron-builder --win nsis --publish never` (electron-builder **builds only**; `--publish never` must be explicit because in CI the default is `onTagOrDraft`, which tries to publish and aborts the whole build without `GH_TOKEN`; `latest.yml` is still generated because the config has a `publish` provider) and then a `gh release upload --clobber` step uploads `Eco-Setup-<v>.exe` + `.blockmap` + `latest.yml` to the GitHub Release `vX.Y.Z` (created if missing). A final step fails the job unless the three assets are in state `uploaded` and the release is not a draft. The tag version MUST match `electron/package.json` (the updater compares `app.getVersion()` against `latest.yml`).
- **Release flow — manual (local, on a Windows machine)**: `export GH_TOKEN=<PAT with repo scope>`, then `npm run release:win` (electron-builder's own uploader — see the warning below; verify the assets afterwards).

> **electron-builder's GitHub uploader creates TWO releases for the same tag and splits the assets between them.** v1.0.15 and v1.0.16 (tag-push run) published with `--publish always`: the log shows `publishing` twice for the same version (two publisher instances, each lazily calling `createRelease` at the same instant, and GitHub happily creates two release objects with the same `tag_name`, ids N and N+1). The `.blockmap` landed on one, the `.exe` + `latest.yml` on the other, the second instance logged `overwrite published file … already exists` for the duplicates, and the job ended green. `https://github.com/Sergiocr16/eco/releases/download/v<v>/latest.yml` resolves to only ONE of the two (the lower id), so it 404'd and Windows clients silently stayed on the previous version. Check with `gh api repos/Sergiocr16/eco/releases --jq '.[] | select(.tag_name=="v<v>") | (.id|tostring) + " " + ([.assets[].name]|join(","))'` — one line per tag is the healthy state. That is why CI now builds with `--publish never` and uploads with `gh` (one `gh release create` per tag, `--clobber` on reruns). The `win.artifactName` is `Eco-Setup-${version}.${ext}` (no spaces) so the local file name, the uploaded asset name and the `url` inside `latest.yml` are the same string. Post-tag check: `curl -sL https://github.com/Sergiocr16/eco/releases/download/v<v>/latest.yml | head -1` must print `version: <v>`.

> **PROCESS — suggest a Windows release after shipping changes**: whenever a change lands that should reach users (a version bump, a merge to `main`, or any edit to the packaged app — `electron/main.cjs`, `preload.cjs`, `backend/`, `frontend/`), **remind Sergio of the Windows release steps** so the update actually ships through auto-update: bump `electron/package.json` (+ root), commit, `git tag vX.Y.Z && git push origin vX.Y.Z` → the `release-win` workflow publishes it. Do NOT bump/tag/push automatically (no auto-commit rule) — just surface the suggestion. Until a release is cut and published, installed Windows apps stay on the old version. (macOS still ships by hand — auto-update there is inert until signing.)
- **Bundling gotcha**: `electron-updater` is a **prod** dependency of `electron/package.json` so it lands in `app.asar`. Verify after a build: `npx asar list release/win-unpacked/resources/app.asar | grep electron-updater` (else the main process throws `Cannot find module` at boot). Running `npm install` at root prunes the standalone `backend/node_modules` — re-run `npm run build:all` before packaging.

### Clean build for the .dmg

```bash
# 1) Node 20
source ~/.nvm/nvm.sh && nvm use 20.20.2

# 2) If you touched the Swift CLI, rebuild it
./electron/native/build.sh

# 3) If a previous build left the DMG volume mounted, detach it
hdiutil detach -force "/Volumes/Eco 1.0.0" 2>/dev/null || true

# 4) Clean build of the .dmg
pkill -9 -f "Eco" 2>/dev/null
rm -rf release frontend/dist backend/dist
npm run dmg
# Expected output:
#   release/Eco-1.0.0-arm64.dmg    (~112 MB)
#   release/mac-arm64/Eco.app      (~296 MB installed)
```

> Step 3 (`hdiutil detach`) bites repeatedly — DMG volumes left mounted from a previous build block the next `electron-builder` run with a cryptic error.

### Bundle filters (electron/package.json)

`build.extraResources.filter` aggressively excludes everything not needed at runtime:

| Filter | Saves |
|---|---|
| Multi-arch `node-pty` prebuilds — only `darwin-arm64` kept (ripgrep needs no filter: `@vscode/ripgrep` installs only the host platform's package, ~4.5 MB) | −59 MB node-pty (arm64-linux, x64-darwin, x64-linux, x64-win32 dropped) |
| `bip39/src/wordlists/` except `english.json` | −300 KB |
| `typescript/`, `esbuild/`, `tsx/`, `@types/`, tests, docs, CHANGELOGs | several MB |

Plus:

- `mac.target.arch = ["arm64"]` — only Apple Silicon.
- `mac.electronLanguages = ["en", "es"]` — discards 54 `.lproj` packs from the Electron Framework.
- `icon.icns` regenerated with `iconutil` from a clean PNG (892 KB → 321 KB).

> **If you add a new heavy dep**: check if it ships prebuilds or vendor binaries for archs we don't use (linux, win32, x64-darwin). Filter them explicitly here. Otherwise the .dmg re-bloats silently.

### Reinstall the .app — INFALLIBLE recipe

Every step is load-bearing. Skipping order = you see the old version and blame the build.

```bash
# 1) KILL all previous instances. `open` on an already-running .app only brings it to the front.
pkill -9 -f "Eco.app" 2>/dev/null
sleep 1

# 2) DELETE the installed .app before copying. ditto over an existing .app can mix old + new files.
rm -rf /Applications/Eco.app

# 3) Copy the new one
ditto release/mac-arm64/Eco.app /Applications/Eco.app

# 4) Strip macOS quarantine
xattr -dr com.apple.quarantine /Applications/Eco.app

# 5) Launch
open /Applications/Eco.app

# 6) If user still sees the old bundle → renderer cache (see Appendix B)
```

`ditto` preserves perms + xattrs better than `cp -R`.

### Verify a build

```bash
# Swift CLI present

# BOTH macOS permission strings in Info.plist
/usr/libexec/PlistBuddy -c "Print :NSMicrophoneUsageDescription" \
  release/mac-arm64/Eco.app/Contents/Info.plist
/usr/libexec/PlistBuddy -c "Print :NSSpeechRecognitionUsageDescription" \
  release/mac-arm64/Eco.app/Contents/Info.plist

# main.cjs has the permission handler
strings release/mac-arm64/Eco.app/Contents/Resources/app.asar | grep -i setPermissionRequestHandler

# Frontend bundle hash (changes on every real build)
ls release/mac-arm64/Eco.app/Contents/Resources/frontend/dist/assets/App-*.js

# Verify a specific change made it into the bundle (minifier renames vars; grep literal strings)
grep -c '"<unique-string-from-your-change>"' \
  /Applications/Eco.app/Contents/Resources/frontend/dist/assets/App-*.js
# >= 1 means the bundle is correct; if app still shows old behavior → renderer cache
```

> If a rebuild produces the SAME bundle hash (`App-XXXX.js` unchanged), Vite's content-addressed output didn't see a real change — your edit didn't reach the build, or it was reverted.

---

<a id="errors"></a>
## Appendix A: Common errors → fixes

| Symptom | Root cause | Fix |
|---|---|---|
| `failed to fetch` on login (browser) | `.env.local` with stale absolute URL or wrong port | `VITE_ECO_BACKEND=` empty, restart Vite |
| `ECONNREFUSED 127.0.0.1:7050` in Vite proxy logs | Backend down | Relaunch `ECO_PORT=7050 npm --workspace backend run dev` |
| `Port 7000 in use` (dev) | AirPlay Receiver (ControlCenter) | Turn off in Settings, or use `:7050` (default) |
| .app boots but can't reach backend | Another Eco backend dev listening on 7100 | `pkill -9 -f Eco`, `lsof` check, relaunch |
| Mic doesn't activate in .dmg | (a) macOS permissions not granted / (b) `setPermissionRequestHandler` missing / (c) `NSMicrophoneUsageDescription` missing | Verify all 3. `tccutil reset Microphone com.aditum.eco` to re-prompt. |
| Listening animation but no transcription | (a) Backend crash in endpoint (check log) / (b) AVFoundation can't decode the format | Check `[voice/transcribe-blob]` log. If CT is webm → switch to WAV PCM. |
| `__dirname is not defined` in backend | Backend is ESM | `path.dirname(new URL(import.meta.url).pathname)` |
| BrowserPanel reloads every N seconds | `<webview>` recreated by parent re-render with inline callbacks in deps | Move callbacks to `cbRef`, remove from deps |
| ServerPanel: status `starting` forever | `READY_RE` doesn't match the framework's output | Add the pattern to the regex in `dev-server.ts:244` |
| Dev servers lost on close/recompile | Missing persistence | Already implemented via `~/.eco/dev-sessions.json` + pgid re-adopt |
| Dashboard doesn't show active servers | Snapshot arrives before Dashboard subscribes | Initial seed via `GET /dev/active` (already implemented) |
| `Cannot find module 'browser-sync-client/...'` | User project's `node_modules` broken (NOT Eco) | `cd <project>; npm install` |
| BranchPicker dirty dialog in the wrong place | `position:fixed` trapped by transform ancestor | `createPortal(node, document.body)` |
| `./mvnw: No such file` on server start | Bubble points at workspace PARENT (folder of repos), not a repo | Change the bubble's workspace to the right repo |
| FilesPanel `/file/save` 409 conflict | Agent or external editor mutated file under us | Reload / Overwrite dialog (already wired) |
| GitHub PR list empty despite PAT saved | Token lacks `repo` scope | Re-create PAT with `repo` + re-save |

---

<a id="debug"></a>
## Appendix B: Debug commands + reading order

### Debug commands

```bash
# Eco processes
ps aux | grep -i "Eco" | grep -v grep

# Ports held by Eco
lsof -nP -iTCP -sTCP:LISTEN | grep -E "Eco|7050|7100|5173"

# Token alive?
cat ~/.eco/token | head -c 30

# Persisted dev sessions
cat ~/.eco/dev-sessions.json | jq

# .app backend responding?
curl -s http://127.0.0.1:7100/health

# Dev backend?
curl -s http://127.0.0.1:7050/health

# Authed endpoint test
TOKEN=$(cat ~/.eco/token) curl -s \
  -H "Authorization: Bearer $TOKEN" -H "X-Eco-Client: 1" \
  http://127.0.0.1:7050/info | jq

# Installed .app Info.plist
/usr/libexec/PlistBuddy -c "Print :NSMicrophoneUsageDescription" \
  /Applications/Eco.app/Contents/Info.plist

# Reset macOS mic + speech perms
tccutil reset Microphone com.aditum.eco
tccutil reset SpeechRecognition com.aditum.eco

# List active worktrees
ls -ltd ~/.eco/worktrees/*/

# Orphan eco/ branches in a repo
git -C <repo> branch | grep eco/

# Launch installed .app from terminal to see logs
/Applications/Eco.app/Contents/MacOS/Eco > /tmp/eco-app.log 2>&1 &
tail -f /tmp/eco-app.log

# Verify a build (minifier renames vars; grep literal strings)
grep -c '"<unique-string-from-your-change>"' \
  /Applications/Eco.app/Contents/Resources/frontend/dist/assets/App-*.js
# >= 1 means the bundle is correct; if app still shows old behavior → renderer cache
```

### Renderer cache reset (rare)

WARNING: wipes login session (`eco.session`), browser URLs, active tabs, etc. Does NOT touch `~/.eco/user.json` or `~/.eco/dev-sessions.json`. **Never run this unless Sergio explicitly asks** (see §2 — a normal reinstall does not need it).

```bash
rm -rf "$HOME/Library/Application Support/Eco/Cache" \
       "$HOME/Library/Application Support/Eco/Code Cache" \
       "$HOME/Library/Application Support/Eco/GPUCache" \
       "$HOME/Library/Application Support/Eco/DawnGraphiteCache" \
       "$HOME/Library/Application Support/Eco/DawnWebGPUCache" \
       "$HOME/Library/Application Support/Eco/Service Worker" \
       "$HOME/Library/Application Support/Eco/Local Storage" \
       "$HOME/Library/Application Support/Eco/Session Storage"
open /Applications/Eco.app
```

### Recommended reading order in the repo

To understand features without flailing:

- **Persistent PTY**: `backend/src/pty-server.ts` (ring buffer + reattach)
- **Commit with AI**: `backend/src/git-ops.ts:commitSuggest` (calls `claude -p`)
- **WS reconnect**: `frontend/src/hooks/useEcoSocket.ts` — backoff + activeBubbleId tracking
- **Worktree manager**: `backend/src/worktree-manager.ts` — prune cron + auto-recovery on conflicts
- **Dashboard graph**: `Dashboard.tsx` ~1190–1500 — SVG animations, particles, satellite pulses
- **Theme system / UI v2** (branch `feat/rediseno-v2`): only two themes, `light` and `dark` (+ `system`), flat surfaces `bg → sheet → card → raised`, no glass or blur. **`DESIGN.md` at the repo root is the standard** (tokens, class catalog, dialog anatomy, mobile rules, don'ts) — read it before touching UI. The look lives in `frontend/src/design/eco.css` (CSS variables on `<html>` + shared `eco-*` classes) with thin wrappers in `design/primitives.tsx`; inline style only for dynamic values. `useTokens()` still returns the same values for xterm/CodeMirror. No uppercase text anywhere. Old theme ids migrate to light/dark. **The Dashboard graph** lives in `frontend/src/components/AgentGraph/` with its own flat palette (`palette.ts`, per light/dark): eco → project → (group) → agent → satellites, one `requestAnimationFrame` loop for camera, fades and breathing (`useGraphMotion.ts`), double-click a project to zoom into it. The layout engine (`layout.ts`) is the old orbit math with distances scaled by `LAYOUT_K`. Claude theme sync is fixed (light → `github-light`, dark → `graphite`); `ClaudeThemePicker` and `prefs.claudeThemes` are gone.
- **Sidebar + agent hub**: `AppSidebar.tsx` is 228px (nav + agents grouped by workspace + account), collapsible to 78px (`eco.sidebar.collapsed`, closed groups in `eco.sidebar.closed_groups`). The agents live in ONE place: Settings → General → "Agents position" writes `eco.dock.enabled` (`'1'`/unset = bottom `BubbleDock`, sidebar only navigates; `'0'` = sidebar lists the agents, no dock) and dispatches `eco:dock-pref-change`. `DashboardRail` was removed. In the agent detail a collapsed side panel becomes context chips in the tab row (`ContextChips`).
- **Dialogs**: `eco-scrim` > `eco-dialog` (head with tile + title + close, sections, foot with hint + actions), portaled to `document.body`; bottom sheet on phones. Reference: `NameAgentDialog` in `Dashboard.tsx`.
- **FilesPanel security**: `backend/src/fs-paths.ts:resolveSafePath` — single chokepoint for path validation
- **Notes summarizer**: `backend/src/notes-summary.ts` — slimming + claude-p spawn + 3-section prompt

<a id="mcp-appendix"></a>
## Appendix C: External MCP server (Claude Code)

Paquete standalone en `mcp-server/` que expone tools MCP por stdio para
que Claude Code (u otro cliente MCP) pueda crear bubbles en Eco desde
cualquier terminal o sesión.

### Dónde está documentado (para que cualquier Claude lo encuentre)

1. **`mcp-server/src/index.ts:INSTRUCTIONS`** — el manual de uso que el server
   manda al cliente MCP al conectar (`Server` option `instructions`); Claude Code
   lo muestra al modelo junto con las tools en cada sesión. Flujo típico,
   estados, reglas. **Si cambiás el comportamiento de una tool, actualizá esto.**
2. Las `description` de cada tool en `mcp-server/src/tools.ts` (lo que el
   modelo lee al decidir qué llamar).
3. `mcp-server/README.md` — referencia humana de tools, args, instalación.
4. `~/.claude/CLAUDE.md` de Sergio (global, todos los proyectos) — tabla
   resumen "MCP de Eco" con reglas de uso.
5. Esta sección — arquitectura, endpoints y decisiones.

### Tools (v1.6 — 49 tools)

Todas validan el id contra el snapshot (`bubble.invalid_id` / `bubble.not_found`)
y el dueño (`bubble.not_owner`, salvo admin). Las que cambian estado las aplica
la **UI del dueño** (si no hay cliente WS del dueño → `409 eco.no_clients`).

| Tool | Endpoint | Qué hace |
|---|---|---|
| `create_bubble` | `POST /bubble/create` | Crea la bubble (worktree + `open_bubble` a la UI). Con `initial_prompt` arranca el PTY server-side y tipea el prompt. `agent` hereda del caller. |
| `list_bubbles` | `GET /bubbles` | Lista con `running`/`busy` (PTY vivo) y nombres de categorías. `include_archived`, filtro por `workspace`/`category`. |
| `get_bubble` | `GET /bubble/status` | Estado exacto (`archived`/`offline`/`working`/`waiting_permission`/`waiting_input`/`idle`), terminales, dev servers, transcript (último mensaje del agente), git (rama, ahead/behind, archivos cambiados, último commit, PR), cola del terminal sin ANSI. |
| `read_bubble_conversation` | `GET /bubble/transcript` | Últimos N turnos Usuario/Agente desde el transcript de Claude Code (funciona con el agente offline). `include_tools` lista cada tool con input/resultado resumidos. Codex → cola del PTY. |
| `send_to_bubble` | `POST /bubble/send` | Tipea un prompt (multilínea = un solo mensaje, bracketed paste). Arranca el PTY si hace falta y espera a que el CLI esté listo. **Confirma la entrega** contra el transcript (`delivered`); si no aparece devuelve la pantalla. `wait_s` encadena `/bubble/wait`. |
| `wait_for_bubble` | `POST /bubble/wait` | Espera a que el terminal se aquiete (`timeoutMs` ≤ 600 s) y devuelve el status. |
| `answer_bubble` / `interrupt_bubble` | `POST /bubble/keys` | Teclas con nombre (`enter`, `esc`, `up`, `down`, `tab`, `ctrl_c`, …) o texto corto + Enter. `409 pty.not_running` sin PTY. |
| `close_bubble` | `POST /bubble/request-close` | `archive_bubble` (default) o `delete_bubble` (`permanent`) a la UI del dueño; confirma vía sync. |
| `rename_bubble` / `focus_bubble` | `POST /bubble/rename` / `POST /bubble/focus` | `rename_bubble` / `focus_bubble` a la UI. `focus_bubble` acepta `tab` (terminal/git/browser/server/files/notes), `git_view`, `file` y `url`; `App.tsx:focusFromRemote` los aplica tras el doble rAF y deja colas para paneles que montan después (`browser-pending.ts`, `pending-file.ts`, `eco.git.subtab.<id>`). |
| `navigate_eco` | `POST /ui/navigate` | `client_action navigate {screen, view?}`: dashboard (grid/kanban/graph vía `eco:dashboard_view`), archived, settings, admin, folders, files. |
| `set_bubble_category` / `list_categories` | `POST /bubble/categories` / `GET /categories` | Por nombre (case/acento-insensible) o id; `mode` set/add/remove/clear. Inexistente → `category.not_found` con la lista; no se crean desde el MCP. |
| `list_groups` / `create_group` / `update_group` / `delete_group` / `archive_group` / `set_bubble_group` | `GET /groups` / `POST /group/save` / `POST /group/delete` / `POST /group/archive` / `POST /bubble/group` | Grupos de agentes (ver "Groups" en §4). Por nombre o id. `create_bubble { group }` y `set_bubble_group` crean el grupo si no existe (`ensureGroup`); `delete_group` solo lo disuelve; `archive_group` archiva el grupo con todas sus bubbles (`restore: true` lo revierte). Todo se delega a la UI (`upsert_group` / `delete_group` / `archive_group` / `set_bubble_group`) y se confirma con `waitForSnapshot`. |
| `dev_server` | `POST /bubble/dev` | start/stop/restart/status con el comando del workspace (`workspace-config`); dual arranca backend → frontend. Sin config → `409 dev.not_configured`. |
| `list_workspaces` | `GET /mcp/workspaces` | Carpetas permitidas + ramas base + dev server configurado + nombres de sus variables de entorno. Para `create_bubble` sin cwd (claude.ai). |
| `workspace_server` | `POST /mcp/workspace-server` | Muestra o cambia (merge parcial) los comandos del dev server de una carpeta: `dual`, `main`/`frontend`/`backend`, `alts` por rol (mezclado por rol: un rol que no viene conserva sus alternativas). Avisa de modo dual incompleto y de puertos fijos. Mismo `workspace_config_changed` que `workspace_env`. Settings → Carpetas → Dev server muestra un prompt copiable (`components/WorkspaceSetupPrompt.tsx`, clave `settings.srv.prompt.body`) para que cualquier agente analice el repo, quite puertos fijos y cargue comandos + variables con estas dos tools. |
| `workspace_env` | `POST /mcp/workspace-env` | get/set/unset/replace de `server.env` de una carpeta (path o nombre único). Valida nombres y caps con `workspace-config.ts:envKeyProblem` y rechaza todo el pedido si alguno es inválido (no descarta en silencio). Valores enmascarados salvo `reveal`. Emite `workspace_config_changed` por `/ws` y el frontend re-hidrata (`hydrateWorkspaceConfig`), así Ajustes → Carpetas refleja el cambio. |
| `list_attention` | `GET /mcp/attention` | Estado real (`buildBubbleStatus`) de cada bubble con terminal, ordenado: espera permiso (con la pantalla) → terminó (último mensaje) → trabajando. |
| `restore_bubble` | `POST /bubble/restore` | `client_action unarchive_bubble` a la UI; confirma vía sync. |
| `bubble_git` | `POST /bubble/git` | Git sobre el worktree sin pasar por el agente: status, branches, log, commit (sin mensaje → `suggestCommitMessage`), push, pull, fetch, checkout, merge, pr_status, pr_create (`git-ops.ts:createPullRequest`, `gh pr create`), pr_merge. |
| `bubble_files` | `POST /bubble/files` | tree / read (por líneas) / search en el worktree; `resolveSafePath` en todo. |
| `run_in_bubble` | `POST /bubble/exec` | Comando de shell de una vez en el worktree (`shellRun` + `buildSafeEnv` + identidad de GitHub del dueño), timeout ≤ 600 s, salida = últimos 100 KB, máx. 3 a la vez. No toca el PTY del agente. |
| `bubble_notes` | `POST /bubble/notes` | list / add (viven en Firestore → `client_action notes_request` + respuesta de la UI en `POST /ui/reply`, `ui-requests.ts`) y summarize (`summarizeBubble`, opcionalmente guardado como nota). |
| `get_dev_logs` | `POST /bubble/dev-logs` | Últimas N líneas del log del dev server por rol, sin ANSI. |
| `get_bubble_diff` | `POST /bubble/diff` | Diff del worktree vs HEAD (stat + diff + untracked) o de un archivo (`fileDiff`). |
| `browser_open` / `browser_navigate` / `browser_snapshot` / `browser_get_text` / `browser_click` / `browser_type` / `browser_press` / `browser_select` / `browser_wait_for` / `browser_eval` / `browser_screenshot` / `browser_console` / `browser_network` / `browser_tabs` / `browser_tab_new` / `browser_tab_select` / `browser_tab_close` | `POST /bubble/browser {op}` | Manejan el navegador de la bubble en Eco (el `<webview>` del tab Navegador). Ver "Navegador de la bubble" abajo. |

### Navegador de la bubble (tools `browser_*`)

Para que un agente (p.ej. `/aditum-smoke-run`) maneje el navegador que el usuario ve dentro de Eco, sin Chrome externo ni puertos de depuración.

```
MCP ──POST /bubble/browser──▶ backend (browser-bridge.ts) ──WS /ws/browser──▶ main de Electron (browser-automation.cjs) ──webContents.debugger──▶ <webview>
```

- **Registro**: `SmartBrowserView` (prop `automation`, la pasa `BrowserPanel` → `TabContent`) registra cada webview con `{bubbleId, tabId, active}` por IPC `eco:browser-target` en cada `dom-ready` y lo da de baja al desmontar; el main valida que `hostWebContents` sea el que llama y limpia al `destroyed`.
- **Puente**: el main abre `ws://127.0.0.1:<port>/ws/browser` con subprotocolo `eco.machine.<~/.eco/token>` y reconecta cada 2 s (funciona igual en dev y empaquetado). El backend rechaza cualquier upgrade con `Origin` (los navegadores siempre lo mandan) y acepta una sola conexión. Sin puente → `409 browser.unavailable` (modo web / tailnet).
- **Abrir**: si la bubble no tiene webview (o la op es `open`), el backend emite `client_action open_browser {id, url?}` al dueño; `App.tsx` abre la bubble + tab Navegador (solo en Electron; una bubble en ventana aparte la resuelve `SoloBubbleShell`) y espera hasta 15 s a que aparezca el webview. `lib/browser-pending.ts` guarda el pedido si el `AgentDetail`/`BrowserPanel` todavía no montó (un evento del bus emitido antes del montaje se perdía).
- **CDP**: el debugger se adjunta en la primera op sobre el webview (comparte la sesión con el override de safe area); desde ahí se capturan consola (`Runtime`/`Log`, ring 1000) y red (`Network`, ring 1500, cuerpos bajo demanda con `Network.getResponseBody`). Cada entrada lleva un `seq`; el `cursor` que devuelven todas las ops sirve de marca para `since`. Los clics son `Input.dispatchMouseEvent` de CDP (trusted). **El teclado NO va por CDP**: `Input.dispatchKeyEvent` / `Input.insertText` no llegan a la página de un `<webview>` (verificado en Electron 44, con y sin foco), así que `type` usa `webContents.insertText` y `press` usa `webContents.sendInputEvent` (`keyDown`/`char`/`keyUp`); la selección/borrado previo lo hace la página (`prepare` en el page lib). Primitivas en `electron/browser-input.cjs`. El código que corre dentro de la página (snapshot con refs `data-eco-ref`, resolución por ref/selector/texto, foco, `<select>`, esperas) vive en `electron/browser-page-lib.cjs` y se inyecta como texto.
- **Throttling**: con Eco tapada por otra app Chromium no produce frames: las capturas tardan ~10 s o no vuelven y el screencast queda mudo. Mientras un agente opera un webview (o alguien lo mira por el espejo) se apaga `setBackgroundThrottling` **del webview y de su `hostWebContents`** — con solo el webview no alcanza (medido) — y se reenciende tras 60 s sin ops (`keepAwake`).
- **Un solo navegador, el del escritorio.** El agente SIEMPRE maneja el `<webview>` de la app de escritorio; el iframe de un cliente web no se puede automatizar igual (otro origen: sin clics trusted, sin red, sin capturas). Para que un cliente remoto (iPad / web por la tailnet) vea y toque esa misma pestaña existe el **espejo**: `electron/browser-mirror.cjs` hace `Page.startScreencast` (jpeg q55, tope 1600 px, ack demorado 90 ms = control de flujo) y manda `mirror_frame` / `mirror_state` por el puente; `backend/src/browser-mirror.ts` los reparte por `/ws/browser-view?bubble=<id>` (auth `eco.idtoken.<jwt>`, solo el dueño de la bubble, frames descartables si el cliente va lento) y devuelve el input del cliente (`mirror_input`: clic, mouse, rueda, texto, teclas) que el main inyecta en el webview. El screencast corre solo mientras hay alguien mirando (primer viewer lo enciende, el último lo apaga; el main lo corta si pierde el puente). **Sin franjas**: el cliente manda el tamaño de su panel (`viewport {w,h}`, debounce 250 ms, gana el último que mira), el main lo reparte a las ventanas por IPC `eco:mirror-fit {bubbleId, tabId, w, h}` (`w: 0` = limpiar) y el `BrowserPanel` del escritorio (`lib/mirror-fit.ts:useMirrorFitRatio` → `DeviceFrame mirrorRatio`) dibuja el `<webview>` con el ancho del panel y el alto en la proporción del panel remoto, achicado con `transform` para entrar. Tiene que cambiar el tamaño REAL del webview: `Emulation.setDeviceMetricsOverride` con `width: 0` cambia el layout pero no el tamaño de la vista, y los frames del screencast seguían con la proporción vieja (probado y descartado). Solo con el preset escritorio (un preset de dispositivo ya fija su tamaño). Se limpia cuando se va el último viewer o se cae el puente. Mientras alguien mira, el escritorio ve la página achicada con bandas a los lados. Frontend: `components/BrowserPanel/BrowserMirror.tsx`, montado por `BrowserPanel` cuando `!window.electronAPI`; se enciende solo con el aviso `browser_activity` (el backend lo emite al dueño en cada op, máx. 1 cada 3 s; `lib/browser-pending.ts:noteBrowserActivity` lo recuerda 90 s para paneles que montan después) o con el botón del agente en la barra, y "Mi vista" vuelve al iframe local. `open_browser` en un cliente web abre la bubble + tab Navegador en modo espejo.
- **Pestañas** (`tabs` / `tab_new` / `tab_select` / `tab_close`): son estado del `BrowserPanel` del escritorio, así que el backend emite `client_action browser_tab {op, tabId, url?, isolated?}` (id generado por el backend, `agent_<hex>`), el panel la aplica (`eco:browser_tab`) y el endpoint espera a que el webview aparezca activo en el registro del main. Los clientes remotos las ven en la tira de pestañas del espejo (`mirror_state`). Las respuestas de `open` / `tabs` / `tab_*` traen `view {driver:'desktop', mirrorViewers, uiClients}` y la tool lo dice en texto.
- **Una op a la vez por bubble** (cola en el main) y timeout por op (20 s; 125 s navigate/wait_for).
- **En segundo plano**: `open_browser` nunca trae la bubble al frente. Si no es la que está a la vista, `App.tsx` la monta (`visitedBubbleIds`) y la marca en `agentBrowserIds`: su contenedor queda con `display:flex` + `opacity:0` + `inert` en vez de `display:none`, así el webview conserva su tamaño y admite clics y capturas. Para mostrársela al usuario está `focus_bubble`. Una bubble en ventana aparte tampoco se enfoca.

### Conector público para claude.ai (Tailscale Funnel + OAuth)

Settings → Integraciones → **Conector para claude.ai** (toggle, default OFF). Para usar las mismas tools desde claude.ai / la app de Claude como **conector personalizado**, que exige una URL pública HTTPS y OAuth.

- **Qué queda en internet**: SOLO `mcp-server/dist/http.js`, un proceso aparte que lanza el backend (`backend/src/mcp-public.ts`) en `127.0.0.1:<puerto libre>` y publica con Funnel en `:443` de un **nodo de Tailscale aparte, `eco-mcp`** (`backend/src/ts-mcp-node.ts`). Expone `/mcp` (Streamable HTTP, stateless: un `Server` por request, `createEcoServer()` de `server.ts`, compartido con stdio) + los endpoints OAuth. El backend nunca se publica. Las tools llaman al backend local con el token de máquina, igual que el stdio.
- **Por qué un nodo aparte y NUNCA Funnel en la Mac**: con Funnel prendido, Tailscale publica el nombre del nodo en el DNS público apuntando a sus relays. Los dispositivos de la tailnet que no resuelven por MagicDNS (Private Relay, DNS seguro del navegador) dejaron de llegar a Eco en `https://<mac>.ts.net` (pasó con Funnel en `:8443` de la Mac). El nodo `eco-mcp` es un `tailscaled` de Homebrew (`brew install tailscale && brew unlink tailscale`, unlink para no pisar el CLI de la app) en modo `--tun=userspace-networking` (sin root), con estado y socket en `~/.eco/ts-mcp/`, lanzado detached por el backend. La primera vez queda en `NeedsLogin`: el status devuelve `authUrl` y la tarjeta de Ajustes muestra "Autorizar en Tailscale"; `watchNodeAuth` publica solo al quedar `Running`. Apagar el toggle saca el Funnel y mata el daemon; el login queda guardado.
- **OAuth 2.1** con `mcpAuthRouter` del SDK + `EcoOAuthProvider` (`mcp-server/src/oauth.ts`): DCR, código con PKCE S256, refresh rotativo. Access 1 h, refresh 30 días. Tokens opacos; en `~/.eco/mcp-oauth.json` solo su SHA-256. Códigos (5 min) y pedidos pendientes (10 min) en memoria.
- **Login**: la página de `/authorize` pide email + contraseña de Eco → `POST /mcp-public/login` (MCP_FREE, token de máquina) → backend hace `signInWithPassword` (REST de Firebase Auth con la API key web) → verifica el ID token → **solo pasa si el uid es el usuario de máquina** (el dueño, a quien se atribuyen las tools). 5 intentos por pedido; rate limit 10/15 min por IP + 40/h global.
- **Redirects permitidos**: `https://claude.ai`, `https://claude.com`, `https://chatgpt.com` (conectores de ChatGPT, `/connector_platform_oauth_redirect`) y loopback (Claude Code / Codex / Inspector). Un registro rechazado responde `invalid_client_metadata` con el host del redirect. Se valida al registrar el cliente y en `/authorize`: sin esto cualquiera registraba un cliente con su redirect y le pedía al dueño que "conectara".
- Host check (`hostHeaderValidation`: nombre `.ts.net` o loopback), `trust proxy loopback` (IP real desde `X-Forwarded-For` de Funnel), CSP `default-src 'none'`, `X-Frame-Options: DENY`, `no-store`.
- **Ciclo de vida**: el hijo recibe stdin en pipe y se cierra si el backend muere (sin huérfanos). Si se cae solo, se reinicia con backoff (máx. 5). `restoreMcpPublic()` lo republica al arrancar solo cuando el backend sirve el frontend (app empaquetada), como el toggle de la tailnet. "Revocar accesos" (`POST /config/mcp-public/revoke`) vacía el store y relanza.
- **Endpoints**: `GET/POST /config/mcp-public` (`{enabled, firebaseApiKey?}`), `POST /config/mcp-public/revoke` (requireAdmin); `POST /mcp-public/login`.
- URL para claude.ai: `https://eco-mcp.<tailnet>.ts.net/mcp`. Requiere Funnel habilitado en la policy de la tailnet (`nodeAttrs` `funnel`) para el nodo `eco-mcp`. Bitácora de requests (sin cuerpos ni tokens) en `~/.eco/mcp-public.log`.

### Setup desde Eco (recomendado)

Settings → Integraciones → **MCP Server (Claude Code)** → botón **Instalar**.
Eco resuelve el path del binario, corre `claude mcp add eco -s user --
node <path>` y muestra el estado. También expone "Copiar comando" si
preferís pegarlo manualmente.

### Setup manual

```bash
cd mcp-server
npm install
npm run build
claude mcp add eco -s user -- node /Users/sergiocastro/Documents/GitHub/aditum-analisis-descalces-contables/eco/mcp-server/dist/index.js
```

Reiniciá Claude Code. Las tools quedan disponibles como
`mcp__eco__create_bubble` y `mcp__eco__list_bubbles`.

### Herencia de agente (Claude ↔ Codex)

Una bubble creada desde Codex debe seguir en Codex. Sin `agent` explícito, el
MCP server resuelve el default con `mcp-server/src/host-agent.ts:detectHostAgent()`:

1. `$ECO_MCP_AGENT` (`claude` | `codex`) — gana siempre.
2. Marcadores de Claude Code en el env (`CLAUDECODE`, `CLAUDE_CODE_*`) → `claude`.
3. Default → `claude` (retrocompatible: los callers viejos no cambian).

> **Por qué Codex necesita el env var y Claude no** (verificado contra codex-cli
> 0.144.0): Claude Code exporta `CLAUDECODE=1` + `CLAUDE_CODE_*` a sus MCP
> servers. Codex les pasa un env **mínimo** — `HOME`, `PATH`, `SHELL`, `TERM`,
> `USER`, `LOGNAME`, `LANG`, `TMPDIR`, `__CF_USER_TEXT_ENCODING` — y **ningún**
> marcador `CODEX_*`. La ausencia de marcadores no prueba "es Codex" (un `node
> dist/index.js` suelto luce igual), así que no se puede autodetectar. Sí propaga
> el bloque `env` de `~/.codex/config.toml`, que es de donde sale el marcador.
> (`HOME` está presente, así que el MCP puede leer `~/.eco/token` sin problema.)

Registro en Codex:

```bash
codex mcp add eco --env ECO_MCP_AGENT=codex -- node /Applications/Eco.app/Contents/Resources/mcp-server/dist/index.js
```

### Files (Eco-side)

- `mcp-server/src/index.ts` — server stdio, registra tools
- `mcp-server/src/tools.ts` — tools de bubbles/grupos/categorías; `control-tools.ts` — control sin pasar por el agente (git, archivos, shell, notas, logs, atención); `server.ts` — `createEcoServer()` compartido por stdio (`index.ts`) y HTTP (`http.ts`)
- `backend/src/mcp-routes.ts` — endpoints de `control-tools.ts` (`registerMcpRoutes`, deps locales de index.ts por parámetro); `backend/src/ui-requests.ts` — pedidos con respuesta a la UI (`requestFromUi` / `POST /ui/reply`)
- `mcp-server/src/client.ts` — cliente HTTP al backend de Eco (token desde
  `~/.eco/token`)
- `mcp-server/src/workspace.ts` — autodetect de workspace permitido por cwd
- `backend/src/mcp-config.ts` — detect path + install/uninstall delegado
  al binario `claude` (lee `claude mcp get eco` para status). NO parsea
  `~/.claude.json` directamente.
- `backend/src/claude-transcript.ts` — `getClaudeTranscriptState(cwd, notBefore?)`
  (turno `end_turn`/`tool_pending`/`in_progress`, último texto del agente,
  tools pendientes) y `readConversation(cwd, {lastTurns, includeTools, maxChars})`.
  Dir del proyecto = `$CLAUDE_CONFIG_DIR ?? ~/.claude` + `/projects/` +
  `cwd.replace(/[^A-Za-z0-9]/g, '-')` (verificado contra 118 dirs reales).
  Solo `.jsonl` de primer nivel (subdirs = subagentes); el más nuevo con
  `mtime >= notBefore` (el `startedAt` del PTY). Excepción: `claude --continue`
  abre un archivo nuevo sin mensajes (metadata + `continued-in`) hasta el primer
  prompt; si lo único posterior a `notBefore` son archivos así, se usa el más
  nuevo con conversación (sin esto, tras reiniciar Eco la burbuja quedaba "sin
  transcript" y el botón de escuchar desaparecía). Lee solo la cola del archivo
  (256 KB → 1 MB → 4 MB) — hay transcripts de 14 MB. Limpia los bloques que
  Claude Code inyecta en los mensajes "user" (`<system-reminder>`,
  `<command-message>`, `<task-notification>`, …).
- `backend/src/strip-ansi.ts` — `stripAnsi` (trata `ESC[nC` como espacios: las
  TUIs pintan los huecos con cursor-forward) + `ptyTailToText`.
- `backend/src/bubbles-index.ts` — `findBubble(id, preferUser)` (el mismo id
  puede existir bajo un uid legacy pre-Firebase y bajo el uid actual: mirar
  primero la lista del caller), categorías por usuario (`resolveCategory`),
  `onSnapshotChange` + `waitForBubble` (confirmación vía sync).
- `backend/src/pty-server.ts` — además de `injectPromptToBubble`:
  `waitForPtyReady`, `waitForPtyIdle`, `sendKeysToPty` (`NAMED_KEYS`),
  `listPtySessions`, `getPtySession`, `getPtyTail`.
- `backend/src/worktree-manager.ts` — `getWorktree` adopta el worktree de
  disco si existe (el Map solo conocía los creados por ESTE proceso; tras un
  restart status/transcript caían al repo padre).
- `backend/src/ws-server.ts` — `broadcastClientActionToUser`, `wsClientCountForUser`.
- `frontend/src/App.tsx:onClientAction` — aplica `archive_bubble`/`delete_bubble`
  (`finishCloseUi`), `rename_bubble`, `focus_bubble`, `set_bubble_categories`.
  `SoloBubbleShell` cierra su ventana ante archive/delete de su propia bubble.
- `frontend/src/hooks/useBubbles.ts` — el sync (`POST /bubbles/sync`) manda
  `baseBranch` por bubble + `categories` (nombres), y se re-dispara al cambiar
  categorías (`subscribeCategories`).
- `backend/src/pty-server.ts` `ensureBubblePty` + `injectPromptToBubble`
  — spawn server-side del PTY + escritura del prompt cuando claude CLI
  cold-startea (~5 s desde spawn; texto y Enter en writes separados con
  gap 250 ms — sin el gap, claude CLI a veces trata el `\r` como newline
  multilínea estilo paste y no submitea).
- `backend/src/index.ts` `/bubble/create`, `/bubbles`, `/bubbles/sync`,
  `/config/mcp` (GET/POST/DELETE)
- `frontend/src/screens/Settings.tsx` `McpCard` — UI de instalación
- `frontend/src/hooks/useMcpConfig.ts` — hook que envuelve `/config/mcp`
- `electron/scripts/prepare-mcp.cjs` — pre-build del .dmg (compila TS,
  poda dev deps, deja `mcp-server/{dist,node_modules,package.json}` listos
  para que electron-builder los copie como extraResources)
- `electron/package.json` — entries de `mcp-server/*` en `extraResources`

### Endpoints HTTP que consume

- `POST /bubble/create` — Crea la bubble. Requiere Eco abierto (al menos un
  WS conectado al `/ws`); devuelve `409 eco.no_clients` si no. Si vino
  `initialPrompt` y `workspace`, llama a `injectPromptToBubble` en lugar de
  broadcastear un `inject_prompt` por WS (el frontend no participa).
- `POST /bubble/send` — Inyecta un prompt al PTY de una bubble existente
  (tool `send_to_bubble`). Valida el id contra el snapshot de `/bubbles`.
- `GET /bubbles` — Lee snapshot que el frontend sincroniza periódicamente.
- `POST /bubbles/sync` — Solo lo llama el frontend (debounce 800ms) para
  mantener el snapshot actualizado.
- `GET /bubble/status`, `GET /bubble/transcript`, `POST /bubble/wait`,
  `POST /bubble/keys`, `POST /bubble/request-close`, `POST /bubble/rename`,
  `POST /bubble/focus`, `POST /bubble/categories`, `GET /categories`,
  `POST /bubble/dev`, `POST /bubble/diff`, `POST /bubble/browser` — ver la tabla de tools. **Todos
  están en `MCP_FREE`** (`index.ts`, match exacto method+path): es lo único
  que el token de máquina puede tocar. `/bubble/close` y `/bubble/archive`
  siguen siendo solo del frontend (no validan id ni dueño) — el MCP usa
  `/bubble/request-close`, que delega en la UI.
- `GET/POST/DELETE /config/mcp` — Status / install / uninstall consumidos
  por Settings.

### Bundling en el .dmg

`prepare-mcp.cjs` corre como parte de `build:all` (antes de
electron-builder). Hace `npm install` + `tsc` + `npm prune --omit=dev` en
`mcp-server/`. Después electron-builder copia `mcp-server/dist`,
`mcp-server/node_modules` y `package.json` como extraResources. Path final
en el bundle: `Eco.app/Contents/Resources/mcp-server/dist/index.js`.

`resolveBinaryPath()` en `backend/src/mcp-config.ts` usa el offset
`../../mcp-server/dist/index.js` desde el módulo backend — funciona igual
en dev (repo) y packaged (Resources/) porque la estructura es la misma.

### Decisiones que parecen raras

#### "¿Por qué la creación pasa por el frontend si el backend recibió el POST?"
Porque las bubbles viven en `localStorage` del frontend (autoridad). El
backend no tiene un registry de bubbles — solo de worktrees y dev sessions.
Para crear una bubble "visualmente" hay que avisarle al frontend; el camino
es `client_action: open_bubble` por WS, que ya existía para el tool MCP
interno del SDK (removido). Hoy `/bubble/create` es su único productor.

#### "¿Por qué `initialPrompt` se ejecuta server-side y no por WS al frontend?"
Probamos primero el path por WS (`inject_prompt` → frontend abre PTY ephemeral
con `writeToBubblePty` → tipea el texto). Tres problemas: (1) si el user creó
varias bubbles desde MCP en batch, cada `inject_prompt` quería hacerle un
`switch_tab` y le robaba el foco; (2) el frontend tenía que estar montado
con el `AgentDetail` para que el listener de `eco:switch_tab` escuchara —
nunca lo estaba al instante; (3) el cold-start de `claude` CLI (~3-4 s)
desincronizaba con cualquier `firstStartDelay` del frontend. Server-side
resuelve todo: el backend tiene el control total del timing y no tiene que
coordinar con el render lifecycle. El user descubre la conversación ya en
marcha cuando entra a la bubble — sin foco robado, sin tabs cambiando.

#### "¿Por qué `~/.eco/bubbles-index.json` y no consultar al frontend on-demand?"
Long-poll WS request/response del frontend para `list_bubbles` agrega
mucha complejidad para v1. El push periódico desde el frontend (8 KB cada
~800 ms cuando algo cambia) es trivial, sobrevive reinicios del backend,
y el caller MCP siempre obtiene una respuesta inmediata sin esperar al
frontend.

El riesgo de ese diseño es un snapshot **congelado**: si el `POST /bubbles/sync`
falla, la UI sigue funcionando y el MCP ve una foto vieja (`get_bubble` →
`bubble.not_found` para bubbles que sí existen). Pasó con el cap de 500 bubbles
del schema. Por eso un sync rechazado se loguea en el backend y en la consola
del navegador, queda registrado por usuario (`noteSyncFailure`) y `GET /bubbles`
lo devuelve como `syncError` — `list_bubbles` lo muestra como advertencia y el
404 de `bubble.not_found` lo incluye en el mensaje. Diagnóstico rápido:
`python3 -c "import json;d=json.load(open('$HOME/.eco/bubbles-index.json'));print({k:len(v) for k,v in d['byUser'].items()})"`
y comparar `lastSync` con la hora actual.

#### "¿Por qué el prompt viaja como bracketed paste y el Enter aparte?"
`injectPromptToBubble` escribe `\x1b[200~<texto>\x1b[201~` y, 250 ms después,
`\r`. Es exactamente lo que hace el driver del propio CLI de Claude (verificado
en el binario): dentro del paste los `\n` son saltos de línea del mismo mensaje,
así que un prompt multilínea llega como UN mensaje (antes `\n`→`\r` producía N
submits). El Enter separado evita que el CLI trate el `\r` como newline
multilínea estilo paste y no submitee. Con `agent:'none'` (shell pelado) se
manda texto + `\r` sin bracketed paste.

#### "¿Por qué `send_to_bubble` confirma la entrega contra el transcript?"
"Listo" (hubo output tras el launch y luego quietud ≥ 1.5 s, cap 15 s —
`waitForPtyReady`) no garantiza que el CLI esté en el prompt: Claude Code abre
diálogos al arrancar ("New MCP server found in this project", confianza en la
carpeta, …) que se tragan la pasta y responden al Enter. Pasó en la primera
prueba real. La única prueba de entrega es que el transcript registre el
prompt (`lastUserAt >= sentAt`, poll hasta 20 s — el CLI escribe la entrada
"user" recién cuando terminan los hooks `UserPromptSubmit`): `delivered:true`; si no aparece,
`delivered:false` + la pantalla, y la tool le dice al caller que resuelva el
diálogo con `answer_bubble` y reenvíe. Con Codex o con el agente ocupado (el
prompt queda encolado y el transcript no lo ve hasta que empieza el turno) es
`null`.

#### "¿Por qué los cambios de estado pasan por la UI y se confirman esperando el sync?"
La autoridad del estado es Firestore vía el frontend; el backend solo tiene el
snapshot de `bubbles-index`. Archivar/renombrar/categorizar desde el MCP emite
un `client_action` **solo al dueño** (`broadcastClientActionToUser`), el
frontend lo aplica con los mismos hooks que la UI, y el endpoint espera (cap
10 s, `waitForBubble` — archivar mata PTY y dev servers antes de sincronizar) a que el siguiente `POST /bubbles/sync` refleje el cambio
→ `confirmed:true`. NO se escribe optimista en el snapshot: el sync debounced
en vuelo lo revertiría. Sin UI del dueño → `409 eco.no_clients`.

#### "¿De dónde sale el `state` de `get_bubble`?"
`bubble.status` del snapshot siempre es `'idle'` (campo muerto). El estado real
combina el PTY (`busy` = hubo output en los últimos 1.5 s) con el transcript
de Claude Code: `archived` | `offline` (sin PTY) | `working` (busy) |
`waiting_permission` (quieto + `tool_use` sin `tool_result`) | `waiting_input`
(`end_turn`) | `idle` (quieto, sin transcript). Codex no tiene transcript
soportado (queda `working`/`idle` por PTY; `~/.codex/sessions/**/rollout-*.jsonl`
es follow-up).

#### "¿Por qué `claude mcp get eco` y no parsear `~/.claude.json`?"
El formato de `~/.claude.json` es interno de Claude Code y puede cambiar
entre versiones; además contiene config sensible no relacionada al MCP.
Delegar a la CLI usa un contrato estable (exit 0 = registrado).

<a id="multitenant"></a>
## Appendix D: Multi-tenant (Firebase Auth + Firestore)

> **Estado:** mergeado a `main`. Eco es **multi-tenant sobre un único backend local**
> (una Mac corriendo el server; los usuarios remotos entran por Tailscale). La
> **identidad es Firebase Auth** y el **estado de la app vive en Firestore**
> (gobernado por `firestore.rules`). El backend local solo hace **cómputo**
> (worktrees/PTY/git/dev-servers/files/voz/backup) y verifica el ID token; **no
> autoriza**. El CLI de Claude es **compartido** (una sola auth/billing). Aislamiento
> **lógico** (Firestore rules + equipo de confianza), NO sandbox del SO.
>
> El modelo local anterior (PIN/argon2id/BIP39, sessions, doc-store por archivo)
> quedó **inerte** — el código sigue presente pero no es el camino vivo.

### Invariante central
La identidad SALE SIEMPRE del **ID token de Firebase verificado**, NUNCA del cliente:
- HTTP: `X-Eco-Client:1` → `Authorization: Bearer <Firebase ID token>` → el middleware (`index.ts`) lo verifica con `verifyFirebaseIdToken` (`firebase-auth.ts`, JWKS de Google) y setea `req.ecoUser = { id: uid, role: 'member', username: email }`. (El `role` SIEMPRE es `'member'` acá; el rol real lo enforce Firestore.)
- WS (`/ws`, `/ws/pty`): subprotocolo `eco.idtoken.<jwt>` → `verifyClient` verifica el token y deja el uid en `req.ecoUid`.
- Token de máquina (`~/.eco/token`): SOLO para procesos MCP stdio en un allowlist chico (`/bubble/create`, `/bubble/send`, `/bubbles`, `/workspaces`); el dueño se resuelve al "machine user" (último login Firebase, `setMachineUser`/`getMachineUser`).
- Los handlers/spawns usan `req.ecoUser.id` (uid) o `bubble.ownerId`. Un userId/ownerId mandado por el cliente se ignora.

### Modelo de datos — Firestore (autoridad del estado de la app)
El frontend habla **directo con Firestore** (client SDK, `frontend/src/lib/firebase.ts:getDb`, offline persistence en IndexedDB). El backend local NO toca Firestore. Colecciones (ver `firestore.rules` + `firestore.indexes.json`):
- `users/{uid}` — perfil + **`role: admin|member`** + `disabled` + `email`/`displayName`. El rol lo escribe solo un admin; nadie se auto-promueve (regla `update`).
- `prefs/{uid}` — tema/idioma (un doc por usuario).
- `bubbles/{bubbleId}` (+ subcolección `messages/{msgId}`) — metadata del agente + mensajes. Lleva `ownerId`. Borrado lógico (`deleted:true`); `allow delete: if false` (un agente nunca se elimina del todo).
- `categories/{uid}`, `notes/{noteId}`, `review/{reviewId}` — owner-based (`ownerId == uid`).
- `workspaceConfig/{uid}/…` — por usuario/máquina (existe la colección, pero hoy la config de server la sirve el backend local; ver abajo).
- `auditLog/{eventId}` — **append-only** (owner crea, nadie edita/borra, admin lee). Reemplaza la bitácora local.
- Tipos en `frontend/src/lib/firestore-model.ts`. Índices compuestos: `bubbles(ownerId, updatedAt desc)`, `categories(ownerId, order)`, `auditLog(ownerId, ts desc)`.
- **Security Rules** (`firestore.rules`) son la frontera: owner-based (`ownsExisting`/`ownsIncoming`), admin global read (`isAdmin()` lee `users/{uid}.role`), auditLog append-only, no auto-promoción. Probar con `npm run test:rules` (emulador, `scripts/firestore-rules.test.mjs`, 14 casos).

### Qué queda en el backend local (NO en Firestore)
- API key de Claude (`~/.eco/api-key`, global compartida), GitHub PAT por usuario (`~/.eco/users/<uid>/github.json`), worktrees, `dev-sessions.<port>.json`, `workspace-config.json` (servido vía `/workspace-config`), config de Obsidian/backup, token de máquina.
- **Legacy/inerte:** `users-store.ts`/`user.json`, `sessions.ts`, `user-docs.ts`/`docs/*.json`, `audit-log.jsonl`, `request-context.ts`, `bubbles-index.ts` summary. El doc-store local solo se lee en la **migración one-time** `ensureMigrated` (`lib/user-sync.ts`): si hay datos locales (`GET /user/docs`) y Firestore está vacío, los sube una vez; después todo es Firestore.

### Auth — Firebase (el admin da de alta in-app; nadie fija PINs)
- **Login** = email + password (Firebase Auth, `AuthScreen`/`useAuth`). El ID token va como Bearer + subprotocolo WS.
- **Primer admin**: se registra en la app y luego se promueve UNA vez con `npm run bootstrap:admin <email>` (`scripts/bootstrap-admin.mjs`, firebase-admin SDK escribe `users/{uid}.role=admin`; bypassa las rules porque aún no hay admin). Chicken-and-egg resuelto una sola vez.
- **Alta de usuarios**: el admin, desde la consola, llama `createUserAsAdmin(email, password)` (`lib/firebase.ts`) — usa una **instancia secundaria de Firebase in-memory** para crear la cuenta SIN desloguear al admin — y escribe `users/{uid}` con `role:'member'`. Promueve/degrada con `updateDoc(users/{uid}, {role})`.
- **Reset de contraseña** = `sendPasswordResetEmail` (Firebase). **Deshabilitar** = `updateDoc(users/{uid}, {disabled:true})` (las rules y el frontend lo respetan).
- **Lock screen**: PIN local de dispositivo (`lib/lock-pin.ts`, SHA-256 salteado con uid) que bloquea/desbloquea una sesión Firebase viva. NO es auth de cuenta. Estados en `useAuth`: `unlocked|locked|setup`.

### Per-user git identity + workspace ACL
- Cada usuario maneja su PAT desde Settings → GitHub. Los spawns (PTY/agente) inyectan `githubEnvOverrides(ownerId)` → commits/push con la identidad del dueño de la bubble (`ownerId` = uid de Firebase).
- `config.ts:isAllowedWorkspace(target, userId?)` + `workspacesForUser(userId?)`: gate de workspaces. El universo global (`ECO_WORKSPACES`/`workspaces-store`) lo gestiona el admin.

### Config de server + base branches por workspace (admin define, member consume)
- `backend/src/workspace-config.ts` + `frontend/src/lib/workspace-config.ts` (store-singleton + `useWorkspaceConfig`/`saveWorkspaceConfig`). `GET /workspace-config` (sesión, filtrado a workspaces visibles), `POST /workspace-config` (`requireAdmin`).
- El **admin** define el/los comando(s) de dev server (single/dual) y las base branches favoritas **en Settings → Folders** por workspace. El **ServerPanel de cada burbuja es solo-consumo**: muestra el comando read-only y solo Iniciar/Detener/Reiniciar (el member no edita nada). El diálogo de nuevo agente lee las base branches del server config. Reemplazó el viejo localStorage `eco.dev.workspace_defaults.*` / `eco.worktree.favorites.*`.

### Gating de Settings por rol
- Solo admin: secciones **Claude & API**, **Folders**, **Integraciones** (Obsidian + MCP server, recursos del anfitrión), **Backup**; y en **General** los toggles "Barra de menú" y la acción "Limpiar worktrees" (cosas de host/dispositivo). (La sección **Voice** y los toggles de "Escuchar al iniciar" se eliminaron junto con la voz.) El member ve General (review/notify/dock/carpeta/atajo/idioma/IDE/sugerencias), GitHub, Seguridad, Apariencia, Acerca de. **History** está oculto del menú lateral para todos.

### Consola de admin
- `frontend/src/screens/AdminScreen.tsx` (gated en `AppSidebar` por rol admin de Firestore). Habla **directo con Firestore** vía `hooks/useAdmin.ts`. Tres tabs:
  - **Usuarios**: crear con **email + nombre** (`createUserAsAdmin` → cuenta Firebase + doc `users/{uid}`); cambiar rol (`updateDoc role`); habilitar/deshabilitar (`updateDoc disabled`); reset de contraseña (`sendPasswordResetEmail`). **Sin inputs de PIN** en ningún lado.
  - **Actividad**: usuario → sus bubbles con dot de estado (lee las colecciones `users`+`bubbles` de Firestore).
  - **Bitácora** (`AuditTab`): eventos de la colección `auditLog` de Firestore, filtrables por usuario y tipo, con actor + acción + workspace + tiempo relativo (`useFormatRelTime`).
  - Hook: `useAdmin.ts` (`refreshUsers`/`refreshOverview`/`refreshAudit`, `setRole`/`setDisabled`/`createUser`/`sendReset`).

### Dashboard global del admin (vista "todos los usuarios")
- El admin tiene un toggle **"Mis agentes / Todos los usuarios"** en el Dashboard (`eco.dashboard.scope`, oculto para members). En "todos", las 3 vistas (grilla/kanban/graph) muestran los agentes de TODO el equipo vía `useTeamBubbles` (propias reales + ajenas leídas de la colección `bubbles` de Firestore): grilla **agrupada por dueño**, kanban con **badge de dueño**, graph en `groupMode="owner"`. Los agentes ajenos son **read-only** y el clic es **inerte** (el admin no abre worktrees ajenos). Ver `Dashboard.tsx` y `AdminGraph.tsx` en el file-map (§4).

### Backup
- `backup.ts` captura los archivos planos de `~/.eco` (token, api-key, workspace-config, github por usuario, etc.) + el estado de worktrees. El **estado de la app (bubbles/mensajes/categorías/notas/review/prefs) ya NO está en `~/.eco`** — vive en Firestore, que tiene su propia durabilidad/export; el backup local cubre lo operativo + credenciales. Solo admin (cada 2h, retención 30). Migración histórica de un backup viejo a Firestore: `scripts/restore-backup-to-firestore.mjs` (one-time, firebase-admin).

### Caveat de aislamiento
Todos los spawns corren como el MISMO usuario del SO y comparten el CLI de Claude. La separación por usuario es **lógica** (Firestore rules para el estado; checks de endpoint para el cómputo), pero alguien con acceso al SO puede leer worktrees/credenciales de otros bajo `~/.eco`. Aceptable para equipo de confianza; NO es aislamiento endurecido.

### Hardening pendiente (diferido — defense-in-depth bajo aislamiento lógico)
- **Backend local sin authz fina**: `requireAdmin` solo exige sesión válida; los endpoints de cómputo (`/dev/*`, `/file/*`, `/git/*`) confían en `isAllowedWorkspace` + bounds de worktree, no en el rol. La autorización del estado la cubre Firestore, pero el cómputo no distingue admin/member más allá del workspace gate.
- **Filtrado de broadcasts por usuario**: `dev_status`/`pty_status`/`dev_log`/`client_action` se emiten a todos los clientes WS (un usuario ve el estado/logs de dev-servers y PTYs de otros). Ya no hay stream por-conexión: el agente vive en el PTY (`/ws/pty`), que sí es por-conexión.
- **Namespacing de worktree/localStorage por usuario**: `~/.eco/worktrees/<bubbleId>` es plano y `eco.bubbles.v1` es global por navegador. No hacer login de dos usuarios distintos en el MISMO navegador.
- **Token MCP por usuario**: el MCP server atribuye al "machine user" (último login) cuando entra con el token de máquina. Falta un token MCP por usuario.

---

<a id="windows"></a>
## Appendix E: Windows & cross-platform packaging

Eco runs and packages on **macOS (arm64 `.dmg`)** AND **Windows (x64 NSIS `.exe`)**. The Firebase/Auth/data layer is platform-agnostic and untouched by the port. Everything OS-dependent is funneled through a small set of seams so the rest of the code stays platform-blind.

### The platform seam — `backend/src/platform.ts`

The single home for OS-dependent primitives. **Never inline a shell, `lsof`, `process.kill(-pgid)`, or a `:` path separator anywhere else — call these.**

| Export | POSIX | Windows |
|---|---|---|
| `IS_WIN` | `false` | `true` |
| `defaultShell()` | `$SHELL` → `/bin/zsh`/`/bin/bash` | `%ComSpec%` (cmd.exe) / PowerShell |
| `shellRun(cmd)` | `/bin/bash -c <cmd>` | `cmd.exe /d /s /c <cmd>` (con `normalizeWinCommand`) |
| `shRun(cmd)` | `sh -c <cmd>` | `cmd.exe /d /s /c <cmd>` (con `normalizeWinCommand`) |
| `detachForGroup` | `true` (spawn `detached` → process group) | `false` (no process groups) |
| `pidsOnPort(port)` | `lsof -ti :<port> -sTCP:LISTEN` | parse `netstat -ano` LISTENING rows |
| `killTree(pid, sig)` | `process.kill(-pgid, sig)` (group) | `taskkill /PID <pid> /T /F` (tree) |
| `killPid(pid, sig)` | `process.kill(pid, sig)` | `taskkill /PID <pid> /F` |
| `resolveCli(bin, envVar)` | `$<envVar>` → `~/.local/bin/<bin>` → `EXTRA_PATH_DIRS` → `which <bin>` → fallback `~/.local/bin/<bin>` | idem con `<bin>.exe`, `where` en vez de `which` (prefers `.exe`) |
| `resolveClaudeCli()` / `resolveCodexCli()` | `resolveCli('claude','CLAUDE_CLI_PATH')` / `resolveCli('codex','CODEX_CLI_PATH')` | idem |
| `EXTRA_PATH_DIRS` | Homebrew + `/usr/local` + `~/.local/bin` | `%APPDATA%\npm` + `%USERPROFILE%\.local\bin` |
| `resolveRipgrepPath()` | `$ECO_RIPGREP`/`$RG_BIN` → `@vscode/ripgrep-darwin-arm64/bin/rg` → PATH `rg` | `$ECO_RIPGREP`/`$RG_BIN` → `@vscode/ripgrep-win32-x64/bin/rg.exe` → PATH | 

Wired into: `pty-server.ts` (`defaultShell`), `dev-server.ts` (spawn via `shellRun`+`detachForGroup`, ports via `pidsOnPort`, kill via `killTree`/`killPid`, PATH joined with `path.delimiter`), `shell.ts` (`shRun`), `config.ts` (`claudeCliPath`/`codexCliPath`), `fs-search.ts` (`resolveRipgrepPath()`), `security.ts` (`EXTRA_PATH_DIRS` → `augmentedPath()`).

> **Why `resolveCli` walks `EXTRA_PATH_DIRS` before `which`**: the packaged backend inherits a minimal PATH from the OS launcher, so `which codex` misses a Homebrew or `npm -g` install. Scanning the known bin dirs first makes resolution deterministic and spawn-free.

> **Why prefer a real `claude.exe`/`codex.exe` over the npm `.cmd` shim**: spawning a `.cmd` on Windows needs `shell:true`, which re-parses args — several call sites (`git-ops`, `notes-summary`) pass the prompt as argv, so a shim would break quoting / invite injection. With a real `.exe` no shell is needed and args stay safe. If a user only has the `.cmd` shim, set `CLAUDE_CLI_PATH` / `CODEX_CLI_PATH` to a real exe.

### Other cross-platform code changes

- **`platform.ts:normalizeWinCommand`** (applied inside `shellRun`/`shRun` on Windows) — cmd.exe doesn't understand the POSIX `./script` prefix (it parses `.` as a command → "'.' no se reconoce…"), so a workspace dev-server command like `./mvnw spring-boot:run` failed. The helper rewrites a leading `./`/`../` (at command start or after a space/`&&`/`|`/`;`/`(`) to backslash form — URLs (`http://`, preceded by `:`) and slashes inside other args are left untouched. Keeps the per-workspace server command cross-platform (set once, runs on both OSes).
- **`config.ts:isAllowedWorkspace` + `git-ops.ts` worktree-conflict cleanup** — the `~/.eco/worktrees` root was built as `` `${homedir()}/.eco/worktrees` `` (hardcoded `/`), so on Windows it mixed separators (`C:\Users\x/.eco/worktrees`) and never `startsWith`-matched the native-separator realpath → every bubble's Files/`/fs/tree` returned `http.workspace_forbidden` ("no autorizado"). Now built with `resolve(homedir(), '.eco', 'worktrees')`; the git-ops path (git emits `/` even on Windows) normalizes both sides to `path.sep` before comparing.
- **`security.ts:buildSafeEnv`** — **passthrough + denylist**, not an allowlist: spawned children inherit ALL of `process.env` minus the `ECO_` prefix, so installed toolchains (`JAVA_HOME`, etc.) just work on both OSes (this replaced the old per-OS key allowlist, which silently broke `mvnw`/`gradlew` with "JAVA_HOME not found" and any non-listed tool). `PATH` is split/joined with `path.delimiter` and augmented with `EXTRA_PATH_DIRS`: Homebrew + `~/.local/bin` on POSIX, `%APPDATA%\npm` (npm global) + `%USERPROFILE%\.local\bin` (claude) on Windows — so `claude`/`gh`/`mvn` resolve when the app is launched from the OS launcher with a minimal PATH. The Windows-critical keys (`SystemRoot`, `PATHEXT`, `ComSpec`, …) now flow through automatically as part of the full passthrough.
- **`mcp-config.ts` + `index.ts`** — module paths via `fileURLToPath(import.meta.url)` (the old `new URL(...).pathname` returns `/C:/…` on Windows and breaks `path.resolve`; it also leaves `%20` for spaces, so this is a latent fix on macOS too).
- **`fs-search.ts`** — uses **`platform.ts:resolveRipgrepPath()`** to spawn the **bundled** ripgrep by absolute path (`@vscode/ripgrep-<platform>-<arch>/bin/rg[.exe]`), NOT a bare `rg` on PATH. This is the Windows fix: the packaged `rg.exe` is in `node_modules`, not on PATH, so the old `spawn('rg')` failed and fell back to `grep` (absent on Windows → search silently dead). Now ripgrep works on both OSes without a global install; the `grep` fallback is POSIX-only, and on Windows-without-ripgrep the endpoint returns `search.no_engine` instead of spawning a missing binary.
- **`auth.ts`** — `chmodSync` calls wrapped in try/catch (no-op on NTFS).
- **`getTopInset()` (`frontend/lib/platform.ts`)** — returns 36px **only on macOS** (traffic-light inset for `titleBarStyle: hiddenInset`). On Windows/Linux it returns 0 — the native frame already owns the top, so reserving 36px left an empty strip ("border") that looked wrong, especially maximized/fullscreen.

### `electron/main.cjs` (shared lifecycle)

- Already branches `process.platform === 'darwin'` for the traffic-light titlebar and the hide-on-close behavior (Win/Linux quit on window close via `window-all-closed` → `killBackend`).
- Passes `ECO_FIREBASE_PROJECT_ID` to the backend.
- **Single-instance lock** (`app.requestSingleInstanceLock()`): a 2nd launch focuses the existing window and quits instead of spawning a parallel instance. Without it, double-clicking an app whose window was hidden spawned zombie instances that piled up and made the NSIS installer refuse to run ("Eco cannot be closed"). The `whenReady` body early-returns when the lock isn't held.
- **`createWindow` always shows the window**: `ready-to-show` is registered BEFORE `loadURL`, and `loadURL` is wrapped in try/catch with a fallback `show()`. Previously a `loadURL` rejection (e.g. backend didn't boot) skipped the `ready-to-show` registration → a `show:false` window stayed invisible forever ("nothing opens").

### Build config — `electron/electron-builder.config.cjs`

The build config moved from the `build` block in `electron/package.json` to a **JS config file** so the native-prebuild filters can be **conditional on the build target** — impossible in static JSON. It detects the target from `process.argv` (`--win`/`--mac`/`--linux`, else `process.platform`) and keeps only that platform's prebuilds:

- **node-pty** `prebuilds/<os-arch>/` — keep `darwin-arm64` (mac) / `win32-x64` (win); exclude the rest + `src`/`scripts`/`tools`/`build`/`deps` + `*.pdb`.
- **ripgrep** needs no filter: `@vscode/ripgrep` installs only `@vscode/ripgrep-<host platform>` (darwin-arm64 on the Mac, win32-x64 on the Windows runner).

The mac `dmg`/`win` `nsis`/`linux` `AppImage` blocks coexist; only the relevant one runs per target. `electron/package.json` `build:*` scripts all pass `--config electron-builder.config.cjs`. **The mac build is byte-for-byte equivalent to the old inline config** (same dmg arm64, icon.icns, both `NS*UsageDescription`, eco-stt, prebuild filters).

### Prepare scripts (`electron/scripts/`)

- **`prepare-backend.cjs`** — installs `backend/node_modules` (prod only) for `extraResources`. **Uses npm's default hoisted strategy, NOT `--install-strategy=nested`.** The nested strategy + Windows file-locking (EPERM on cleanup) left an INCOMPLETE tree (missing shared transitive deps like `function-bind`) → the packaged backend crashed at boot with `MODULE_NOT_FOUND`, so its HTTP server never bound and the window never loaded. Hoisted flattens everything into `backend/node_modules` with no holes. Adds `shell: true` on Windows (npm is `npm.cmd`).
- **`prepare-mcp.cjs`** — same `shell: true` on Windows for `npm`/`npx`.
- The `chmod +x` of node-pty `spawn-helper` only targets darwin/linux prebuilds (no-op on Windows; the win32-x64 prebuild ships `pty.node` + `conpty/*.dll` + `winpty.dll`, no chmod needed).

> **Gotcha**: running `npm install` (or `npm i <pkg> --no-save`) at the repo ROOT prunes the standalone `backend/node_modules` that `prepare-backend` created (it's not in the root lockfile). Always re-run `npm run build:all` (or `prepare-backend`) before packaging if you touched root deps.

### App icon for Windows (`electron/build/`)

`win.icon` points to a pre-generated **`icon.ico`** (16/32/48/256, Lanczos). Do NOT let electron-builder auto-convert the PNG — its downscale feathered the rounded corners. The source `icon-opaque.png` is the macOS-style squircle on a **white opaque** background; on Windows that showed as **white corners**. `electron/scripts/make-win-icon.cjs` flood-fills transparency from the 4 corners (NOT a global luminance threshold — the teal ring is light too but lives inside, walled off by the dark body) and packs the `.ico`. Regenerate with `npm install png-to-ico pngjs --no-save && node electron/scripts/make-win-icon.cjs`. Both `icon-opaque.png` (source) and the generated `icon.png` (transparent) + `icon.ico` are committed; `png-to-ico`/`pngjs`/`sharp` are NOT package.json deps (one-time asset tooling).

### Windows build & install

```powershell
# Full installer (build:all = backend tsc + frontend vite + prepare-backend + prepare-mcp, then electron-builder)
npm run dist:win
#   → release/Eco Setup 1.0.0.exe        (NSIS, ~96 MB, per-user, unsigned)
#   → release/win-unpacked/Eco.exe       (portable — runs without installing)

# Iterate without the installer (just the app folder):
npm run build:all
npm --workspace electron run build:win-dir   # → release/win-unpacked/
```

- **Unsigned** → Windows SmartScreen shows "Windows protected your PC" → *More info → Run anyway*. Required every time until code-signed.
- **Install location**: NSIS is `perMachine: false` (per-user, `%LOCALAPPDATA%\Programs\Eco`, no UAC). If the user picks `C:\Program Files\Eco` they trigger elevation; a half-broken per-machine install there can make a later per-user installer false-positive "Eco cannot be closed". Uninstall via Settings → Apps first, or just use the portable `win-unpacked\Eco.exe`.
- **Kill all instances**: `taskkill /IM Eco.exe /F /T` (an elevated instance needs an elevated shell to kill).
- **Disk paths**: `homedir()` → `C:\Users\<user>\.eco` (works as-is). `dev-sessions.<port>.json` is namespaced by port. chmod-600 is a no-op on NTFS.

### Verification done on a real Windows machine

Backend boots via `ELECTRON_RUN_AS_NODE` and serves `/health` 200; MCP auto-registers (`claude mcp get eco` → Connected); node-pty opens `cmd.exe` and round-trips output; `pidsOnPort` + `taskkill /T /F` free a held port with no orphans; the NSIS installer builds; the app launches with a visible window. PTY/`taskkill`/ports CANNOT be validated from macOS — test on Windows.

---

<a id="mobile"></a>
## Appendix F: Mobile layout & PWA install

Eco is usable from an iPhone over Tailscale (`npm run serve:web` → `https://<machine>.ts.net`) and installable to the home screen. The work is **presentational only** — no architecture, protocol, state or auth changes. Read this before touching any layout code.

### The constraint that shapes everything

**Eco has no CSS framework.** `tailwindcss` is wired in `vite.config.ts` but `index.css` never does `@import "tailwindcss"`, so it generates nothing (`lib/cn.ts` has zero importers). The UI is ~1900 inline `style={{}}` objects against 3 `className` usages. **Media queries cannot reach almost anything.**

So the responsive mechanism is a **JS breakpoint hook whose boolean is spread into the existing style objects** — the same pattern `design/theme.tsx` already uses for `prefers-color-scheme`.

- `hooks/useMediaQuery.ts` — hooks (`useIsMobile`/`useIsPhone`/`useIsTablet`) plus sync getters (`isMobileNow`/`isPhoneNow`/`isTabletNow`) for non-hook helpers like `fieldStyle`/`navBtnStyle`.

**Two independent axes — do not conflate them.** This is the single most important thing to get right when adding a mobile branch:

| Signal | Query | Governs |
|---|---|---|
| `isMobile` | `(pointer: coarse), (max-width: 820px)` | **Touch sizing.** 44pt targets, 16px inputs, terminal key bar, safe area. **A tablet IS one.** |
| `isTablet` | `(pointer: coarse) and (min-width: 768px) and (min-height: 700px)` | Touch device with room for the desktop layout. |
| `isPhone` | `isMobile && !isTablet` | **Layout collapse.** Rails hidden, single-pane splits, icons-only tabs, bottom nav. **A tablet is NOT one** — it keeps the side rail and the dock. |

The `min-height: 700px` in the tablet query is load-bearing: an iPhone 16 Pro Max in landscape is 932×430, so it passes the min-width but fails the min-height. An iPad is 820×1180 portrait / 1180×820 landscape and passes either way.

**Phone landscape is a third layout** (`useIsPhoneLandscape()` = `isPhone` + `(orientation: landscape) and (max-height: 500px)`): ~800px wide, ~400px tall. Stacked bars are merged into single rows instead of collapsed: `AgentDetail` puts back + title + tabs + actions in one row (category chips hidden, still in the "⋯" menu), and `BrowserPanel` drops to one toolbar row with the tab strip behind a tab-count button. The browser also has a **full-screen toggle** on phones (`immersive` / `onToggleImmersive`, state owned by `AgentDetail`, in memory only) that hides the bubble header and both browser bars; a floating button restores them. In this orientation the shell applies side insets (`hooks/useSideInsets.ts`: full `env(safe-area-inset-*)` on the Dynamic Island side, read from `window.orientation`, and a 10px corner allowance on the other) and `--eco-frost: 0` (`index.css`) switches off the `IOS_FROST_EXTRA` cushion, which was 40px of dead space with the status bar hidden.

**Rule of thumb:** sizing → `isMobile`; layout → `isPhone`. Getting this backwards is why the dock and the graph were briefly missing on iPads.
- **`isMobileNow()` is not reactive on its own.** It relies on an ancestor having called `useIsMobile()` to re-render. `App.tsx:Shell` does, which covers the whole tree. Screens rendered *outside* Shell (`AuthScreen`, `LockScreen`) won't re-evaluate on a live breakpoint change — irrelevant on a real phone, cosmetic on desktop resize.

**If you add a mobile branch, use `useIsMobile()` in components and `isMobileNow()` only inside plain functions.**

### Safe area and the iOS keyboard

- `index.html` already had `viewport-fit=cover`; **nothing consumed it** until now. `lib/platform.ts` exports `SAFE_TOP` / `SAFE_BOTTOM` (`env(safe-area-inset-*)` strings — inline styles accept any CSS value, including `calc()`).
- **`SAFE_TOP` is not `getTopInset()`.** The latter reserves 36px for macOS traffic lights in Electron; the former compensates for phone hardware. Orthogonal — don't merge them.
- **`SAFE_TOP` applies everywhere; `SAFE_BOTTOM` only installed.** Since iOS 26 (Liquid Glass) content runs under the status bar in Safari too and the OS blurs whatever sits there, so the top inset is honored unconditionally (`env()` reports 0 whenever the browser already reserves the strip). The bottom stays gated to standalone because Safari's toolbar already occupies that zone. The shell (`App.tsx`) adds `SAFE_TOP` on every device, tablets included — the iPad is `isMobile` but not `isPhone`, and it used to start at `top: 0` with the header under the blur. Installed on iOS 26.1+ (verified on iPadOS 27), `SAFE_TOP` adds a **frost cushion** on top of `env()`: the OS frosts a progressive-blur band over the top edge of the web view, does so with **any** `apple-mobile-web-app-status-bar-style` (opaque `black` was tried and changed nothing), and exposes no API for its height. The band is anchored to the **screen edge, not the status bar**: on a 13" iPad (24pt bar) text reads crisp ~64pt from the edge. So the cushion is `clamp(0px, 80px - env(top), 40px)` (`IOS_FROST_REACH` in `lib/platform.ts`; 72px since 2026-11-23: 80px wasted 18pt on the iPhone, 64px left the first line blurred): the iPad gets 24 + 14 (`IOS_FROST_CAP`, lowered from 40 on 2026-11-29: 64pt read as an empty strip; the header may sit in the faint tail of the frost), while an iPhone whose bar already measures ~62pt gets ~18px instead of a flat 40px of wasted screen. 64px was tried first on an iPhone 16 Pro and the greeting still read slightly soft; 80px is the verified value (2026-10). Only the shell background sits under it, and a flat color blurred is invisible; text is not. The meta is `black-translucent` (app background under the clock, no black strip). Opaque `black` shipped briefly: it removes the ~62pt dead band that WebKit bug #301994 leaves under the bottom nav on a portrait iPhone (the system shrinks the web view by the status bar height), but paints a black strip on top — Sergio preferred the continuous background. The band is now closed from CSS instead (see the table below). Known limitation: white status symbols on the light themes. iOS captures that meta when the app is added to the home screen — changing it means removing and re-adding the app.
- **The free left side of the dock band holds a status bar** (`components/DockStatusBar.tsx`, passed to `BubbleDock` as `left`; `right` exists but is unused). Only inside a bubble: branch + ahead/behind (opens the Git tab), the branch's PR (opens its detail; when the PR title carries a task id such as `TAR-1445 | Name`, the chip shows the task id and name instead of the PR number — `taskFromPrTitle`, no Notion call) and one chip per live dev server (opens the Server tab). The sides are `flex: 1 1 0` with `overflow: hidden`, so they shrink and clip instead of pushing the dock.
- **Inside a bubble the dock opens with a home icon** (`BubbleDock.tsx:HomeDockIcon`, prop `onGoHome`), same slot as an agent icon and followed by a divider; it is not drawn on the Dashboard. The header always keeps the Eco logo (also a home button) and shows the small home icon next to it only on phones or with the dock disabled (`homeInDock`).
- **The dock hugs the bottom edge on touch.** `BubbleDock.tsx` uses a 6px margin on touch (14px on desktop) and no safe-area inset at all — iPadOS 26 removed the home indicator, and `14px + env(safe-area-inset-bottom)` left the dock floating over a dead band. It exports `DOCK_RESERVED_BOTTOM` (`calc(var(--eco-dock-h) + margin)`), which the shell uses as its `bottom` while the dock is visible. The dock measures its own container with a `ResizeObserver` and publishes `--eco-dock-h` on `<html>`, because its height depends on the icon size (20–72px) and on whether workspace labels are shown; the earlier flat 62px let the dock cover the terminal's last line at small icon sizes, and before that a flat 76px left it floating over the key bar on an installed iPad.
- Both constants divide by `--eco-zoom` (see "UI zoom" below): under CSS zoom `env()` values arrive in visual px.
- `hooks/useKeyboardInset.ts` — the iOS soft keyboard draws *over* the layout viewport, and with `body { overflow: hidden }` + a `position: fixed` shell nothing scrolls the prompt back into view. The hook reads `visualViewport` and its value is subtracted from the shell's `bottom` in `App.tsx`. The 120px threshold exists because Safari's collapsing URL bar also moves `visualViewport` by 50-90px; a real keyboard is never under ~250px.

### iOS 27 workarounds — the revert checklist

Two Apple-side defects shape the installed-app layout today. Each has a workaround and a concrete test that says when it can go. **Re-check both after every iOS/iPadOS update** on the test devices: Settings → Acerca de → **Viewport (diagnóstico)** (touch only, `ViewportDiagnostics` in `Settings.tsx`) prints `screen`, `inner`, `visual`, `env top/bottom`, `standalone`, `orientation`.

| Defect | Symptom | Workaround (where) | Fixed when | Revert |
|---|---|---|---|---|
| [WebKit #301994](https://bugs.webkit.org/show_bug.cgi?id=301994) (rdar://184081721) — the Web App container shrinks the web view by the status bar height in portrait | ~62pt dead band under the bottom nav on a portrait iPhone; diagnostics show `inner` height < `screen` height by the status bar height (`812` vs `874` on a 6.3" phone). Landscape and iPad unaffected. | `index.css`: `@media (display-mode: standalone) { html { min-height: min(100lvh, 100% + env(safe-area-inset-top)) } }`. The shrink only happens while the document is shorter than the screen, and `100lvh` still reports the full screen, so stretching `html` makes iOS hand over the whole viewport and the fixed shell reaches the bottom edge (same fix frappe-ui shipped). The status bar stays `black-translucent`. Opaque `black` also hides the band but paints a black strip on top — rejected. | Build without the `@media (display-mode: standalone)` block: diagnostics on a portrait iPhone show `inner` height == `screen` height and the bottom nav touches the screen edge. | Delete that block from `index.css`. Optionally delete `ViewportDiagnostics` + the `settings.about.viewport.*` i18n keys once both rows are closed. |
| Progressive frost band over the top edge of the web view (iOS 26.1+/27, drawn with any `apple-mobile-web-app-status-bar-style`) | Header text blurred/dimmed within the first ~95pt of the screen. | `IOS_FROST_EXTRA` in `lib/platform.ts` (`clamp(0px, IOS_FROST_REACH - env(top), 40px)`, reach 80px), added to `SAFE_TOP` when `isStandalone() && isIOS()`. If the iPhone header still reads blurred, raise `IOS_FROST_REACH`; if it is crisp with room to spare, lower it. | Build with `IOS_FROST_EXTRA = ''`, open the installed app on iPad **and** iPhone: the bubble header title is crisp with the shell starting right under the status bar. | Delete `IOS_FROST_EXTRA`, `IOS_FROST_REACH`, `isIOS()` and their comment; `SAFE_TOP` becomes `calc(env(safe-area-inset-top, 0px) / var(--eco-zoom, 1))`. |

Procedure to close a row:
1. Update the test iPhone/iPad, open the installed Eco, read the diagnostics block (row 1) or apply the revert on a branch (row 2).
2. `npm run serve:web -- --rebuild` from that branch — it takes over the tailnet `:443`, so the installed PWA loads the test build on the next cold open (close it fully in the app switcher; no re-add needed unless the `index.html` meta changed).
3. Screenshot the Dashboard and a bubble header on both devices, portrait and landscape.
4. If it passes: commit, `npm run dmg`, reinstall the `.app` (§19), which re-publishes the tailnet toggle on launch (`:443` back to 7100). If not: nothing to do, the workaround stays.

### Where the 44pt touch targets come from

`design/primitives.tsx` is the single leverage point — one branch there fixes hundreds of call sites: `Btn` (26/32/40 → 36/44/48), `IconBtn` (grows the **hit area** to ≥40 while keeping the glyph at its original size, so dense toolbars don't balloon), `Toggle` (38×22 → 51×31, the iOS switch), `fieldStyle` (13.5px → **16px**).

> **The 16px is load-bearing, not cosmetic: iOS Safari auto-zooms on focus for any input under 16px and does not zoom back.** Same reason `cm-theme.ts` bumps `.cm-content` to 16px (CodeMirror is contenteditable, which also triggers it) and why the URL bar, diff search, rename and new-agent inputs each got the same treatment.

### Mobile layout decisions worth knowing

| Surface | What happens on mobile | Why |
|---|---|---|
| Shell (`App.tsx:585`) | `flexDirection: 'column-reverse'` | Puts the nav at the bottom without reordering JSX. |
| `AppSidebar` | 64px vertical rail → horizontal bottom bar; **hidden when `screen === 'detail'`** | iOS pattern: pushing to a detail hides the tab bar. In the terminal every vertical pixel counts. |
| `BubbleDock` | Not rendered | `left: 64` hardcoded, mouse-only resize, hover tooltips. Agent switching is the Dashboard, one tap away. |
| `DashboardRail` | Not rendered | 64 + 280 + 64 padding > 390 → the grid started at **−18px** and `overflowX: hidden` clipped it silently. |
| Dashboard graph view | Toggle hidden; a persisted `'graph'` falls back to grid | Pan/zoom/drag are `ReactMouseEvent` only; container floors at 400px. |
| `NameAgentDialog` | Bottom sheet (`85dvh`, rounded top, safe-area padding) | Thumb reach. The overlay's `bottom` tracks the keyboard inset. |
| `AgentSidebar` (360px rail) | Full-screen sheet (`position:absolute; inset:0`) over the active panel; **collapse state lifted to `AgentDetail`** so the header button can drive it | A 360px rail beside 326px of content cannot work. Collapsed on mobile renders *nothing* — not even the 36px `CollapsedBar`, which is 11% of the usable width. |
| Detail tab bar | Icons-only + `overflowX: auto` (`.eco-dock-scroll`) | 6 labelled tabs need ~600px against 326px available, and the bar had no overflow at all. |
| `ResizableSplit` | One pane at a time with a segmented toggle | See below. |
| `DiffViewer` | Falls back to the existing single-column `DiffRender` | `MergeView` is `orientation: 'a-b'`; two ~160px editors with 35px gutters each. |
| `ServerPanel` dual logs | Stacked instead of side-by-side | ~160px per pane otherwise. |
| `BrowserPanel` | Portrait phone (`narrow`): one toolbar row (back, reload, URL, tab count, full screen, "⋯"); copy / send to terminal / zoom / open outside sit in a second row behind "⋯"; no Go button (`enterKeyHint="go"`); tab strip behind the tab-count button; the device-emulation menu (`ViewportMenu`) is in that second row too and the frame scales down to fit | The row demanded ~600px and wrapped into two rows with a tiny URL field. |

### `ResizableSplit` — the highest-leverage file

`components/GitPanel/ResizableSplit.tsx` (102 lines) backs **five** panels: ChangesView (300px), HistoryView (380px), PRsView (360px), FilesPanel (280px), NotesPanel (260px). At 326px of content the right pane went to 20px or **negative**.

- Mobile: single pane + segmented toggle. Both panes stay **mounted** behind `display:none` — unmounting would drop the diff's scroll position and force the file tree to refetch on every switch.
- Optional `mobileShow?: 'left' | 'right'` lets consumers that track a selection drive the switch automatically. **The first render is deliberately skipped** (`firstSyncRef`): every consumer persists its last selection, and opening straight into the detail of something chosen three sessions ago is disorienting.
- **Two real bugs fixed here.** (1) The drag clamp was inverted: when `rect.width * maxLeftPercent` fell below `minLeft`, the trailing `Math.max(minLeft, …)` made the left pane *wider than its own maximum*. Now the ceiling wins. (2) The restore guard only checked `n >= minLeft`, so **a 380px width persisted on a wide window was restored verbatim on a narrow one**; `maxWidth: calc(100% - 160px)` is the CSS backstop.

### Terminal on a phone

326px at 12.5px monospace is **~40 columns**; the Claude and Codex TUIs assume 80. In landscape (844-932px) it's ~90 and genuinely comfortable. **Tell users to rotate for terminal sessions.** Three mitigations in `RealTerminal.tsx`:

1. `eco.term.fontsize` (**global**, not per-bubble — deliberately, so it never has to join the `useBubbles.removeBubble` cleanup list). Defaults to 10 on mobile (~54 cols), 12.5 on desktop. The store is `lib/terminal-prefs.ts` (also `eco.term.fontfamily`), shared with Settings → Apariencia → Terminal; the A−/A+ keys write the same store and every mounted terminal follows live. Applied in a **separate effect** from the main one: putting the font in the big effect's deps would recreate the terminal and reconnect the PTY on every A+ tap. The container doesn't resize, so that effect re-emits the resize by hand.
2. `components/TerminalKeyBar.tsx` — iOS has no Esc, Ctrl, Tab or arrows, which are exactly what the agent TUIs need. Sends raw sequences through the existing `sendInput` (exposed via a ref); **no protocol or backend change**. Buttons use `onPointerDown` + `preventDefault` so the terminal keeps focus and the system keyboard stays up.
3. Tap-to-focus on the container — otherwise the keyboard only appears if your finger happens to land on xterm's hidden textarea.

#### Touch scrolling is ours, not xterm's

**xterm v6 does not scroll on touch, and no CSS can make it.** Two facts, both verified against `node_modules/@xterm/xterm/lib/xterm.js`:

- The `xterm-scroll-area` element that used to give `.xterm-viewport` its height **no longer exists** (zero occurrences in the lib). Scrolling stopped being native — there is nothing for the browser to scroll.
- The touch-scroll service it ships is **opt-in and never enabled**: `addTarget` is defined and called exactly zero times inside the library.

So `RealTerminal.tsx` implements it: `touchstart`/`touchmove`/`touchend` on the container, drag converted to lines via the measured cell height (with a sub-line pixel accumulator), fed to the public `term.scrollLines()`, plus a decaying-velocity glide on release. `touchmove` must be `{passive: false}` — without `preventDefault` iOS keeps the gesture and pans the page instead.

> Two earlier attempts failed and are worth not repeating: raising `.xterm-viewport` with `z-index` (pointless — nothing to scroll) and `stopPropagation` on its touch events (actively harmful — xterm's listeners live on `document`, so it broke what little worked).

### UI zoom (Settings → Apariencia)

`lib/ui-zoom.ts` owns the whole-UI zoom (0.5–2.0, step 0.1, persisted per window as `eco.zoom.main` / `eco.zoom.solo.<id>`). Two engines: **Electron** → `webFrame.setZoomFactor` (native Chromium zoom, also driven by Cmd/Ctrl +/−/0 from the View menu through `WindowZoomController`). **Web/PWA** → CSS `zoom` on `<html>`, the only option on an iPad/iPhone where no browser shortcut exists. `applyStoredUiZoom()` runs in `main.tsx` before the first render.

CSS zoom has one trap: Chromium and WebKit return **visual** px from `getBoundingClientRect()` / `clientX`, while inline styles are applied in the zoomed document's CSS px. Any code that measures pixels and writes them back as a style must divide by `cssZoom()` (1 in Electron). Already compensated: `ResizableSplit` drag, `BubbleDock` tooltip, `CurrentPrBanner` merge menu, Dashboard menu anchor + graph measure + pan/drag deltas, `FileEditor` floating send button, `useKeyboardInset`, and `SAFE_TOP`/`SAFE_BOTTOM` (via `--eco-zoom`). Viewport units scale with the document too (under zoom 1.3, `100vh` measures 130% of the viewport — verified in Chrome), so inline styles use the `vh()` / `vw()` / `dvh()` helpers from `lib/ui-zoom.ts` (`calc(n * var(--eco-vh, 1vh))`, where the variable is `1vh / zoom` on web and absent elsewhere) instead of raw `85vh` / `calc(100vw - 48px)`. Don't write a raw viewport unit in a style object. CodeMirror detects the scale by itself (`@codemirror/view` ≥ 6.23). **xterm does not**: it measures cells with `getBoundingClientRect` and the WebGL canvas would render blurry, so `RealTerminal` and the `ServerPanel` log viewer wrap xterm in a container with `zoom: 1/cssZoom()` and multiply the font size by `cssZoom()` instead — the terminal follows the UI zoom visually while running at scale 1 internally. Apply the same pattern to any new xterm/canvas surface.

Terminal font size and typeface live in `lib/terminal-prefs.ts` (`eco.term.fontsize`, `eco.term.fontfamily`, global on purpose), edited from Settings → Apariencia → Terminal and from the phone's A−/A+ key bar; changes apply live to every mounted terminal. Typeface options are a curated monospace list; `isFontInstalled` (canvas metric comparison — `document.fonts.check()` returns true for any system font, installed or not) flags the ones missing on the device.

### PWA install

Already in Eco's favour before any of this: `tailscale serve --https=443` gives a real Let's Encrypt cert (secure context), `express.static` is mounted **before** the `X-Eco-Client` guard so `/manifest.webmanifest` and `/sw.js` are served unauthenticated (which is mandatory — the browser's manifest fetch and the SW script request carry no custom headers), and `helmet` runs with `contentSecurityPolicy: false`.

- `frontend/public/manifest.webmanifest` + `frontend/public/icons/*` (180 apple-touch, 192, 512, 512-maskable). Generated from `electron/build/icon{,-opaque}.png` with `sips` (ships with macOS, no new dependency). **iOS ignores SVG apple-touch-icons** — `index.html` pointed at one, which is why the home-screen icon would have been a screenshot of the page.
- `frontend/public/sw.js` — cache-first for `/assets/`, `/icons/`, `/brand/` (content-hashed → an old entry can never serve wrong content), passthrough for everything else. Registered from `main.tsx` **only** when not Electron and `protocol === 'https:'`. It exists so iOS treats Eco as an app; **it deliberately does not provide offline mode** — Eco needs the local backend and a Firebase token refresh, so a shell that boots and then fails at everything is worse than not booting.
- **`backend/src/index.ts` static `setHeaders` exempts `sw.js` and `manifest.webmanifest`** from `Cache-Control: immutable, max-age=1y` alongside `index.html`. Without this the service worker is pinned for a year and can never be corrected on a client that already installed it.
- **`theme-color` is rewritten at runtime by `ThemeProvider`** to the active theme's `windowBg`. iOS paints the areas surrounding the content in an installed PWA with it, so a hardcoded value showed as a mismatched grey band on **every** screen — including the login, which doesn't even mount the shell. The static value in `index.html`, the manifest's `theme_color`/`background_color` and `index.css`'s body background must all agree, or the mismatch shows during the first paint. Eco has 14 themes; a fixed colour in the HTML cannot follow them.
- **No pinch-zoom.** `user-scalable=no` in the viewport meta covers the installed PWA and Android, but **iOS Safari has ignored it since iOS 10** — `touch-action: pan-x pan-y` on `html, body` is what it actually honours. Both are needed. Font size where it matters is adjustable in-app (terminal A−/A+, embedded browser zoom).

**Three ways this fails silently:**
1. `scripts/eco-server.mjs:73-74` skips the frontend build when `dist/index.html` exists → after touching the manifest or icons you must run `npm run serve:web -- --rebuild`.
2. The SPA fallback (`app.get('*')`) returns `index.html` with **200** for any unmatched path, so a misnamed icon or manifest yields HTML-with-200 instead of a 404 and iOS rejects the manifest without saying why.
3. Vite's `base: './'` rewrites the `public/` URLs in the built HTML to relative form. Fine at the root, and there is no path router, but don't assume absolute `/foo` survives the build.

**First-install friction to expect:** iOS gives a home-screen app its **own storage container**, separate from Safari. Logging in through Safari and then opening the installed icon lands in an empty context — the Firebase session and the lock PIN must be redone once. It reads as "the app forgot everything". The upside is that installed web apps are exempt from the 7-day ITP purge that applies to Safari, so after that first login the session lasts *longer* installed than in the browser.

### Testing

Narrow a desktop Chrome window below 820px (or use the device toolbar) — the entire mobile layout activates without a phone. For the real device: `npm run serve:web -- --rebuild`, then `https://<machine>.ts.net` in iPhone Safari. Vite binds `127.0.0.1` (`vite.config.ts:80`) so the dev server is **not** reachable from the phone; for hot reload there, `npm run dev:frontend -- --host` plus a `tailscale serve --https=5173`.
