# Changelog

Notable changes to Omnix. Release notes for every tag are also on the
[releases page](https://github.com/Zwart04/omnix/releases).

## [Unreleased]

## [1.0.0-beta] - 2026-12-14

Omnix v1.0.0 Beta is the recommended update for v0.9.x Alpha. Save your work before updating. This is a Beta, not the final 1.0.0 release.

- Switch between streaming terminals on mouse press, close background splits without covering the active tab, and double-click empty window-bar space to maximize or restore.
- Auto teams open workers before the lead, report startup failures, and use shorter tab labels. Workers can send and read messages across separate worktrees.
- Preview text and images in Files. From a managed pane, run `omnix agent show result.png` or `omnix browser open http://localhost:3000` to show local results.
- Browser navigation now includes back, forward, reload and redirect tracking. History indexing and file searches run outside the UI thread.
- Workspace files can no longer enable keystroke logging. Optional `OMNIX_TRACE_UI=1` prints tab timing and renderer diagnostics to stderr without typed keys.
- Windows installer is unsigned. macOS universal DMG is ad-hoc signed, not Apple notarized. Download only from this project's GitHub release.

## [0.9.9] - 2026-12-10

- Usage opens by the status bar control. Hover, focus, or tap an account for its quota windows and reported credits. The dashboard ranks providers by the chosen metric, distinguishes missing cost from zero, and shows per-day chart details.
- The update notice shows published release notes before installation and a preview image when supplied. macOS has a clearly labeled ad-hoc DMG for manual installation; it is not notarized by Apple.
- Folder workspaces have stable identifiers, can attach existing Git checkouts, and appear immediately after selection. Close running panes or remove a saved sidebar session without deleting its transcript.
- Indexed history includes OMP conversations and configured profiles. History reads run off the UI thread and results are paged. Managed agent launches pass the orchestration guide through supported CLI flags or task prompts.

## [0.9.8] - 2026-12-07

- First-run setup opens with the original welcome screen. After picking a
  project and agents, choose English or Indonesian and preview a soft chime,
  clear ping, or bell. Linux also supports desktop popups; Windows and macOS
  offer sound-only notifications or off.
- Setup keeps the wizard open if a project folder or agent setting cannot be saved.
- Workspace startup no longer counts the history index. Per-process memory
  details are collected only while the Memory panel is open.
- OpenCode tabs use the composer's busy indicator instead of treating idle
  terminal redraws as new work.
- Project Team has a dedicated Orchestrator picker. With one member, that
  member leads automatically. Changing the lead does not replace a member's
  chosen specialty, and the task field appears only in Auto start.
- The project sidebar keeps closed conversations under Saved sessions and only
  lists active panes once. Closing a tab does not delete the conversation.

## [0.9.7] - 2026-12-04

### Changed

- **New Omnix mark**: the white ring logo now appears in the app window, the
  website header and favicon, the Windows executable and installer, and the
  macOS app icon.
- **Website languages**: the landing page follows the browser language
  (Indonesian or English) and offers a manual ID/EN switch.
- **OS-aware downloads**: the primary download button and every installer row
  point at the exact release asset for the detected OS.

### Fixed

- Windows helper processes no longer flash console windows. The GUI build now
  runs PowerShell memory checks, git, ripgrep, tasklist, cargo, and the browser
  and folder openers with `CREATE_NO_WINDOW`.
- Refreshed the workspace, setup, demo, and social screenshots for 0.9.7.
## [0.9.6] - 2026-12-04

### Added

- **Quick Commands on the `Command` button**, as in Orca: save terminal
  commands or agent prompts per project or globally, run the last one with one
  click, and search, edit, copy, or remove them from the chevron menu.
- **Search everything (`Ctrl+K`, "Jump to...")** replaces the plain command
  list: grouped results for open tabs, workspaces and worktrees, actions, and
  past sessions, Orca's ranking tiers (exact, prefix, word start, substring,
  compact, one-letter typo), and a `Go to <url>` row for addresses.
- **Go to file (`Ctrl+P`)** over the active project's files.
- **Files tab in the right sidebar**: lazy folder tree, git status letters,
  dimmed git-ignored entries, Names/Contents search (ripgrep or `git grep`),
  and a context menu. The sidebar now has `Files` and `Agents` tabs.
- **Keep computer awake** (On / Agent / Off) in the status bar, using the GNOME
  session inhibitor, `systemd-inhibit`, or `caffeinate`.
- `omnix agent read <name>` shows another agent's screen or log, so an
  orchestrator can read its workers' results.

### Fixed

- Antigravity usage keeps the last good reading when one read fails, and each
  Antigravity login gets its own quota row.
- Login links open in the system browser instead of the in-app browser.
- An X11 `BadWindow` error no longer closes the app when an agent stops.
- Clicking a handoff row reuses its terminal instead of opening duplicates.
- Codex usage shows again: newer Codex builds journal a `premium` limit bucket
  with empty windows, and Omnix now falls back to the last snapshot that has
  real 5h and weekly windows instead of reporting Codex as unknown.
- A split no longer adds a tab per pane. As in Orca, the whole split is one tab
  that shows its pane count and the loudest pane state; closing it closes every
  pane after one question. Clicking into a pane makes it the active one.
- The right sidebar has one hide control (the window bar button); the duplicate
  inside the sidebar is gone.
- Windows and macOS builds compile without warnings again (platform-only
  unused code and a Unix-only test).

## [0.9.5] - 2026-12-03

### Changed

- **Every agent profile now gets its own login.** OpenCode profiles move all
  four XDG roots (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`,
  `XDG_CACHE_HOME`) and run `--standalone` instead of attaching to the shared
  background server; Antigravity uses `--gemini_dir` with file token storage;
  OMP uses its native `--profile`. Profile resume, copied resume commands, and
  headless launches pass the same isolation env and flags, and `Login profile`
  is wired for OpenCode and OMP.
  Known behaviour: because an OpenCode profile moves the XDG roots, tools the
  agent runs inside that profile also read their config there. `gh`, for
  example, looks for `$XDG_CONFIG_HOME/gh` and shows as logged out unless you
  log in again inside the profile or set `GH_CONFIG_DIR` to the absolute path
  of `~/.config/gh` in the profile env.
- **Sidebar follows Orca's workspace list.** Each project shows a tinted
  two-letter avatar; expanding it lists its checkouts (the primary folder and
  every linked `git worktree`, read from `.git` without spawning `git`), and
  running agents hang under the checkout they work in. A project with a running
  agent opens by default; a worktree row opens a terminal in that worktree.
  A pane that opens in a worktree created after the sidebar last looked
  (Resume in Worktree, a CLI handoff, Move to worktree) re-reads the list, so
  the new checkout gets its own row instead of the agent landing under the
  primary folder.
  A session only saved for resume gets a hollow mark and does not light its
  checkout's dot or unfold the project, so green always means running.
- **Session history cards follow Orca.** Flat cards split by a hairline: title,
  a two-line snippet, and one meta row (agent mark, messages, age, model, and a
  non-default branch). Resume, worktree, and handoff actions moved into the
  card's single overflow menu, so titles keep their width.
- **History indexes each OpenCode profile's own database.** Sessions are
  stored under the profile name (`opencode:akun2`); OpenCode child sessions
  (sub-tasks with a parent) stay out of the list, and rows OpenCode itself
  deleted are pruned on the next scan.

### Fixed

- **A history search miss says what happened.** Filtering the Agents panel
  with a word that only appears inside messages showed "No sessions indexed
  yet. Press Rescan." It now says no title or folder matches the query and
  offers **Search inside messages**, which runs the full-text index in the
  Search panel (the same as pressing Enter in the sidebar search).
- **A handoff brief reaches an agent that stays silent.** The queued brief
  was typed only when new output arrived after the pane had looked ready for
  5 seconds, so an agent that drew its prompt once and went quiet never got
  its task. The 1 s tick now re-checks every queued brief.
- **`--role perbaikan` finds the `peran-perbaikan` card.** Role cards live in
  `~/.claude/skills/peran-<role>/SKILL.md`; the short name used for branch
  prefixes now resolves to them too, instead of failing with "role not found".
- **Codex usage no longer sticks at "5h: 100% used".** Codex only rewrites
  its rate-limit snapshot while it runs, so after a full 5-hour window the
  last snapshot kept reporting 100% used (with no reset time) long after the
  window reset, and `usage --check` / handoff quota gates treated Codex as
  exhausted. A window whose reset time has passed now reads as 0% used.
- **`omnix plugin search` explains a missing catalog.** When the configured
  catalog URL returns 404, `omnix plugin search` previously showed a raw
  `ureq` status error. A 404 now says the catalog is not published and points
  at `omnix plugin install <path>` and `OMNIX_PLUGIN_CATALOG`.
- **Login profiles show their agent's icon.** `Codex · Akun 2` and the other
  profile entries in the `+` menu, tabs, and sidebar drew a letter placeholder
  because the icon lookup used the whole `agent:profile` name.
- **A killed or crashed app no longer looks live.** Its leftover
  `control.json` made `omnix doctor` report `control socket live` and sent
  handoffs, gc, and dev decisions to a dead socket; the file is now ignored
  when the recorded app process is gone.
- **Handoff launch previews paste safely.** The folder is shell-quoted (paths
  like `Coding AI/Aplikasi & Games` broke the old `cd`), profile handoffs carry
  their env (`CODEX_HOME=…`), and an OMP profile shows `omp --profile <name>`.
- **`cargo test` no longer leaves folders in /tmp.** Test scratch folders are
  removed when each test ends.
- **The GUI checks pass again on a real window.** The deep probe
  (`OMNIX_GUI_PROBE=deep`) finds history cards inside their project groups,
  counts PTY output at the bridge (the WebGL renderer leaves no DOM text), and
  opens the handoff dialog from the `+` menu. The in-window selftest
  (`OMNIX_SELFTEST=1`) checks the Browser panel and address field after a
  `browserNav` event instead of the status line removed in 0.9, and names the
  element that covers the `+` menu when that check fails.
- **A quota wall no longer flickers away.** An agent that retries and redraws
  `working`/`done` stays `quota` until the user sends a new prompt; accepting
  that prompt clears the stale quota text so the pane returns to `working`.
  The sidebar and popup no longer flip every few seconds.
- **`handoff-delivered` waits until the brief is actually accepted.**
  Spawning a handoff pane previously wrote the `handoff-delivered` event as
  soon as the pane opened. Handoffs now stay `unconfirmed` (or `queued` when
  delayed) until the initial brief finishes sending and the agent produces new
  output past the echo, emitting `handoff-delivered` once at acceptance.
- **`--orchestrator` delegation works end to end from inside a worktree.**
  `--orchestrator` panes now accumulate their prompt-readiness tail instead of
  being skipped by the quota guard (so their brief delivers after 5 s instead of
  stalling until the 60 s fallback). Creating child handoffs from inside an
  orchestrator's linked worktree (or without `--repo` inside a git checkout) now
  resolves to the main repository instead of nesting worktrees, excludes plain
  shells, orchestrators, and read-only panes from `--max-parallel`, includes
  orchestrator delegation notes in the brief, and routes quota-exhaustion
  notifications to the named `--parent` orchestrator first.
- **Open dialogs block the top-bar Command button.** Removing `z-index: 90` from
  `#tabstrip` and raising only `.win-controls` lets modal and palette
  backdrops cover `#strip-command`, and `paletteOpen()` ignores open requests
  while a dialog is visible.
- **Updated `cookie` to `0.18.3`.** Resolves the fork-nonce advisory
  (Dependabot alert #2).

Known behaviour: `omp __omp_worker_daemon` stays alive after Omnix exits
because `omp` spawns one shared detached per-user daemon across sessions;
leaving it running avoids cutting off external `omp` sessions or spawning
duplicate daemons.

## [0.9.4] - 2026-11-28

### Fixed

- **`agent send` proves the turn instead of printing a fake success.** The
  message and Enter are separate writes, the CR waits for the paste to settle,
  and the CLI reports `sent` only after the PTY produces output beyond the
  echoed message. A shell, a read-only log pane, or a process that never reads
  stdin now fails with `not-accepted` and a reason. The same acceptance rule
  guards the initial handoff brief.
- **Handoff panels survive trust modals.** A Codex/Claude folder-trust prompt
  is answered once, then the brief waits for an idle composer. OSC 7501
  (`idle` / `working` / `done` / `approval` / `stalled` / `quota`) is parsed as
  the authoritative status, so a quiet turn no longer flickers between
  `agent-working` and `agent-turn-done`. `stalled` is emitted after
  `OMNIX_STALL_SECONDS` (default 600) without output.
- **A headless handoff is visible in the sidebar.** Rows show name, agent +
  model, live status (`working`/`stalled`/`done`/`failed`/`quota`/`queued`),
  start time, and **Buka log**; the log opens in a read-only `tail -F` pane.
  Subfolder repositories are placed under the parent project that owns them.
- **Queue conditions keep the GUI panel.** `--min-free-mb`, `--at`, and
  `--after` no longer silently force a detached run when the app is open: the
  pane opens with the wait reason and starts the agent when the condition
  clears. Only `--headless` or a missing GUI uses the detached worker.
- **Default branches no longer carry the app name.** The fallback prefix is
  `kerja/`; `worktree_for_pane` follows `.omnix/config` `branch_prefix` too.
  A stale test binary can no longer produce a false branch result: periksa
  rebuilds the CLI before its integration checks.
- **An exited pane keeps its final status and scrollback.** The old exit path
  removed the pane before writing `done`/`failed`, so the CLI and sidebar lost
  the truth. The pane record now survives until the tab is closed.

### Tests

- `docs/uji-prompt-14/periksa.sh` passes 15/15 (fmt, clippy, 172 Rust tests,
  frontend selftest, PTY protocol mock, branch CLI, home fingerprints).
- GUI integration under Xvfb: waiting pane stays queued and non-headless;
  `agent send` accepts a real mock reply and rejects a `sleep 60` echo; `--after`
  starts after the dependency reports; headless `agent status`, memory rows,
  and a read-only log pane were verified.
- Real TUI runs in `docs/uji-prompt-14/bukti-nyata-20261128.md`: Codex 6 ×
  `exec`, Claude 5 × `Bash`, and Agy 5 × `run_command`, each with a completed
  initial brief and an accepted `agent send` continuation.

## [0.9.3] - 2026-11-27

### Added

- **Split panes choose their layout.** Every terminal header carries an
  Auto / Vertical / Stacked picker shared by its group. Auto keeps the compact
  two-by-two grid at four panes; Vertical gives each pane a full-height column
  so four panes fit side by side without clipped text. The group stops at four
  panes and every split control disables at the cap.

## [0.9.2] - 2026-11-27

### Fixed

- **Every process stop now proves the launch identity.** The browser daemon,
  agent browser sessions, previews (including their process group), and lock
  owners all record `/proc/<pid>` start time and command line when they start.
  A stop sends `TERM` only when the identity still matches, waits up to three
  seconds, then `KILL`; a recycled or foreign PID is never signalled. A lock
  whose owner PID was recycled is stale instead of permanently held.

## [0.9.1] - 2026-11-27

### Fixed

- **Claude folder trust is safe like Orca's.** The config file follows the
  pane's `CLAUDE_CONFIG_DIR`, with the legacy `~/.claude/.config.json` and the
  `-custom-oauth` suffix. Omnix never creates a missing config and never writes
  an unreadable one; it rewrites through a same-mode `<file>.omnix-trust-<id>.tmp`
  file and a rename, so the owner-only `0600` mode, an existing symlink, and
  every unrelated key survive. Writers serialize on Claude Code's own
  `<file>.lock` directory, re-read under the lock, and log the outcome
  (granted / unchanged / missing / unreadable / locked).
- **`handoff close --force` refuses dangerous paths.** The repository itself,
  `$HOME`, `/`, the repository's parent, paths outside `<repo>/.omnix`, and
  symlinks are rejected; a leftover folder is removed only after its `.git`
  file proves an Omnix worktree of this repository, and a folder that holds
  another registered worktree is never deleted.
- **A process is signalled only when its identity still matches.** The launch
  records `/proc/<pid>` start time and command line; `close` sends `TERM`,
  waits up to three seconds, then `KILL` and confirms. A recycled or foreign
  PID is left alone.
- **The tests leave the real home data alone.** The suite is run through a
  guard that fingerprints the content and mode of `~/.claude.json` and the
  whole `~/.omnix` tree before and after, and fails if either changed.

## [0.9.0] - 2026-11-27 (Alpha)

### Fixed

- **Claude handoffs work again** — the stored default `mode: "edit"` no longer
  leaks into `extra_args`, which rejected Claude with `--mode is only supported
  for antigravity`. Explicit `--mode plan|edit|full` maps to
  `claude --permission-mode plan|acceptEdits|bypassPermissions`, and `--effort`
  is forwarded to Claude.
- **Claude quota is no longer falsely exhausted** — official window data wins;
  output-text exhaustion is only used when no window exists and expires after
  ten minutes. Orchestrator panes are excluded from quota detection.
- **A failed handoff leaves nothing behind** — quota and resource gates run
  before the worktree is created, and any post-create failure removes the
  worktree, branch, brief, and record so retries no longer hit "already open"
  or "worktree already exists".
- **Tracked sessions are visible** — `omnix agent status` lists sessions
  registered with `omnix agent track` even when no live pane exists.
- **Session IDs are real** — Claude panes and headless runs get an in-process
  UUID v4 via `--session-id`, so `sessionId` is filled and `sleep`/`resume`
  work. No `uuidgen` dependency.
- **Orchestrator panes are recognized** — team orchestrator handoffs carry
  `orchestrator: true` into their pane, so the quota watcher and UI treat them
  correctly.
- **Headless Claude can be adopted** — `omnix agent adopt --agent claude
  --cwd <dir> [--session <id>]` opens a tab (resume when an id is given) or
  resumes detached when the app is not running.
- **Configurable branch names** — `handoff --branch <name>` wins; otherwise
  `.omnix/config` `branch_prefix` or the role (perbaikan → `fix/`, fitur →
  `fitur/`, desain → `desain/`, server → `server/`) sets the prefix. `omnix/`
  remains the fallback. Existing branches are reused.
- **Queued workers stop on close** — `handoff close` terminates the detached
  worker and agent, and a queued worker exits when its record is closed.
- **No zombie agents** — exited pane children are killed and awaited, so no
  `[agy] <defunct>` remains after close.
- **`agent wait` fails fast on a rejected handoff** — a handoff that was never
  delivered (or is blocked) returns immediately with its state instead of
  waiting out the full timeout.
- **`omnix --version`** prints the package version.

## [0.8.0] - 2026-11-26

### Added

- **Quota detection and orchestrator notice** — while a worker runs (interactive
  pane or headless), Omnix reads the output and recognizes an exhausted quota
  for Codex, Antigravity (per model group), and Claude Code, including the
  recovery time in WIB, the model, and the original message excerpt.
- **Quota events** — `agent-quota-exhausted`, `agent-stalled`, and
  `agent-quota-action` are written to `~/.omnix/events.jsonl`.
  `omnix events --follow --kind agent-quota-exhausted` streams one JSON line per
  event, and `omnix agent wait <name> --until ...,quota` exits with code 75 and
  prints the event JSON.
- **Never lose work** — on exhaustion Omnix commits a WIP commit on the handoff
  branch (`WIP [omnix] kuota <agent> habis <jam>`, without pushing unless
  `--push-wip`) and writes a blocked report with the original message, the
  changed files, and the WIP sha.
- **Per-handoff quota action** — `omnix handoff ... --on-quota stop|wait|fallback=A:M[,...]`.
  `wait` resends the brief after the reset time, `fallback` continues in the same
  worktree with the next provider while skipping ones `omnix usage` already shows
  as exhausted, and `stop` (the default) just reports and stops.
- **Honest `omnix usage`** — every provider and every window is shown with its
  reset time in WIB (Codex 5h and weekly, Antigravity per model group, Claude
  Code), unknown data reads "tidak diketahui" instead of being hidden, and
  `omnix usage --check AGENT[:MODEL]` exits 0 when available or 75 when exhausted.
- **Headless without the app** — `omnix handoff ... --run` now works with the app
  closed (detached process + log + events), and `--foreground` runs it in the
  terminal. The dry-run `launch:` preview prints the full argv, including model
  and effort.
- **Queue conditions** — `omnix handoff ... --after HANDOFF`, `--at HH:MM`, and
  `--min-free-mb N` hold a handoff until its condition is met.
- **Per-project Project Team** — a project can limit handoffs to a known set of
  agents/models, pick an orchestrator and worker roles, and choose the project's
  quota policy. The Team modal holds the fallback/on-quota configuration, so it
  is no longer part of the Hand Off Agent feature.

### Changed

- The agent guide now warns against leaving a dev server as an agent background
  task (start, probe, use, and stop it in one shell command) and asks workers to
  commit WIP after each finished step.

### Verification

- 115 Rust tests and `node app/selftest.cjs` pass.
- Release workflow builds Linux (`.deb`, Arch package, updater binary), Windows
  installer, and macOS universal DMG.

[0.8.0]: https://github.com/Zwart04/omnix/releases/tag/v0.8.0

## [0.7.2] - 2026-11-25

### Added

- **Live AI usage panel** — status-bar chips and a full panel with compact and
  detailed views, sort and refresh, plan/account labels, and per-agent rows.
  Claude quota is read live through the CLI OAuth token when present, with a
  cached/local fallback so the panel still works offline.
- **Memory chip** — process memory and system RAM are visible in the status bar
  and explained in a modal instead of hiding inside a log.
- **Update notice** — a Tako support card that offers the update, links to the
  support page, and can be dismissed per version.
- **Faster project scanning** — opencode scan failures are logged instead of
  disappearing silently, and the history selftest now covers the usage panel,
  memory chip, and update notice.

### Fixed

- Includes the 0.7.1 handoff fix: the brief is pasted first, then Enter is sent,
  so the target agent receives the whole prompt.
- Conflict copy is explicit that two panes are sharing one folder/worktree.

### Verification

- 92 Rust tests and `node app/selftest.cjs` pass.
- Release workflow builds Linux (`.deb`, Arch package, updater binary), Windows
  installer, and macOS universal DMG.

[0.7.2]: https://github.com/Zwart04/omnix/releases/tag/v0.7.2

## [0.7.1] - 2026-11-24

### Fixed

- Handoff brief is submitted only after the paste settles, so the target agent
  receives the whole prompt instead of an Enter keystroke racing the paste.
- README demo and hero refreshed from a real opencode → OpenCode 2 run; image
  links carry a cache-buster so GitHub serves the new files.

### Verification

- 91 Rust tests and `node app/selftest.cjs` pass.
- Release workflow builds Linux (`.deb`, Arch package, updater binary), Windows
  installer, and macOS universal DMG.

[0.7.1]: https://github.com/Zwart04/omnix/releases/tag/v0.7.1

## [0.7.0] - 2026-11-24

### Added

- **Plugin API 1** — `omnix-plugin.toml` manifests, `command | agent |
  browser-tool | hook | panel` contributions, revocable permissions, SHA-256
  verification, and one-shot stdio JSON-RPC. Installing a plugin never runs it.
- **Self-development workflow** — `omnix dev task/build/test/run/install/restore`
  builds Omnix in a worktree, runs the result with a separate `OMNIX_HOME`, and
  replaces the installed binary only after owner approval.
- **Shared-work guards** — cooperative leases for worktrees, branches, preview
  ports, and paths, with PID, TTL, and owner metadata. The GUI warns when two
  agents share a folder or profile and can move a pane to a new worktree.
- **Per-terminal browser sessions** — `browser stop` closes only the caller's
  session, with `--all` for the shared daemon. Preview auto-port, native
  screenshots, preview proxy, cookie handoff, host allowlist, and MCP proxy are
  wired into the app.
- **Agent history & handoff panel** — indexed sessions show their CLI, model,
  branch, message count, and age, with resume in a worktree or new chat, copy
  resume command, hand off to another agent, reveal log, open working directory,
  and delete. Handoff starts the target CLI in a fresh terminal with a focused
  brief or the full transcript.
- **First-run setup wizard** — four steps persisted in `.omnix/setup.json`,
  shown only for a fresh workspace, replayable from Settings.
- **About & Support** — version, license, setup state, GitHub link, and the Tako
  support link.

### Changed

- README rewritten in Indonesian and English with a workspace screenshot and a
  short demo GIF.
- New user, plugin, development, and performance documentation, plus issue and
  pull-request templates, contribution guide, security policy, and code of
  conduct.
- License aligned to GPL-3.0-or-later across manifests, examples, and docs.
- Lower CPU on 2x displays: DMA-BUF stays on by default, the working spinner
  steps at 4 Hz, and wheel scrolling repaints once per gesture.

### Verification

- 91 Rust tests and `node app/selftest.cjs` pass.
- Release workflow builds Linux (`.deb`, Arch package, updater binary), Windows
  installer, and macOS universal DMG.

[0.7.0]: https://github.com/Zwart04/omnix/releases/tag/v0.7.0
