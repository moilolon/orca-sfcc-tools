# Build plan

How the plugin gets built: what each phase delivers, what it leaves out, where its code lives,
what it promises the rest, how it is proven, and what has to be answered first. This file
describes the current plan only; when the plan changes, the text changes with it.

What is built is what `main` holds; this file is the plan for the rest.

## 1. Ground rules

1. Everything is written in this repository. No binaries and no code from other tool
   repositories.
2. Upload, logs, sandbox, debugging and API documentation go through the official `b2c` CLI.
   The plugin reads the workspace's `dw.json` for one purpose: to tell `b2c` which host and
   credentials each environment uses. One module reads it, and what it reads goes to `b2c` in
   the environment of the process it starts and nowhere else: it is never stored, logged,
   shown in a panel or sent anywhere. One exception, since phase 8: the names of the sandboxes
   the file lists under `configs` are shown in the setup view, for the owner to choose one, and
   the name chosen is kept on the machine. A name is no host and no credential, and nothing of
   the plugin leaves the machine.
3. The repository is public and holds nothing of any project it is used on: no hosts, sandbox
   names, credentials or customer data, in code, tests, fixtures, commits or pull requests.
   Every fixture is invented.
4. One plugin holds everything.
5. With several worktrees and one sandbox at a time (the one of the file's plain keys, or the
   one of its `configs` chosen in the setup view), the workspace that uploads is picked by hand and
   never follows the focused workspace. Each workspace has its own code version: activated when
   the workspace is picked, deleted when the workspace is removed. The workspace the plugin works
   on (whose `dw.json` is read and whose checkout is indexed) is the uploading one; with none
   uploading, the one `CLAUDE.md` says (*Structure*, `workspaces.ts`). Moving to a project that
   is not an SFCC one loses neither the environments nor the index. An operation over several
   `b2c` calls (a debug session, a log read) chooses the workspace once and names its folder in
   each call.
6. The error diff is the plugin's own: a signature per error and a list of seen signatures per
   instance. Log content stays on the machine: in the plugin's storage and its own data folder.
7. The `dw.*` API index is committed on `main` without descriptions: classes, inheritance,
   constants, properties, methods with their parameters and types, deprecation, and a link to
   each page. It is generated on the owner's machine through `b2c docs`; descriptions are read
   at run time through `b2c docs read`. A weekly workflow only compares the published version
   and opens an issue when it changed.
8. The template piece is called "ISML".
9. Git as `CLAUDE.md` says.

## 2. What the host allows

Facts taken from the plugin guide of the installed Orca, and those learned while building (the
last four); the design below is built on them.

- A plugin can contribute TextMate grammars, a Node worker (which can start processes), panels,
  status bar items, palette commands, settings, hooks (`editor.save.before`,
  `agent.tool.before/after`, `workspace.create.before/after`) and editors for a file type. It
  cannot contribute a language server, a native debugger, MCP servers or skills.
- Completion, hover, inline warnings and go to definition exist only inside an editor the
  plugin provides. That editor receives the text of the document, never its path, and it does
  not get the host's own syntax highlighting.
- `editor.save.before` fires on an explicit save from an editor tab only: not on autosave, not
  when an agent or another program writes the file. A hook has 2 s to answer.
- `editor.open` takes no line; `orca file open <path> --line --column --focus` does.
- The manifest is one JSON file with no includes and no unknown keys. Limits: 5 events, 8 hooks,
  8 status bar items, 64 settings, 256 commands. Settings are scalars (string, number, boolean)
  and belong to the plugin, not to a project.
- Loading a plugin that runs code needs the owner's approval, and so does every later change
  to its commands or access list. Unit tests, `plugin check` and `plugin validate` need none.
- A worker that owns a status bar item is kept running while the plugin is enabled. A worker
  restart drops its memory. It runs with a trimmed environment: no `APPDATA`, no Orca variables,
  and Orca's install folder as its working folder.
- Panels and editors have no network and import only `orca` and relative files; there is no
  bundler. The repository ships no `node_modules`.
- Orca refuses a plugin folder past 52,428,800 bytes (`orca plugin inspect`), and a development
  folder's `node_modules` counts toward it: a tool that only builds something (the site's
  TypeDoc) is installed outside the repository. `orca plugin validate` checks host calls only in
  the first 64 files it reads.
- An editor frame gets Orca's chrome colours (22 `--orca-*` variables) and the colour scheme,
  never the colours Orca's own editor gives a token (S12). A components panel gets the catalog
  of components and nothing of Orca's own tabs' markup (S11).
- `orca plugin shot` (Orca 1.4.287) can save Orca's own sidebar or the scene before instead of
  the scenario asked: every capture is opened and looked at before it is shown or kept, one at a
  time. Its `--width 300` crops the default width instead of drawing a narrow panel, so a narrow
  width is judged in the loaded panel.

## 3. Shape of the plugin

```
orca-plugin.json            generated from the fragments below, committed
scripts/                    development scripts (manifest merge, index generator, site build)
src/manifest.base.json      identity, engine, access list
src/protocol.ts             shared types; imports every piece's protocol
src/core/                   what pieces share (see contracts)
src/worker/worker.ts        activate(): starts every piece in src/worker/pieces.ts
src/panel/panel.tsx         one sidebar panel, one section per piece (src/panel/sections.ts)
src/pieces/<piece>/
  manifest.json             the piece's commands, hooks, events, status bar items
  protocol.ts               its requests and panel events
  worker.ts                 its worker half
  section.tsx               its panel section
  scenarios.ts              its states for `plugin check` and for captures
  i18n.ts                   its English and Spanish texts
  *.test.ts                 tests beside each module
data/dw-api.json            the committed dw.* index
```

Pieces: `isml`, `sandbox`, `errors`, `debugger`, `engine`, `editor`.

**How phases stay out of each other's files.** Phase 0 creates every piece folder as an empty
stub and lists all of them in the three registries and in `src/protocol.ts`, so a later phase
edits only files inside its own folder. The one file every piece must change is the manifest, so
it is generated from a fragment per piece: how, and what two phases that conflict in it do, is in
`CLAUDE.md` (*Structure*, `orca-plugin.json`).

### Contracts every piece relies on (`src/core/`, delivered by phase 0)

| Module | Promise |
| --- | --- |
| `piece.ts` | `WorkerPiece`, `PanelSection` and the `ctx` each is handed, with the shape `src/core/piece.ts` declares. A section listens to its own events in `setup`, says itself whether its piece is delivered, and brings its own scenarios, so delivering a piece changes nothing outside its folder but the generated manifest. |
| `b2c.ts` | The only place that starts `b2c`. `run(args, { role, cwd, signal, timeoutMs })` for one-shot commands (adds `--json`), `start(args, …)` for long-lived ones. It puts the role's host and credentials in the environment of the process (`SFCC_SERVER`, `SFCC_CLIENT_ID`, …), never in its arguments, tells `b2c` to load no configuration or `.env` file of its own, and pins the authentication methods. It starts no instance command for a role without credentials, sets the working folder itself, and takes only exit 0 as success. It runs only the commands and flags on its own lists, and refuses an argument a command shim could turn into another command. `start()` hands its caller the error stream line by line, the output stream as raw chunks, and the input stream. What the runner hands out or logs has every value read from `dw.json` masked; `mask(text)` does the same for whatever a piece wants to show, and `isHost(role, value)` lets a piece find its own instance in a list without holding the host. |
| `dw-config.ts` | The only place that reads `dw.json`: the one at the root of the workspace, or of the project's main checkout when a worktree has none, and never another file. `loadConfig(options)` answers with what `b2c.ts` needs: other modules learn only whether a role is configured. |
| `instances.ts` | Four roles: `sandbox`, `development`, `staging`, `production`. The sandbox uses the plain keys of `dw.json` (`hostname`, `client-id`, …); each other role uses the same keys with a suffix, a setting per role. A guard in the runner is a list of whole commands per role: the sandbox has its own, and the other roles the three `logs` commands and nothing else (the lists and the default suffixes are in `CLAUDE.md`, *Rules of the plugin*). The guard is tested against every command `b2c` has. |
| `settings.ts` | Typed reads of the plugin's settings and change notifications. |
| `store.ts` | Typed access to the plugin's own storage, one namespace per piece. |
| `workspaces.ts` | The workspace list, the workspace that uploads (read by `sandbox`, `debugger` and `engine`), and the workspace the plugin works on and why (`active()`, rule 5 of section 1), whose folder `configRoot()` names. |
| `i18n.ts` | `t(key, vars)` over per-piece tables; Spanish must have every English key (enforced by types). Worker error codes are worded by the panel. |
| `open-file.ts` | Opens a file of a workspace at a line, through `orca file open` with the workspace named explicitly. Lands with phase 3, the first to use it. |

Panel and worker talk only through requests and events declared in a piece's `protocol.ts`.
Request names are prefixed with the piece id (`sandbox.status`, `errors.list`, …).

## 4. How a phase is proven and merged

The roles, what a phase is and what waits for the owner are in `.claude/rules/orchestration.md`.
In this repo:

Phases 6, 7, 11 and 12 go in numbered parts.

**Done** means, besides the independent review the rule asks for, all of:

1. The checks `CLAUDE.md` lists (*Development*) pass, with their output in the pull request.
2. A capture from `orca plugin shot`, looked at by whoever took it.
3. From phase 2 on, a real run: against the sandbox where the phase talks to an instance,
   against a real checkout (read-only) where it only analyses code.

The evidence is the output recorded in the pull request, re-run by the reviewer.

**Live checks run one at a time.** Unit tests, `check`, `validate` and scenario captures run in
any worktree with no approval. Loading the plugin into Orca (needed for status bar, editor and
real-instance checks) is done as `CLAUDE.md` says (*Development*, *Loading the plugin*), after
the review, by the coordinator.

**What waits for the owner here**, beyond the common rule.

- Approving the plugin in Orca: the access list is shown and nothing is approved on the
  owner's behalf. The access list is fixed in phase 0 (`CLAUDE.md`, *Development*, has it); a
  phase that needs more stops.
- Activating a code version on the sandbox over the one in use.

And what the common rule's "anything outside this repository" means here:

- Creating the bot and its automation.
- Publishing the plugin in the catalog.

**On real instances.** Tests on the sandbox use a code version of their own. Development,
staging and production are read for logs only: nothing is uploaded, activated or debugged
there, and the runner's guard enforces it. Hosts, credentials and log content never reach the
repository, a commit, a pull request or a capture attached to one: the panel shows roles, never
hosts.

## 5. Spikes

A spike delivers yes or no with the proof, and what changes if the answer is no. Spike code is
thrown away; an answered spike moves to the second table with what follows from it.

### Open

None.

### Answered

| Id | Question | Answer | What follows |
| --- | --- | --- | --- |
| S14 | What does an entry of a `service-` log look like through `b2c logs get`, does it carry a call's payload, and how often does a read of one hit the 64 KB limit? | Yes, with a condition (b2c 2.11, two sandboxes, eight reads with the piece's arguments, read only, nothing copied). The files are `service-<prefix>-…-<date>.log`, one per prefix per day, all matched by `--filter service-`. Every entry is a custom logger `custom.service.<service id>.<CATEGORY>`, which `reader.ts` parses as it is (every entry of both sandboxes). A call's payload (bodies, a URL with its query) is in the INFO entries of category `COMM`, which `--level ERROR --level FATAL` leaves out. An error is one line of category `HEAD`, told by its level: `service=… status=ERROR errorCode=… errorMessage=…`, and after `errorMessage=` comes the failed call's whole response body, which today's sample would keep in part when it is not JSON. The 39 errors of one failing service, read from four controllers, became four signatures, and the body is in the signature too. A second check found none of them in the `customerror` files of the same days (466 entries read whole, none of a `custom.service.` logger or holding `errorMessage=`): today's default read does not take them. One read of eight hit a limit, a first read; the eight were made over half an hour, at night, one sandbox just started. A file grew by at most a few KB between reads five minutes apart, and by more than 64 KB only in a burst or over a long gap (the busiest writes over 100 KB a day). Not seen: a FATAL or a WARN, an ERROR of several lines, a status other than ERROR and OK (`SERVICE_UNAVAILABLE`), an entry of a job, the notice of a repeated message at ERROR, another project's services. | Phase 13 goes on: of a service entry it keeps only tokens (its service, category, level and the `status`, `errorCode` and `unavailableReason` pairs), no free text and nothing from `errorMessage=` on, and leaves the `COMM` entries out of a read (its Contract). Whether a service error also lands in the `error` files was not checked: its live read does. The missed-entries line shows on a first read, after a long gap and in a burst. |
| S13 | Do `Ctrl+F`, `Ctrl+H`, `Ctrl+G`, `Ctrl+/`, `Alt+Up`, `Alt+Down` and `Shift+Alt+Down` reach an isolated editor frame, and is any of them one of Orca's shortcuts or AltGr text on a Spanish layout? | Yes for the seven (Orca 1.4.300, a probe frame, the owner typing on a Spanish layout): each reaches the frame, which keeps the focus, and Orca does nothing with it there. Orca binds only `Ctrl+F` and `Ctrl+H`, for its own editor. `Ctrl+/` arrives as the key `/` on `Digit7` with Ctrl and Shift. None is AltGr text. `Ctrl+P` and `Ctrl+K` are Orca's and never reach a frame. | 11.2 binds the usual keys, matching `Ctrl+/` by its key with Shift allowed and by the keypad's `/`. |
| S11 | Which of Orca's own panel components can a plugin's components panel use (segmented tabs, a header with a subtitle and icon actions, sections with a count that fold, pills), and how close can it come to Orca's own tabs (sessions, files, source control)? | Partly (Orca 1.4.287). Pills yes: `Badge`. Tabs only as an underline strip (`Tabs`), not the segmented control of Orca's own tabs. No header component: a title, a subtitle and icon actions are built from `Row`, `Stack`, `Text` and `IconButton`. `Collapsible` folds a section, its title a string (the count is written in it) and with no place for actions. `ListItem` is the nearest to Orca's rows, with its pills under the title and no actions of its own. 55 icons, with no chevron down or right, no git-status letters and no file-type icons. Nodes are what runs out first: a rich row (an icon, a link title, a subtitle, two pills, two actions) costs 16, a `ListItem` with two pills 6. | Phase 12 draws modes with the underline `Tabs`, builds the header and the rich row once in `src/panel/ui.tsx`, writes a section's count in its title and puts its actions in the header above it, and holds a view to two lists of rich rows drawn at once. What cannot be matched (the segmented control, actions in a folded section's title, the missing icons) is listed in the phase's report. |
| S12 | Can an editor frame read the colours Orca's own editor gives each kind of token, for the light and the dark theme? | No (Orca 1.4.287, host API 1.10). A frame gets the chrome's variables and the colour scheme; `appearance.*` is the worker's and needs `appearance:write`, which the access list does not hold. Orca's editor is Monaco with its default themes (`vs`, `vs-dark`), or colours taken from the terminal's when the person turns that on, which a frame cannot tell. | Phase 11 writes the palette here, the owner's choice: Monaco's default colours per token, `vs` for the light scheme and `vs-dark` for the dark one; plain text in `var(--orca-foreground)`; a new `type` class for a capitalised identifier; `true`, `false`, `null`, `this` and `undefined` coloured as keywords; comments not italic. A person whose Orca takes the editor's colours from the terminal sees the default ones here: said in the phase's report, not matched. |
| S2 | Can a worker start `orca file open --line`? | Yes, with two conditions. The worker's environment has no `APPDATA` and its working folder is Orca's install folder, so the call needs `APPDATA` set and the workspace named with `--worktree path:<root>`. The executable is beside Orca's own and on the worker's `PATH`. | `core/open-file.ts` does exactly that. The cursor position is not echoed in the answer: it is confirmed by eye in the first live check that uses it (phase 3). |
| S6 | What does `b2c` print with `--json`, and does it authenticate from the environment alone? | Yes for all four roles, with no configuration file. With no credentials `b2c` does not fail: it opens a browser sign-in. Results are JSON on stdout only on success; `activate`, `delete` and `watch` print none; errors are JSON on stderr only sometimes; a failure can exit with any non-zero code. `code watch` streams one JSON event per line on stderr with `--jsonl`. A log entry is one error with its whole stack trace inside `message`, with no separate site or stack fields. `docs read` returns Markdown text and matches a wrong name to another class without failing. | The runner never starts an instance command without credentials and pins the authentication methods; it treats only exit 0 as success. Phase 2 reads `code watch` from stderr. Phase 3 parses site and stack out of the message and sorts entries itself. Phase 6.1 cannot take structure from `docs read`: it serves the long text of a hover, checked against the id asked. |
| S7 | Can the state of the sandbox be read from what `dw.json` holds? | Yes, through `b2c sandbox list`, matching the entry whose host equals the configured one. `b2c sandbox get` cannot be trusted: where a deleted sandbox shares its identifier with the live one, it returns the deleted record. | Phase 2 reads the state from the list. Start and stop are fired without waiting on `b2c` and followed on the list; whether they work with these credentials is checked once, supervised, in phase 2's live run. If the list is refused for lack of permission, the state shows as unknown. |
| S1 | Can a worker drive `b2c debug` over stdio? | Yes. It is a Debug Adapter Protocol adapter on stdin and stdout only, with nothing but protocol on stdout. Breakpoints take the absolute local path of a file inside a cartridge under the adapter's working folder. It uses the sandbox's user and access key. Killed without `disconnect`, it leaves a request halted on the instance for minutes. | Phase 5 frames the stream itself, always disconnects, runs a cleanup session after an unclean end, and passes its own debugger client id. |
| S5 | Can hosted runners fetch the public Script API pages, and may short descriptions be committed? | No on both. The pages' CDN blocks hosted runners after about a hundred requests, and Salesforce's terms grant no right to reuse the text, only to link to it. The pages exist as Markdown, versioned in their index. | Rule 7 as it now reads: the index is built locally through `b2c docs`, holds facts of the interface and a link, and no description; the weekly workflow only reminds. |
| S8 | Where can the seen list live so the plugin and a command line outside Orca share it, and how does a bot run that command line? | Not in the plugin's storage: it is one file per plugin, rewritten with no lock, so an outside writer loses updates and a half write wipes it. A bot run is an agent in its own folder, which can run a Node command from the main checkout. | The seen list moves to `seen.json` in the plugin's own data folder (`%APPDATA%\orca-sfcc-tools` on Windows), written by the worker only, under a lock and an atomic rename. The command line reads it and keeps its own cursor in `report.json`. It is given the `dw.json` path as an argument. The command line was later removed (phase 4); the seen list stays in that file. |
| S3 | Can the open document be matched to its file? | Partly. The editor frame gets the text and the focused workspace, never a path. A hash of the text matched against the workspace's files finds a saved, unique file (3,000 files: 2.5 s cold, 0.6 s warm); identical copies are ambiguous; unsaved edits match nothing. `editor.save.before` gives the saved file's path relative to its workspace. | The editor identifies its file by hash, then by the last save's path, then by the path the plugin recorded when it opened the file itself. Identical copies: a picker, remembered per workspace. Not identified: the features that need only the text stay, the ones that cross files are off. |
| S4 | Do `.js`, `.xml` and `.properties` open directly in a plugin editor? | `.isml`, `.xml` and `.properties` yes; `.js` no: Orca keeps it for its own editor whatever the manifest says. An editor is declared per extension for every project, with no condition on the project, and Orca tells a plugin nothing when a file is opened. All four open in the plugin's editor through `orca plugin open --editor`. | The owner's choice: `.isml` opens in the plugin's editor by default; `.js`, `.xml` and `.properties` are an alternative view (`.xml` and `.properties` are common outside SFCC). Every file the plugin itself opens (a problem, an error's or the debugger's frame, go to definition) opens in its editor, `.js` included, and a command with a shortcut opens the current file there. |
| S9 | Is an editing surface written here good enough inside an editor frame? | Yes for typing and scrolling: inside Orca's frame, on a 3,000-line file, a key is painted in 12.3 ms median and 30.4 ms at worst, and scrolling drops no frame but on a fling. Real keys type `ñ`, `á` and `日`; an unsaved tab merges a change on disk. Undo of 100 edits, a 1,000-line selection, a 1 MB paste and dead-key accents passed in a browser but were not measured inside Orca. | The surface is written here, no library. What was not measured inside Orca is checked in phase 7's live run, with the owner typing. |
| S10 | Can the plugin still read, and remove, a setting the manifest no longer declares? Can a project be named stably? What do a panel's inputs give back, and what do they cost? | Read yes, remove no: the stored value is still returned, setting it to null stores a null, and Orca never prunes the file. A project has an id made when it is added to Orca, the same for every worktree and across restarts, updates and hiding; a new one after it is removed and added again, and none for a folder workspace. The panel has a checkbox, a switch, a select, a radio group, a text field and a slider; a text field reports every keystroke and commits on Enter only, and a control goes back to a value the panel does not adopt. Ten controls cost under 1% of a view's budget. | Phase 9 keeps each value under the project's id, and under the configuration file's folder for a workspace with no project. Nothing is carried over from Orca's settings: nobody had a value stored there when the phase was planned. `settings:own` stays in the access list, since removing it is a change of that list. |

### Points raised on the brief

Where the plan departs from the brief or needs a decision. Each states what the plan does
unless told otherwise.

1. **Upload on save.** The save hook misses autosaves and every write that does not come from
   an editor tab, agents included, and has 2 s. The plan uploads with `b2c code watch` on the
   uploading workspace, which sees every change, and uses no hook for upload.
2. **Phases 6 and 7 are several pull requests each.** One pull request per phase would be too
   large for an independent review to mean anything.
3. **Two highlighters.** The grammar of phase 1 colours Orca's own editor; the plugin's editor
   cannot use it and is coloured by the engine's lexers. Both are written here.
4. **Parser and editor written here.** Rule 1 is followed for both. The parser is feasible at a
   cost. The editing surface is gated by S9; if it fails, the alternative needs a decision.
5. **Descriptions in the committed index.** Decided after S5: none are committed; they are read
   at run time through `b2c docs read`.
6. **What the bot sees.** A summary in a bot's chat sends its content to a model provider, and
   production logs can hold personal data, which rule 6 keeps local. The bot reads the shared
   environments from a ledger of scrubbed signatures and counts, never raw entries; a sandbox's
   log lines reach it raw, and its prompt keeps hosts, sites, users and ids out of the report.
   The owner accepted it, production included.
7. **The real run of phases 6 and 7** is on a real checkout, read-only, not on the sandbox,
   except for breakpoints in 7.3.
8. **Deleting the version of a removed workspace** is deferred while that version is active.
9. **One approval per phase.** Each phase adds commands, and Orca asks again for each change.
10. **One uploading workspace.** The plugin tracks one uploading workspace. Its settings were
    plugin-wide when this was raised; since phase 9 each value is kept per project.
11. **Checks.** "Every check passes" means the five checks `CLAUDE.md` lists, recorded in the
    pull request and re-run by the reviewer; the hosted job runs only the one that needs no
    Orca.
12. **The plugin reads `dw.json`.** The brief had the plugin read no configuration and pass
    `b2c` an instance name. A `dw.json` that keeps each environment under its own suffixed keys
    is not something `b2c` resolves by itself, so the plugin reads it, within the limits of
    rule 2. `README.md` and `CLAUDE.md` say the opposite today and are corrected in phase 0.
    The alternative that keeps the plugin away from credentials is one configuration per
    environment in `b2c`'s own format, written once by the owner.

## 6. Phases

### Phase 0. Base

**Scope.** Manifest (generated), worker, one empty panel, the panel-worker contract, `src/core`,
tests, English and Spanish texts, settings (`b2cPath`, the configuration file, and the key
suffix of each role), the
stub of every piece and both registries, development scripts (`typecheck`, `test`, `check`,
`validate`, `manifest`), `tsconfig.json`, and `README.md` and `CLAUDE.md` brought up to date.

**Out.** Any feature. Any command that does something.

**Files.** `orca-plugin.json`, `scripts/build-manifest.ts`, `src/manifest.base.json`,
`src/protocol.ts`, `src/core/*`, `src/worker/{worker,pieces}.ts`,
`src/panel/{panel.tsx,sections.ts,panel.check.ts}`, `src/pieces/*/` stubs, `package.json`,
`tsconfig.json`, `.gitignore`.

**Contract.** Section 3. Plus
`core.status → { b2c: { found, version }, config, instances: { [role]: state }, pieces: string[] }`,
where `config` says whether `dw.json` is there and valid, and a role is `ready`, `incomplete` (a
host without usable credentials) or `absent`. The runner accepts only the flags on its own list:
none that names a host, a user, a credential, a configuration file or a sign-in method.

**Accepted when.**
- The four checks pass, and the committed manifest equals the merge of its fragments.
- `orca plugin inspect .` lists exactly the access list of section 4.
- After the owner's approval the plugin loads and its panel opens; captures show the panel
  with `b2c` found and with a wrong `b2cPath`, in English and in Spanish.
- The runner starts `b2c --version` on Windows, where `b2c` is a command shim, and passes
  arguments with spaces and quotes through unchanged (tested).
- The role guard refuses every `code`, `debug` and sandbox command on a non-sandbox role.
- With an invented `dw.json`, the values read reach the environment of the `b2c` process and
  nothing else: a test checks they are absent from its arguments, from storage, from the log,
  from every answer to the panel and from error messages. A role whose keys are missing is
  reported as not configured.
- `CLAUDE.md` documents how to take captures and load the plugin when several worktrees hold
  a copy of it.

**Spikes.** S6, answered.

**Risks.** The plugin holds credentials in memory, production's included, for as long as a
command runs: an error path that prints its environment would leak them, hence the test above.
`b2c` is a command shim on Windows, which Node will not start without care; a shim put there by
a version manager can also split an argument at its spaces and expand `%NAME%` before `b2c`
sees it, whatever the plugin does, so the runner passes folders as the working folder instead of
as arguments wherever it can, and the setting `b2cPath` can point past the shim. Orca may
treat copies of the plugin in several worktrees as one development plugin. Manifest titles
(commands, settings) can only be in one language: they are English, and only panel and
notification texts are translated.

### Phase 1. ISML

**Scope.** A grammar written here for `.isml`: HTML, `<is…>` tags and their attributes, `${…}`
expressions, `<isscript>` blocks, ISML and HTML comments; and the language configuration
(comments, brackets, auto-closing pairs).

**Out.** Completion, validation, formatting. Highlighting inside the plugin's own editor (that
comes from the engine in phase 7).

**Files.** `src/pieces/isml/{manifest.json,isml.tmLanguage.json,language-configuration.json}`,
`src/pieces/isml/{section.tsx,scenarios.ts,i18n.ts}` (to show the piece as delivered),
`src/pieces/isml/grammar.test.ts`, `src/pieces/isml/fixtures/*.isml`.

**Contract.** Language id `isml`, scope `text.html.isml`. Nothing else depends on it.

**Accepted when.**
- Tests: every `include` resolves, every pattern compiles, and each rule matches its sample
  (tags, attributes, expressions inside attributes and text, script blocks, both comment
  kinds, an unclosed expression that must not swallow the rest of the file).
- A capture of an invented `.isml` fixture open in Orca shows each of those highlighted.

**First step.** Check whether a grammar may include the host's HTML and JavaScript scopes; if
not, the grammar carries its own rules for both.

**Risks.** The grammar cannot be run in tests without a TextMate engine, so the capture is the
real proof.

### Phase 2. Sandbox and upload

**Scope.** Status bar item and commands over `b2c code` and the sandbox. The workspace that
uploads is picked by hand (from the panel's list of workspaces, or with "Upload from this
workspace" run in it). Picking a workspace deploys it to its own code version, activates that
version and keeps uploading its changes; picking another one stops the first. Removing a
workspace deletes its code version. Commands: pick, stop uploading, deploy everything again,
reload the code version, refresh status and, if S7 allows, start and stop the sandbox.

**Out.** Uploading from two workspaces at once. Following the focused workspace. Partial
deploys on switching (a switch deploys the whole workspace). Anything on a non-sandbox role.
More than one SFCC project at a time.

**Files.** `src/pieces/sandbox/{ownership,code-version,uploader,status,worker}.ts`,
`section.tsx`, `manifest.json`, `protocol.ts`, `i18n.ts`, tests beside each.

**Contract.** `sandbox.status`, `sandbox.pick { workspaceId }`, `sandbox.release`,
`sandbox.deploy`, `sandbox.reload`; event `sandbox.changed`. `core/workspaces.ts` exposes the
uploading workspace and its code version to other pieces. Code version names are the ticket the
workspace's branch, or else its name, holds (an upper-case key, a hyphen and digits, such as
`ABC-1234`, with no prefix), else `ws-<workspace slug>`; no setting names them; the name is stored
per workspace so a rename does not orphan it.

**Accepted when.**
- Unit tests cover the ownership state machine (none, deploying, watching, uploading, failed),
  name derivation, and that a focus change never changes the owner.
- On the sandbox: saving a file in the uploading workspace uploads it (seen in the status bar
  and on the instance); picking a second workspace activates that workspace's version; removing
  a workspace deletes its version; a file saved in a workspace that does not upload uploads
  nothing.
- Captures of the status bar and of the panel section in each state.

**Spikes.** S6 and S7, both answered.

**Risks.** A full deploy on every switch is slow on a large checkout. The active code version
cannot be deleted: when the uploading workspace is removed, its version is deleted once another
one is active. Changes made while the worker was stopped are not uploaded until the next deploy;
the section says when the last full deploy ran.

### Phase 3. Errors

**Scope.** Reading the log with `b2c logs get` per instance, a signature per error, the seen
list per instance, a panel section (new and seen, count, first and last time, a sample), a
status bar counter for the sandbox and a notification when new errors arrive. The sandbox is
read on a timer (a setting; off by default until configured); the other roles only when asked.

**Out.** Live tailing. Searching logs. Anything but error-level entries. Sending log content
anywhere: notifications carry counts only.

**Files.** `src/pieces/errors/{reader,signature,seen,worker}.ts`, `section.tsx`,
`manifest.json`, `protocol.ts`, `i18n.ts`, `fixtures/` (invented log entries), tests.

**Contract.** `errors.list { role }`, `errors.refresh { role }`, `errors.mark { role, signatures }`,
`errors.forget { role, signature }`; event `errors.changed`. `signature.ts` and `seen.ts` are
pure. A signature is a hash of the entry with what varies removed:
timestamps, ids, numbers, quoted values, addresses, line numbers; and its top stack frames by
file and function.

**Accepted when.**
- Tests on invented fixtures: two occurrences that differ only in volatile parts share a
  signature; two different errors do not; marking persists across a worker restart; the seen
  lists of two instances are independent.
- On the sandbox: a provoked error appears once as new however many times it repeats, and
  stops being new once marked.
- Captures of the section with new, seen and no errors, and of the counter.

**Spikes.** S6 and S2, both answered.

**Risks.** A signature that is too loose hides a new error; one that is too tight repeats an
old one: the rules are documented beside the code and tuned on fixtures. Storage size: only a
bounded sample per signature is kept.

### Phase 4. Bot

**Scope.** A bot named `sfcc-tools` and an automation that runs every Monday morning and leaves
a weekly error report in the bot's chat. The repository holds only the bot's instructions
(`docs/bot-prompt.md`); the bot and the automation are created on the owner's machine with the
owner's approval.

**As delivered first, and why it changed.** The report was a command line of the plugin
(`bin/errors.ts`) that shared `signature.ts` and `seen.ts` with the piece and ran every weekday
morning. It could only see what `b2c logs get` returns at that moment: the last 64 KB of each log
file and at most 200 entries, with nothing kept between runs, so a report a week apart would have
been a picture of its last minutes. The command line, its cursor (`report.json`) and its tests
were removed. The report now reads an MCP server of the owner's, given to the bot as a tool of its
own and no part of this repository: a ledger of the shared environments' errors, kept by a job of
its own every half hour, and each sandbox's log files over WebDAV, the archived days included.

**Out.** Marking errors as seen from the bot. Reading anything but errors. Posting anywhere but
the bot's own chat. Starting or stopping a sandbox. The plugin's seen list plays no part in the
report.

**Files.** `docs/bot-prompt.md`, a section of `README.md`. The seen list stays in `seen.json` in
the plugin's data folder, where the first delivery moved it.

**Accepted when.**
- A run by hand of the automation leaves one section per environment and per sandbox in the
  bot's chat.

**Spikes.** S8, answered. **Depends on** phase 3.

**Risks.** What the bot is shown leaves the machine. The ledger holds scrubbed signatures; a
sandbox's log lines are raw, and the prompt, not code, keeps hosts, sites, users and ids out of
the report: the owner accepted it. Whoever has no such server has no report.

### Phase 5. Debugger

**Scope.** A panel section over `b2c debug`: breakpoints by file and line, threads, call stack,
variables (expanded on demand), evaluating an expression, continue, step over, in and out, and
jumping to the file and line of a frame. Sandbox only, on the uploading workspace's cartridges.

**Out.** Conditional breakpoints, watch expressions, changing values. Breakpoints in the editor
margin (phase 7.3). Debugging any non-sandbox role.

**Files.** `src/pieces/debugger/{dap-client,session,breakpoints,worker}.ts`, `section.tsx`,
`manifest.json`, `protocol.ts`, `i18n.ts`, tests with a scripted fake adapter.

**Contract.** `debugger.start`, `debugger.stop`, `debugger.setBreakpoints { path, lines }`,
`debugger.threads`, `debugger.stack`, `debugger.variables`, `debugger.evaluate`,
`debugger.step { kind }`; event `debugger.state`. `breakpoints.ts` is the single store of
breakpoints, which phase 7.3 reads and writes.

**Accepted when.**
- Tests: message framing, request and response matching, the session state machine, and a
  scripted stop at a breakpoint, all against the fake adapter.
- On the sandbox: a request stops at a real breakpoint and the section shows its stack and
  variables; stepping moves; continuing releases it; jumping opens the file at the line.
- Captures of the section idle, attached and stopped.

**Spikes.** S1, S2.

**Risks.** A stopped thread holds a request on a shared sandbox. The script debugger has to be
allowed on the instance. Panel updates are rate-limited, so state changes are coalesced.

### Phase 6. Analysis engine

**Scope.** One phase, five pull requests, because no reviewer can judge it as one.

| Part | Delivers | Depends on |
| --- | --- | --- |
| 6.1 `dw.*` index | `scripts/generate-dw-index.ts`, run on the owner's machine through `b2c docs` (to `data/dw-api.json`: classes, inheritance, constants, properties, methods with parameters and return types, deprecation, a link; no descriptions), the loader, descriptions read at run time with `b2c docs read`, and a weekly workflow that compares the published version and opens an issue when it changed | 0 |
| 6.2 Syntax | An ISML parser and a tolerant JavaScript parser written here, with positions; bindings, `require` calls and exports of a script, also inside `${…}` and `<isscript>` | 0 |
| 6.3 Checkout index | Cartridges and the cartridge path (the site archives of the checkout, else those of a git ref read without checking it out); module resolution (`*/`, `~/`, relative, `dw/`); templates; resource bundles; custom attributes and site preferences from the metadata; SFRA routes; kept current as files change; of the workspace the plugin works on (rule 5), with the indexes of the last two such workspaces kept, so going back to one reads only what changed | 6.2 |
| 6.4 Queries | Types (one variable, one type: from the declaration, `@param`/`@type`, globals, or the previous call's return), completion, hover, go to definition, references, signature help, as pure functions of the index, a file and an offset | 6.1, 6.3 |
| 6.5 Problems | The warnings, a problems section in the panel, and a notice after a save or an agent's edit | 6.4, S2 |

**What the engine answers.**

- *Completion:* ISML tags and attributes; members of `dw.*`; `x.custom.y` and site preferences
  from the metadata (the type of `x` is guessed from its name; when in doubt, nothing);
  members of a cartridge module; resource keys; template paths.
- *Hover:* a member of `dw.*` or of a module; an SFRA route (who declares it, in which order,
  which one serves the request); which copy of a `*/…` runs on each storefront.
- *Go to definition:* `template=`, `require()`, `Resource.msg` keys, module members along the
  cartridge path and `module.superModule`. References of an exported function. Signature help.
- *Warnings:* unknown custom attribute; template or resource key that does not exist; broken
  route chain (a `replace` to the left, or a `superModule` that is not extended); invalid form
  definitions and `steptypes.json`.

**Out.** Formatting, renaming, code actions. Type checking beyond `dw.*` and cartridge modules.
Running or evaluating project code. Reading an instance.

**Files.** `scripts/generate-dw-index.ts`, `data/dw-api.json`,
`.github/workflows/check-script-api-version.yml`, `src/pieces/engine/{dw,isml,js,xml,checkout,query,problems}/…`,
`section.tsx`, `manifest.json`, `protocol.ts`, `i18n.ts`, `fixtures/` (an invented checkout
with two storefronts and three cartridges), tests.

**Contract.** `engine.complete`, `engine.hover`, `engine.definition`, `engine.references`,
`engine.signature`, `engine.tokens` and `engine.problems`, each taking `{ workspaceId, path, text, offset }`
and answering in positions of `text`; event `engine.problems.changed`. The lexers are pure
files with no Node imports, so the editor can load them too. The save hook only schedules an
analysis and returns at once: it never delays or refuses a save.

**Accepted when.**
- 6.1: the generator turns invented `b2c docs` output into the expected index; the committed
  index loads and answers a known class, method and constant and holds no description; a
  description is read through `b2c docs read` and checked against the id asked; the workflow,
  once approved, opens an issue when the version changed and nothing else.
- 6.2: parser tests on valid and broken input; the parser never throws and always returns
  positions.
- 6.3 and 6.4: on the invented checkout, a test for every bullet of "what the engine answers".
- 6.5: a fixture for every warning in the list is detected, and a clean fixture raises none.
- On a real checkout, read-only: the index builds within a stated time and the problems
  section lists findings without a crash.

**Spikes.** S5, S6 and S2, all answered.

**Risks.** The JavaScript parser is the largest single piece written here. Guessing a type from
a name must stay conservative or it produces false warnings. A large checkout makes the first
index slow: it is cached by file time and built off the request path. The documentation can
change shape: the generator fails loudly when it does.

### Phase 7. Editor

**Scope.** Three pull requests.

| Part | Delivers | Depends on |
| --- | --- | --- |
| 7.1 Surface | The plugin's editor: the default for `.isml`, an alternative view for `.js`, `.xml` and `.properties`; which file it shows (S3); document sync with merging of outside writes; highlighting from the engine's lexers; theme and typography from the host; every file the plugin opens goes to it, and a command with a shortcut opens the current file there | 6.4 |
| 7.2 Language features | Completion, hover, underlined warnings, go to definition, signature help and references, asked of the engine | 7.1, 6.5 |
| 7.3 Breakpoints | Breakpoints in the margin, the line where a thread is stopped, and the value under the cursor while stopped | 7.1, 5 |

**Out.** Multiple cursors, a minimap, find and replace beyond the basics, any refactoring.

**Files.** `src/pieces/editor/{main.ts,sync.ts,surface/…,features/…}`, `manifest.json`, tests
(`sync` against the mock editor host).

**Contract.** The editor consumes `engine.*` and `debugger.*` and adds
`editor.locate { text } → { workspaceId, path } | { candidates } | null`. Opening a file in the
plugin's editor goes through `src/core/open-file.ts` (`orca plugin open <key> --editor <file>`).

**Accepted when.**
- Tests: sync and merge against the mock host; each feature against a fake engine.
- Captures of an invented `.isml` fixture showing a completion list, a hover, an underlined
  warning, and the target of a go to definition.
- On a real checkout: the same four on a real template; and with the sandbox, a breakpoint set
  in the margin stops a request.
- With the owner typing, Orca on screen: 200 keys, dead-key accents, undo of 100 edits, a
  1,000-line selection and a 1 MB paste behave.

**Spikes.** S3, S4 and S9, answered.

**Risks.** An editor written here is the largest quality risk of the plan; S9 measured typing
and scrolling inside Orca, the rest is checked with the owner. Every answer crosses from the editor to the worker, so latency is
measured in 7.2. Identical files in several cartridges make S3 ambiguous by nature.

### Phase 8. Sandbox selector

**Scope.** A `dw.json` may hold other sandboxes under `configs`, as `b2c` reads them: each with
a `name`, a `hostname` and credentials of its own. The setup view lists their names and the
owner chooses which one is the `sandbox` role: the plain keys (as today, the default) or one
entry. One sandbox at a time; the other three roles do not change.

**Out.** Several sandboxes at once (two uploads, two debug sessions, two status lines). Choosing
an instance for `development`, `staging` or `production`. Editing `dw.json`.

**Files.** `src/core/{dw-config,b2c,workspaces,store,i18n}.ts`, `src/protocol.ts`, the setup view
of `src/panel/panel.tsx`, `src/pieces/sandbox/{ownership,status,worker}.ts`,
`src/pieces/errors/{seen,data-folder,worker}.ts`, `src/pieces/debugger/session.ts`, tests beside
each, `CLAUDE.md`.

**Contract.**
- `dw-config.ts` reads the entry chosen for the sandbox role, with no fallback to the plain
  keys, and says which names the file lists. A name chosen that the file no longer lists leaves
  the role `incomplete` (`sandbox_not_found`), never the plain keys in its place.
- The choice is kept per configuration file (the folder `b2c.configFolder()` names), in core's
  storage, so the worktrees that share a file share it. `core.status` gives the names and the
  one chosen; `core.chooseSandbox { name | null }` sets it.
- The values of every entry of `configs` are masked and refused in arguments like the rest of
  the file, chosen or not.
- `b2c.sandboxId(options)`: a hash of the sandbox's host, salted per machine, for a piece to
  tell one sandbox from another without holding its host.
- **Code versions.** A version is kept with the id of the sandbox it was deployed to and is
  deleted only when the sandbox role still has that id; otherwise it is listed as not deletable,
  as one whose file is gone. Changing the sandbox while a workspace uploads stops the upload,
  and the workspace shows that a deploy is needed.
- **Seen list.** One list per sandbox: `seen.json` keeps the plain keys' sandbox under
  `sandbox`, as today, and an entry of `configs` under `sandbox:<name>`. The read cursor is per
  list too.
- A debug session and a sandbox start or stop followed over several calls belong to the sandbox
  they began on: a change ends the session and stops following.

**Accepted when.**
- Tests: the role from an entry, from the plain keys and from a name no longer listed; masking
  of an entry not chosen; a version of another sandbox never deleted; a change while uploading;
  the two seen lists apart.
- Captures of the setup view with the plain keys chosen, with an entry chosen and with a name
  the file no longer lists.
- On a real `dw.json` with two sandboxes: status, an upload and a log read on each, and a
  version of the first left alone after changing to the second.

**Spikes.** None. **Depends on** phases 2, 3 and 5.

**Risks.** Deleting a code version on the wrong sandbox, which the sandbox id is there to
prevent. A name shown in a capture: fixtures use invented names.

### Phase 9. Settings in the setup view

**Scope.** The plugin's settings leave Orca's settings page and are chosen in the setup view,
with controls that fit each (a switch, a select, checkboxes, a text field), kept per project.
The manifest declares no setting any more.

- **Gone.** `configFile`: the plugin reads the workspace's `dw.json`, else its main checkout's,
  and nothing else. (`cartridgePath` was removed before this phase.)
- **`b2c`.** No setting while `b2c` is found on `PATH`. When it is not, the setup view shows a
  field for its path, kept for the machine, not per project.
- **Key suffixes** (development, staging, production): three text fields, folded away.
- **Metadata ref:** a switch to read it and a field for the ref, which keeps its default.
- **Error reads:** how often, as a select (off, 5, 15, 30 or 60 minutes), and which log files,
  as checkboxes.
- **Code version prefix:** none. (It was removed after this phase: a code version is named after
  its workspace's ticket, else `ws-` and its slug.)

**Out.** New settings. A settings page of the plugin's own outside the panel. Editing
`dw.json`. Values per workspace: a project's worktrees share its values.

**Files.** `src/core/{settings,store,workspaces,b2c,dw-config,i18n}.ts`, `src/protocol.ts`,
`src/manifest.base.json` and every piece's `manifest.json` that declares a setting, the setup
view of `src/panel/panel.tsx` with the blocks it needs in `src/panel/ui.tsx`, the pieces'
workers where they read a setting, tests beside each, `CLAUDE.md`, `README.md`. It rewrites
`src/core/settings.ts`, which every piece reads: no other phase runs beside it.

**Contract.**
- `settings.ts` stays the one place a piece reads a value from, typed as today; where the value
  is kept changes under it. A piece learns of a change as it does today.
- A value is kept per project in the plugin's storage, under the id Orca gives the project (the
  same for all its worktrees), and under the folder of its configuration file for a workspace
  with no project, as the sandbox choice is; the path of `b2c` per machine. A project with
  nothing kept reads the defaults, which are today's; so does one removed from Orca and added
  again, which gets a new id.
- `core.status` gives the values of the project the plugin works on;
  `core.setSetting { key, value }` sets one, refused through the common bridge when the value is
  not one the setting takes (a ref `git.ts` would refuse, a suffix with a character a key
  cannot hold).
- Nothing is carried over from Orca's settings and the plugin stops reading them: nobody had a
  value stored there when this phase was planned, and a stored value cannot be removed (S10).
  `settings:own` stays in the access list.
- A text field keeps its value on Enter and on a button beside it, never on each keystroke; a
  value the worker refuses leaves the control on the value kept.
- Nothing of `dw.json` is shown or kept by this phase: the setup view shows the plugin's own
  values only.
- The setup view stays within the panel's size budget and the panel's look: what is rarely
  changed is folded away, and every text is in both languages within `NOTICE_MAX_CHARS`.

**Accepted when.**
- Tests: each value read per project with its default; a change reaching the pieces that read
  it; a refused value; a workspace with no project; `b2c` not found showing its field and a path
  set there being used.
- Captures of the setup view at the default width and at 300 px: the settings as they come,
  the folded group open, and `b2c` not found.
- With the plugin loaded: a value changed in the setup view takes effect (the metadata ref
  switched off empties the storefronts; a key suffix changed to one `dw.json` does not hold
  shows its environment as not configured) and another project keeps its own.

**Spikes.** S10, answered. **Depends on** phase 8.

**Risks.** A value someone set in Orca's settings is not carried over: the release note says
the settings are now chosen in the setup view. The setup view growing past the panel's budget. An approval in Orca again, since the manifest
changes.

### Phase 10. Fixes from the live run

**Scope.** What the live run of phase 7 found broken, each with a test that fails before the fix:

- Opening a script from the debugger's view with no line typed is refused by Orca
  (`invalid_params`): the view sends `line: undefined`. No request carries an `undefined` value.
- A debugger session ended on its own ("Debugger was disabled externally") when the last
  breakpoint was removed with threads halted, before *Stop*. Find whether the plugin ends it (a
  breakpoint request, a missing keep-alive) or the sandbox does (a timeout of halted threads), and
  fix what is the plugin's; what is the sandbox's is said in the view in its own words.
- The editor's pop-ups (the value under the cursor, the hover, the hints, "No suggestions here")
  shrink to a column a few characters wide: each gets a sensible minimum and maximum width and
  wraps at words.
- A `Resource.msg` key that exists in no bundle is not underlined in a script of a cartridge on a
  storefront path: find where the problem is lost (the rule, the editor's request, the file's
  identity). Found: nothing is lost. Every storefront's path names a cartridge the checkout
  lacks, so by the rule of no false warnings no name is looked for on it, and nothing said so.
  The Problems view now says it in one notice with no button: how many storefronts, out of all,
  use cartridges that are not in the checkout.
- The setup view's state marks (environments, pieces) are grey while their words say ready.

**Out.** Anything not found in the live run.

**Files.** `src/pieces/debugger/`, `src/pieces/editor/`, `src/pieces/engine/` (the problems,
its worker and its view, for the notice), `src/panel/` for the marks, tests beside each.

**Accepted when.** Each fix has its failing-before test; the live run's cases pass with the plugin
loaded (a script opened from the view, a session that stays until *Stop*, a wide pop-up, the
notice of the names not looked for, a green mark). That an unknown key is underlined where
every path is complete is held by the engine's tests over its fixtures, not by the live run:
the checkout it ran on has no complete path.

**Spikes.** None. **Depends on** phases 7 and 9.

**Risks.** The session's end may be the sandbox's own rule, which the plugin can only report.

### Phase 11. A complete editor

What a person expects of any code editor, and colours that match Orca's own. Three parts, each
one pull request. 11.1 and 11.2 may run side by side: they share only `app.ts` (each adds the
line that starts its part), `CLAUDE.md` and `README.md` (each adds its own lines), and the second
to finish brings `main` in and runs the checks again. 11.1 owns `styles.ts` and writes its texts
in the engine's `i18n.ts`; 11.2 keeps its CSS in its own folder and owns the editor's `i18n.ts`.
11.3 follows 11.2.

**Out, for the three.** Multiple cursors, a minimap, refactoring, a command palette of the
editor's own.

**Contract, for the three.** Every new key is handled in the frame (no manifest keybinding, no
new approval), and none takes one of Orca's shortcuts.

#### 11.1 Colours, descriptions and completion

**Scope.**

- **Colours:** the palette S12's answer gives, one set per scheme, so a script, an `.xml` and a
  `.properties` look in the plugin's editor as in Orca's with its default colours. A class with
  a counterpart in Monaco takes its default colour (the table of S12's report goes in the
  brief); a new `type` class for a capitalised identifier; `true`, `false`, `null`, `this` and
  `undefined` as keywords; comments not italic. A class with no counterpart: `istag` as a tag,
  still bold; `expr` as a delimiter; `key` as Monaco's key of an `.ini`; `escape` as a string;
  `meta` as Monaco's metatag. A template has no reference in Orca's editor (Orca colours it
  with phase 1's grammar, by its own theme): its colours follow the rules above and are judged
  by eye.
- **A description:** the text `b2c docs read` gives is Markdown and is drawn raw today (a link
  as `[String](/docs/…)`, list dashes, the signature written again under the signatures). A
  reader written here, `src/pieces/editor/features/markdown.ts` (pure, loaded by the frame, no
  library), turns it into a short list of blocks (paragraph, list item, code) of plain text and
  code runs: a link by its words only, the signature not repeated. It reads the whole text
  before `words.ts` cuts it to its maximum, and the hover and a completion item's detail both
  draw its blocks, with `textContent`. The text is read at run time and never stored, as today.
- **Completion:** an empty `${` and the start of an expression offer what is there (`pdict`,
  `Resource`, `URLUtils`, `dw`, `request`, `session`, `customer`, the template's own names);
  every ISML tag is offered (checked against the official list) with a description written here
  and a link to Salesforce's page for it (its text is not copied).

**Files.** `src/pieces/editor/highlight/`, `src/pieces/editor/styles.ts`,
`src/pieces/editor/features/` (`markdown.ts`, `words.ts`, `hover.ts`, `completion.ts`, `ui.ts`),
the engine's `query/complete.ts`, `query/isml-tags.ts` and `i18n.ts` (the tags' descriptions, in
both languages), tests beside each, `CLAUDE.md`, `README.md`. Nothing of
`src/pieces/editor/surface/`, and not the editor's `i18n.ts`.

**Accepted when.** Tests of the highlighter's classes per language; the reader on invented
pages of each shape (links, lists, code, a repeated signature, a text cut short); completion in
an empty `${` and of every tag of the official list; `latency.test.ts` still within its bounds.
With the plugin loaded: a capture of a template and of a script in the plugin's editor
(`orca plugin shot <key> --editor <file>`, an invented file, in the scheme Orca is in), opened
and looked at; the owner looks at a script beside Orca's own editor in both schemes, and at a
`dw.*` hover.

**Spikes.** S12, answered. **Depends on** phase 10's pop-ups.

**Risks.** A person whose Orca takes the editor's colours from the terminal sees other colours
in Orca's editor than here.

#### 11.2 Editing commands

**Scope.**

- **Find and replace** (`Ctrl+F`, `Ctrl+H`): a bar at the top, case and whole word, next and
  previous, replace one and all, as one undo step; **go to line** (`Ctrl+G`).
- **Occurrences:** the other places of the word under the caret highlighted; the matching
  bracket, and the matching ISML or HTML tag, highlighted.
- **Typing helps:** brackets and quotes closed as they are opened (and typed over); `Ctrl+/`
  comments and uncomments the lines (`//` in a script, `<iscomment>` in a template); `Alt+Up` and
  `Alt+Down` move lines, `Shift+Alt+Down` duplicates them.

The keys are the usual ones: S13 found that each reaches the frame and is free.

**Files.** `src/pieces/editor/surface/` (the model, the view, the history), a new
`src/pieces/editor/commands/` for the find bar and the commands, with their CSS in a `styles.ts`
of its own there (the find bar, the occurrences, the matching bracket and tag), `app.ts` to start
them, the editor's `i18n.ts`, tests beside each, `CLAUDE.md`, `README.md`. Nothing of
`highlight/`, `features/` or the editor's own `styles.ts`: the new keys are added with the
surface's `addKeyHandler`, as the features' are. Handlers run in the order `app.ts` adds them:
the features first, so an open pop-up takes Escape, Enter and the arrows before the find bar
does, with a test of Escape with a pop-up and the bar both open.

**Contract.** Find and replace work in the buffer and its history, so undo and the sync with
outside writes keep working; breakpoints' marks follow a moved or duplicated line as
`line-diff.ts` already has them.

**Accepted when.** Tests of each command through the model (no DOM); find and replace on a
3,000-line file within a time bound; with the plugin loaded, a capture of the editor with the
find bar open (an invented file), opened and looked at, and, the owner typing, every new key
behaves, on a Spanish layout too.

**Spikes.** S13, answered. **Depends on** phase 10.

**Risks.** Keys that collide with Orca's or with AltGr text on a Spanish layout.

#### 11.3 Folding

**Scope.** Folding of blocks (a script's braces, a comment of several lines) and of tags (ISML
and HTML elements, `<isscript>`): a mark in the gutter beside the line that opens one, a folded
range drawn as one line with a sign that it hides lines, unfolded by a click, by a caret that
lands inside it (a find, a go to line, a definition) and by an edit in it. Folding is the view's
only: the text, the selection's offsets, the history and what is saved are unchanged.

With it, the fills 11.2's contrast test left out (the owner's yes): the fills of the occurrences
of the word at the caret and of the matching bracket, and the selection's, keep every syntax
colour of both schemes readable over them, as find's matches do.

**Files.** `src/pieces/editor/surface/` (the view and its gutter; the model only for the lines
hidden from caret movement), a new `folding.ts` beside it for the ranges, read from the engine's
parsers, `src/pieces/editor/styles.ts` for the gutter's mark and the folded line,
`src/pieces/editor/commands/styles.ts` and its test for the fills, tests beside each,
`CLAUDE.md`. It rewrites parts of the view 11.2 changed: it runs
after 11.2 is merged.

**Accepted when.** Tests of the folding ranges of a script and a template (invented fixtures,
and the broken ones the parsers recover from); of caret movement and selection across a folded
range through the model; scrolling a 3,000-line file with folded ranges within phase 7.1's
bound; the breakpoint marks and the problems' underlines stay on their lines with ranges folded;
the contrast test of `commands/styles.test.ts` holds the occurrence and bracket fills to the
ratio it holds find's matches to, for every syntax colour of both schemes, and the selection's
with the fallback colour (Orca's own colour, which the frame cannot measure, is looked at in the
loaded editor in both schemes);
with the plugin loaded, a capture of the editor with a range folded (an invented file), opened
and looked at, and the owner folds and unfolds in a template and a script.

**Spikes.** None. **Depends on** 11.2, and on 11.1 for `styles.ts`.

**Risks.** Folding that fights the virtualised text layer: every place that turns a line number
into a row on screen (the gutter, the underlines, `boxAt()`, `posAtPoint()`) has to know it.

### Phase 12. The panel in Orca's style

Every view of the panel redrawn after Orca's own tabs (sessions, files, source control): a
header with a title, a subtitle and icon actions; tabs where a view has modes; sections with a
count that fold; compact rows with a title, a subtitle and pills. As far as S11's answer allows:
the tabs are the underline strip, the header and the rich row are built once in
`src/panel/ui.tsx`, a section's count is written in its title and its actions sit in the header
above it. Two parts, each one pull request, 12.2 after 12.1. Phase 12 runs after phase 11: both
rewrite parts of `CLAUDE.md`, and the owner asked for the editor first.

**Out, for both.** New features in any view beyond those listed; a second window or a dialog,
which Orca gives a panel none of.

**Rules of the style, for both.**

- A control has one label, beside it when it is a switch or a state and above it otherwise,
  never a label stacked on a group title of the same weight (today's *Analysis*,
  *Read metadata ref*, *Metadata git ref*).
- A path in a row is cut by `truncate`, with the file's name as the row's title, so a name is
  never broken in two.
- The rich row (an icon, a title, a subtitle, pills, actions) costs 19 nodes as 12.2 built
  it (S11 measured 16 with a link title and the pills under it; one more puts the pills on the
  title's line, two more draw the title in a list item, which a link's wrapped lines needed to
  stand at the left) and the plain one (a title with its pills on its line, a description
  under it) 12. A view draws at most one list of rich rows that can grow (one paged to
  `MAX_ROWS`), and every other such list in it uses the plain one; a short list of a fixed
  size (the setup view's environments and pieces) may be rich rows too. So a rich row has room to grow: it may cost up to 28 nodes
  (`RICH_ROW_MAX_NODES`), with which a full list of them, a full plain one and ten fixed rich
  rows make 4,284 of `VIEW_BUDGET`'s 4,500. A test holds the row under that ceiling and the two lists within the
  budget. Each view's part says which row each of its lists uses.
- Every text in both languages within `NOTICE_MAX_CHARS`.

#### 12.1 The blocks, the shell and the setup view

**Scope.** The new blocks of `src/panel/ui.tsx` (the header, the two rows, the section with its
count, the control with its label), beside the old ones, which stay until 12.2 has moved every
view off them; the shell (the bar, the status line); and the setup view on the new blocks, its
groups and words read plainly: *Workspace* for what was *dw.json file*; one *Errors* group with
*Check every* and the log files; *Read metadata* and *Metadata location* for the ref's switch
and field; every other text read again the same way. *Panel look* in `CLAUDE.md` rewritten for
the new style, saying which blocks are the old ones and that they go with 12.2.

**Files.** `src/panel/` (the shell, `ui.tsx`, the setup view, core's scenarios),
`src/core/i18n.ts` (the setup view's words), tests beside each, `CLAUDE.md` (*Panel look*). No piece's folder.

**Accepted when.** Core's scenarios captured at the default width, each capture opened and
looked at; a test of the cost (`treeCost`) of each new block with the longest content its texts
allow, and of a list of `MAX_ROWS` of each row; the shared tests
(`panel.test.tsx`) and each piece's still pass, the pieces' views unchanged; with the plugin
loaded, the owner checks the setup view at the default width and with the sidebar at the
narrowest Orca lets it go, in both languages (a capture can neither draw a narrow panel nor set
the language).

**Spikes.** S11, answered. **Depends on** phases 10 and 11.

**Risks.** A style the panel's components cannot reach (S11).

#### 12.2 The pieces' views

**Scope.** Each piece's view on the new blocks, and the old blocks removed from `ui.tsx`.

- **Sandbox:** only projects with a configuration file are listed; no *Other projects*. The
  worker's state says of each workspace whether its project has a configuration file (today it
  says only `inProject`, true for all when no project is in use), and the view lists by it.
  Rich rows for the workspaces.
- **Errors:** rich rows for the new errors, plain ones for the seen.
- **Debugger:** no *Scripts* section and no source table; breakpoints are set in the editor,
  and the view keeps the session, the threads, the stack, the variables and the breakpoints
  (plain rows, the variables a `Tree` as today). The requests only that section made (the list
  of scripts, a script's lines: `debugger.scripts`, `debugger.source`) are removed with
  `source.ts` and what of `files.ts` only they used (the list by cartridge and folder). The walk
  that finds the workspace's cartridges and their scripts stays, since `isScriptPath`,
  `debugger.breakpoint`, `debugger.setBreakpoints`, `debugger.file` and `debugger.hover`, which
  the editor and the Errors view use, read it.
- **Problems:** rich rows, a file's name as the title and its path under it. A new scenario,
  the notice of the names not looked for over no problems at all, whose empty state says only
  that nothing else was found, so the two do not contradict each other.

**Files.** Every piece's `section.tsx`, `i18n.ts` and `scenarios.ts`; `src/pieces/sandbox/`
`protocol.ts` and `worker.ts` for the project's file; `src/pieces/debugger/` `protocol.ts`,
`worker.ts`, `files.ts`, `source.ts` for what is removed; `src/panel/ui.tsx` for the old blocks
removed; tests beside each, `CLAUDE.md`. It rewrites every view: no other phase runs beside it.

**Accepted when.** Every scenario captured at the default width, each capture opened and looked
at; a test of the cost of each view's fullest scenario, every list in it filled to its cap
(`MAX_ROWS`, `MAX_CHILDREN`), within `VIEW_BUDGET`; the slow-view guard holds; no module imports
a block that was removed; with the plugin loaded, the owner checks each view at the default
width and with the sidebar at its narrowest, in both languages.

**Spikes.** S11, answered. **Depends on** 12.1.

**Risks.** The panel's size budget with richer rows.

### Phase 13. The service logs

**Scope.** The service framework's logs (`service-`, the calls to outside services) join the
log files a read can take (`LOG_FILES`), offered in the setup view with the others as *Service calls* (*Llamadas a servicios*).

**Out.** Reading any level but ERROR and FATAL; showing a call's payload or any free text of a
service entry; saying which file the missed-entries line is about (with `service-` chosen it
may show for the service files while the error files were read whole).

**Files.** `src/core/settings.ts` (`LOG_FILES`) and `settings.test.ts`, `src/core/i18n.ts` (the
file's name in the setup view) and core's scenarios; `src/pieces/errors/reader.ts` (which
entries are a service's, the cut, and the shapes listed at its top), `signature.ts` (what a
service entry is signed by) and `digest.ts` (the sample of a service entry, the entries left
out of a read, and the arguments of each call of a read), `worker.ts` (a read's calls, one per
file chosen), `section.tsx` and the piece's `i18n.ts` (the title of a row whose sample has no
text), their fixtures, tests beside each and the read-level tests in the piece's
`worker.test.ts`; `README.md` (the log files of its *Configuration*), `CLAUDE.md`.

**Contract.** Of a service entry nothing is kept but tokens: no free text, so nothing of a
call's payload, in a signature, a sample or `seen.json`. S14 found where a payload would be.

- **A service entry** is an entry whose logger is `custom.service.<rest>`, whatever file it came
  from, or any entry of a `service-` file, whatever logger the reader found for it or none (an
  entry on a thread shape the reader does not know, a notice written under another logger): the
  reader knows each entry's file (`LogEntry.file`). The names `custom.service.`, `HEAD` and
  `COMM` are matched as written, upper and lower case told apart.
- **Its service id and category** come from the logger: the category is what follows the last
  dot of `<rest>` when that is upper-case ASCII letters, the service id what stands before it;
  with no such last part the whole `<rest>` is the id and there is no category. An entry of a
  `service-` file with no service logger has neither, and a logger the reader found for it is
  neither signed nor kept: it is signed by its level and pairs alone.
- **Its pairs** are the values of `status`, `errorCode` and `unavailableReason` found in the
  first line of its text before the first `errorMessage=`, each kept only when it is a token: 1
  to 64 ASCII letters, digits, `.`, `_` or `-`. Nothing from the first `errorMessage=` on is
  read, and nothing of the entry's later lines: no trace and no frames, since a body of several
  lines would be read as one. This happens in the reader, before anything is normalised, signed
  or sampled.
- **Its signature** is the service id as the logger gives it (whatever its characters: it is
  hashed, and the logger is kept as a custom logger's is today), the category, the entry's
  level (which `digest.ts` hands over; the identity does not see it today) and the pairs; never
  through `normalize`, whose rules are for free text (a service id holding `token` would
  swallow the pair after it, one ending in a country code would read as a host), and not the
  pipeline or controller that made the call: one failing service read from four controllers is
  one error. An entry with no pairs (a `LOG` line at ERROR, a `HEAD` line that lost them) is
  signed by its service, category and level alone, so every such message of one service is one
  row.
- **Its sample** has as its text the pairs found, written `key=value` in the order above (none:
  an empty text, and the row's title is then the logger, or a fixed label of the piece's words
  when it has none), masked but not normalised; its logger when it is a service's (so the
  service id is kept, in `seen.json` too), its level, no pipeline and no frames.
- **An entry of category `COMM`** (a request, a response, a call's URL) is left out of a read
  whatever its level: not counted, not signed, not sampled.
- **One call per log file chosen.** `b2c logs get` with a level reads the files newest first
  and stops at five times `--count` entries of any level (1,000 here) before it filters by
  level and date (read in b2c 2.11.0's code), so in one call for every file a file that holds
  every level (`service-`, `custom-`) can fill that fetch and leave the error files unread,
  with nothing said. A read so makes one `logs get` per entry of `LOG_FILES` chosen, one after
  the other, each with the same levels, `--count`, `--since`, folder and sandbox id, and takes
  their entries together (an entry two calls return counted once). The read is whole or
  nothing: when a call fails, nothing is recorded, the cursor stays and the read says why, as
  today. Each call is looked at for missed entries on its own (the count returned and the bytes
  of error entries, per call; the growth `logs list` shows, per file as today), so the line on
  missed entries shows when any call may have missed some. Inside the files of one kind the
  fetch's limit stays: a burst of INFO lines in the `service-` files can still hide an error of
  theirs, never one of the error files.
- **Every other error keeps its signature.** What is not a service entry is read, signed and
  sampled as today, to the byte: no seen error reads as new because of this phase.

**Accepted when.** Before any change of the rules, the signatures today's code gives every
entry of the piece's fixtures are committed as an expected list, and a test holds every entry
that is not a service's to it. Tests at the level of a read (the piece's worker over a stand-in
`logs get` answer, then the text of `seen.json` and the view's state), on invented entries of
the shapes S14 found (the `HEAD` error and its OK line, the `COMM` lines, the two `LOG` lines,
each with the request thread and with a plain thread; a `HEAD` error on a job's thread, which
S14 did not see; all under `example.com`): two entries that differ only after `errorMessage=`
have one signature, and a marker written there, or in the free text of a `LOG` line at ERROR,
appears in no sample and nowhere in `seen.json`, for a JSON, an HTML, an XML and a plain-text
body, one of several lines with a line shaped like a frame, one with spaces and `=` in it, the
repeated-message notice quoting a `HEAD` error under the service's logger and under a system
logger, and an entry of a `service-` file whose logger the reader cannot find; the same service
error from several controllers is one signature, and two error codes of one service are two; a
service id holding `token`, one ending in a country code, one with dots and one that is no token
keep their pairs whole and their own signatures; a logger with no category is read; a row whose sample has no
text draws its logger, or the label, as its title; a `COMM` entry at ERROR is in no count. A capture of the setup view's scenario with the file offered,
opened and looked at. With the plugin loaded, a read of a sandbox whose service log holds errors
(chosen in the setup view's sandbox choice), with the file chosen: its rows show only pairs, and
`seen.json` holds no `errorMessage=` and, for a service logger, no text but pairs; the same
window read with `error` and `customerror` alone says whether a service error also lands in the
`error` files (S14 checked only `customerror`). When no sandbox holds a service error then, the
read-level tests stand in and the report says it was not seen live.

**Spikes.** S14, answered. **Depends on** phase 12 (it runs after 12.2; phase 14 may run beside it).

**Risks.** These files hold every level and are large: a read sees only their last 64 KB, so
"some entries may have been missed" shows on a first read, after a long gap and in a burst
(S14: one read of eight). `b2c` cuts to `--count` after the levels, but fetches at most five times
`--count` entries of any level first (b2c 2.11.0's code, read when the sandbox could not be):
the owner chose one call per file chosen, written in the contract, which also ends the same
loss with `custom-` chosen; a later b2c may fetch another way, and the read-level tests hold
only what the plugin asks, not what b2c answers. A service error that also lands in an `error` file has the same signature there
(the rule goes by logger), so it is one row counted twice; service text found there under a logger that is no service's
is outside this rule, and is reported, not handled here. What is lost by keeping no text:
a new kind of failure behind the same error code, on a service already marked as seen, no
longer reads as new, and every message a project's code logs at ERROR through one service's
logger is one row. The weekly report's own server reads the logs outside this repository: this
cut does not reach it.

### Phase 14. Names that cannot be confirmed

**Scope.** A checkout whose storefronts all name a cartridge it does not hold (one kept in
another repository) gets no warning today for a template, a resource key, a bundle or a form
include that exists nowhere: by the rule of no false warnings nothing is looked for on such a
path, and only the Problems view's notice says so. Phase 10's first round reported such a
resource key (`resource_unconfirmed`, as `info`, naming the cartridges) and the owner had it
removed for the notice; with the notice seen on a real checkout, the owner now asks to be told,
in another form: a severity of its own, a filter apart, never a notification, templates,
bundles and form includes too, and a count where there were names.

- **The rule, written once.** A name a file uses is *unconfirmed* when all of these hold: the
  file's cartridge is on at least one storefront path; every path it is on names a cartridge
  the checkout lacks; no cartridge of those paths that is present has the name; and no
  cartridge the checkout holds, on a path or not, has it. Otherwise everything is as today: a
  file on a complete path that lacks the name and an incomplete one keeps its `*_partial`; a
  file on no path gets nothing; a name some cartridge present has gets nothing.
- **Codes:** `template_unconfirmed`, `resource_unconfirmed`, `bundle_unconfirmed` and
  `form_include_unconfirmed`, of a new severity below `info`, `unconfirmed`. The words say the
  name was not found in this checkout and may be in a cartridge that is not here, with how many:
  the number of distinct missing cartridges across the file's paths, never their names; never
  that the name does not exist. Custom attributes, site preferences and routes are as today.
- **Counted apart.** A file's unconfirmed problems are cut at a cap of their own, after its
  others, so they never push an error or a warning past `MAX_FILE_PROBLEMS`. They are never
  counted for a notification, alone or beside others (`newProblems` leaves them out).
- **Problems view:** a filter of their own with its own count. *All*, the counts of errors and
  warnings, a file's worst severity and the number of files never include them: a file with
  only unconfirmed problems is listed under their filter alone. The notice stays, its words
  (both languages, within `NOTICE_MAX_CHARS`) saying that such names are listed as not
  confirmed; with nothing else found, the empty state under *All* says so without contradicting
  it. The filter and the rows are drawn with what phase 12.2 left.
- **Editor:** a dotted underline in a muted colour, told from a warning's without colour too,
  and the hover's section for it says the same words.
- **First, the numbers.** Before anything is drawn, the implementer counts on the real checkout
  (read-only, printing numbers only) how many names the rule gives, per code, and the owner
  sees them: the phase goes on only with the owner's yes to that amount. With a no it stops
  there, nothing is merged, and the notice stays as phase 10 left it.

**Out.** Reading a cartridge the checkout lacks from anywhere else (another folder, a git ref,
the sandbox); a setting to turn the rule on or off.

**Files.** `src/pieces/engine/problems/` (`problem.ts` for the severity, the codes, the counts
and `newProblems`; `lookup.ts`; `code.ts`; `forms.ts`; `analyse.ts`; `checkout.ts`; `list.ts`),
the engine's `index.ts`, `i18n.ts`, `section.tsx`, `scenarios.ts`, `protocol.ts` and `worker.ts`;
in the editor, `surface/view.ts` (the underline's tones), `features/problems.ts`,
`features/ui.ts`, `features/words.ts`, `features/dom.ts` and `styles.ts`; the fixtures of
`fixtures/problems/`; tests beside each; `CLAUDE.md` (the rule *No false warnings*, the
paragraph on the notice of the paths not checked, and *Panel look*'s line on it).

**Contract.** `presence` of `lookup.ts` gets a result kind of its own for it, apart from `doubt`
(a file on no path) and from `found`, which today also stands for "in doubt on every path". No
existing code changes its meaning or its severity: the problems of `fixtures/problems/` as they
are today are committed as an expected list first, and a test compares against it after, the
new codes aside.

**Accepted when.** The numbers of the real checkout, per code, given to the owner, and the
owner's yes to them, before the rest. Tests over an invented checkout with one complete path
and one that names a missing cartridge, by file: a file on the complete path only (the name missing everywhere is a
warning, as today), one on the incomplete path only (unconfirmed), one on both (`*_partial`,
unchanged), a name present in a cartridge of the incomplete path (nothing), a name present only
in a cartridge on no path (nothing), a file on no path (nothing); the cap of their own, with a
warning kept in a file past it; no notification, alone or mixed; the expected list unchanged;
`posts.test.ts` and the engine's timing tests still pass; the view's scenario with the filter
chosen, captured, opened and looked at; with the plugin loaded on the real checkout
(read-only), the owner sees them listed and underlined, and the report gives its `analysisMs`
before and after.

**Spikes.** None. **Depends on** phase 12.2 (the Problems view) and 11 (the editor's styles and
surface).

**Risks.** Noise: a project that keeps many templates and bundles in the cartridges it lacks
gets a long list. It is why they are counted apart, a filter apart and never a notification,
and why the owner sees the numbers first.

## 7. Task graph

```mermaid
graph TD
  PLAN[Plan approved] --> P0[0 Base]
  P0 --> P1[1 ISML]
  P0 --> P2[2 Sandbox and upload]
  P0 --> P3[3 Errors]
  P0 --> P5[5 Debugger]
  P0 --> P61[6.1 dw index]
  P0 --> P62[6.2 Syntax]
  P3 --> P4[4 Bot]
  P62 --> P63[6.3 Checkout index] --> P64[6.4 Queries] --> P65[6.5 Problems]
  P61 --> P64
  P64 --> P71[7.1 Surface]
  P71 --> P72[7.2 Language features]
  P65 --> P72
  P71 --> P73[7.3 Breakpoints]
  P5 --> P73
  P2 --> P8[8 Sandbox selector]
  P3 --> P8
  P5 --> P8
  P8 --> P9[9 Settings in the setup view]
  P73 --> P10[10 Fixes from the live run]
  P9 --> P10
  P10 --> P111[11.1 Colours, descriptions, completion]
  S12[S12 Editor colours] --> P111
  P10 --> P112[11.2 Editing commands]
  S13[S13 Editor keys] --> P112
  P112 --> P113[11.3 Folding]
  P111 --> P113
  P111 --> P121[12.1 Blocks, shell, setup view]
  P113 --> P121
  S11[S11 Panel components] --> P121
  P121 --> P122[12.2 The pieces' views]
  P122 --> P13[13 The service logs]
  S14[S14 Service logs] --> P13
  P122 --> P14[14 Names that cannot be confirmed]
  P113 --> P14
```

Every phase node stands for the same chain: implementer, reviewer, fixer until the reviewer
approves, live check, merge, report.

| Wave | In parallel (at most four workers) | Waits for the owner |
| --- | --- | --- |
| Done | 0, 1, 2, 3, 4, 5, 6.1 to 6.5, 7.1 to 7.3, 8, 9, the live run of phase 7, 10, 11.1 to 11.3, S11, S12, S13, S14 | |
| Next | 12.1 | the owner checking the setup view |
| Then | 12.2 | the owner checking each view |
| Last | 13, 14 | the owner reading the sandbox's service log; the owner's yes to 14's numbers, then looking at the unconfirmed names in the view and the editor. The second to finish brings `main` in (`CLAUDE.md`) |

At the end of each phase the owner gets: what went in, the proof (check output and capture),
what was not verified, the problems found and what comes next.
