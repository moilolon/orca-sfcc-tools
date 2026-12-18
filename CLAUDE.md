# SFCC Tools for Orca

Orca plugin for working on a Salesforce Commerce Cloud (SFCC) project: ISML, cartridge
upload, sandbox status, the new errors of its log, the debugger, the problems of the checkout
and an editor of its own. One plugin holds everything.

`README.md` is the cover for visitors, laid out like every moilolon repo: *What this is*, *What
it includes* (the pieces), *How it works*, *Configuration*, *Getting started* and the shared
footer, with no folder tree, long code or roadmap.
The details below are for Claude. `docs/plan.md` is the build plan: phases, contracts, spikes.
Changing it needs the owner's yes.

## Structure

- The plugin follows the shape of `C:/Developer/PERSONAL/orca-obsidian-notes`: a Node worker
  and a components panel that Orca loads from source, with no build. Tests sit beside each
  module (`*.test.ts`).
    - `orca-plugin.json` is **generated**: `npm run manifest` merges `src/manifest.base.json`
      (identity, engine, access list, the panel; it declares no setting, see `settings.ts`) with every
      `src/pieces/*/manifest.json`, pieces in alphabetical order. Never edit it by hand (only the release app does, to bump its version together with the base's); a test
      fails when it differs from the merge. Two branches that both changed it conflict only
      there: run `npm run manifest` again. A fragment may only hold `contributes`. Two pieces
      may declare the same hook or event: it is emitted once, and fails when their options
      differ.
    - `src/core/`: what every piece shares. `piece.ts` (the piece contracts and `PIECE_IDS`),
      `b2c.ts` (the only module that starts `b2c`), `b2c-version.ts` (what `core.status` says
      of b2c: `b2c --version`, run by `version()` with `VERSION_TIMEOUT_MS`, 100 s, read once per
      executable (`executable()` of `CoreB2c`, the `b2cPath` setting else PATH, found on every
      status with no process, so a b2c removed or another path is told at once) and shared by every
      status meanwhile, one process at a time; a status waits for it at most `VERSION_WAIT_MS`
      (3 s), then answers what is known (`checking` with nothing) and `core.changed` (`b2c`)
      follows when the read ends with something else. **No outcome of a read starts another
      read:** whatever it ends with (a version, `no_version`, `b2c_timeout`, `b2c_failed`, a refusal
      before its process started) is kept as the answer for that executable, and a read starts only
      when asked on purpose: nothing kept for the executable found now (the first status, a path
      changed), the setup's refresh (`core.status { recheck }`), or an answer older than
      `VERSION_TTL_MS` (15 minutes), still answered at once and read again behind it, so a b2c
      upgraded in place is told then, or at once by the refresh. A timeout keeps a version known,
      and with none is `b2c_timeout`, slow to answer, never not found. A read stopped, or whose
      executable changed while it ran, keeps nothing: the status waiting asks once more for the b2c
      found now, and one that said `checking` for it is told (`core.changed`). After `dispose()`
      the read running is stopped and nothing is started, kept or told; a post that throws is
      dropped), `dw-config.ts` (the only module that
      reads `dw.json`, called only by `b2c.ts`; the sandbox role reads the plain keys or the entry
      of `configs` chosen, see *Rules*), `instances.ts` (the four roles, the role guard
      with `ALLOWED_COMMANDS`, and `ALLOWED_FLAGS`), `settings.ts` (the plugin's own settings,
      chosen in the setup view, typed, and the one place a piece reads a value from,
      `PieceContext.settings`: the key suffixes of development, staging and production, whether
      the engine reads the metadata ref (`readMetadataRef`) and which (`metadataRef`), how often
      the sandbox's errors are read (`errorsInterval`, one of `ERRORS_INTERVALS`: off, 5, 15, 30 or
      60 minutes) and which log files (`errorsFilter`, some of `LOG_FILES`, `service-` among them),
      and the b2c to run
      (`b2cPath`). No setting names a code version: a `codeVersionPrefix` or `ticketKeys` an earlier
      version kept is never read (`coerceValues` takes only `PROJECT_SETTING_KEYS`) and is refused
      as `setting_unknown`. The manifest declares none and
      Orca's settings are never read, nor anything carried over from them (spike S10: a value
      stored there cannot be removed); `settings:own` stays in the access list. Each value but the
      b2c path is kept per project in core's storage, `settings` (scope to values): under
      `project:<id>`, the id Orca gives the project (one for all its worktrees); for a workspace
      with no project, under `folder:<folder>`, the folder `b2c.configFolder()` names for it, compared
      as the sandbox choice compares it; else nowhere (no workspace, a remote one, or one with
      neither a project nor a `dw.json`), when the defaults are read and nothing of a project can
      be set (`settings_no_project`). **A value is read for a target** (`ScopeTarget`): the project
      of the folder a call names (`configRoot`), of a workspace by its id (`workspaceId`), else of
      the workspace the plugin works on. An operation that names its folder in each call (a log
      read, a deletion) so reads one project's values throughout, whatever the focus does: the
      runner reads the suffixes of the folder whose `dw.json` it reads, the errors piece a read's
      log files from its folder's project, the engine each index's ref from its own workspace's
      project.
      Where a target's values are kept is told by `CoreWorkspaces.locate` from one list
      (`createSettingsScope`): for the workspace worked on, the very list `active()` decided it
      by; a row naming its project is enough; no project is told only by a whole list that shows
      the workspace (a folder named is matched to its workspaces, or to those whose file is in it,
      a main checkout: each workspace's configuration folder is asked once per list, kept while the
      list is the same and at most `FOLDERS_TTL_MS`). A list that fails, is cut short or does not show it tells nothing: the last
      scope told for that target (per workspace, per folder, and for the workspace worked on, in
      memory) is read, no change is told, and a write is refused (`settings_unavailable`); a
      target never told is refused too (`settings_unavailable`), never read as the defaults: the
      runner then starts nothing and an errors read reads nothing.
      A read refused before any state was told (the worker started while Orca could not say) leaves
      its reader on what it had; the first state of the project worked on told for sure is then
      told as a change of every key, once, and until it is, that project is asked again on every
      good answer for another target, on every focus change, and by a retry that backs off
      (`retryDelay`: `SETTINGS_RETRY_MS`, 5 s, then twice as long each time up to
      `SETTINGS_RETRY_MAX_MS`, 5 minutes, where it stays and never stops, so a worker nothing asks
      still finds its project; told, it stops): so the errors timer starts, the
      engine configures its index with its project's ref, the sandbox posts its state again and the
      panel reads the setup, whichever came first, the worker's start or the first good list. A project with nothing kept, or removed from Orca and added
      again (a new id), reads the defaults, today's: `-dev`, `-stg`, `-prd`, the ref read and
      `origin/data/metadata`, off, `error` and `customerror`. The b2c path is the machine's,
      `b2cPath` in core's storage: empty is `b2c`, looked for on PATH. `checkSetting` decides
      whether a value is one its setting takes, and the code of a refusal: `suffix_invalid` (up to
      16 letters, digits, `.`, `-` or `_`; empty turns the environment off as before),
      `ref_invalid` (`validRef` of `src/core/git-ref.ts`, the one rule, which the engine's
      `git.ts` takes too, never a copy; the empty one too, *Read metadata* being what turns the ref off), `interval_invalid`,
      `log_files_invalid` (none, or one not offered), `b2c_path_invalid` (a control character, or
      past 1,024 characters), `setting_invalid`, `setting_unknown`. A write carries the token of the
      scope the view showed (`core.status`, a salted hash of the scope, never the scope) and is
      refused for any other (`settings_scope_changed`). A change of the project worked on's values,
      set in the setup view or another project's taken on a focus change or a pick or release
      (`workspaces.onUploadingChanged`), is told once per key whose value is now another
      (`onDidChange`), from the newest state told for sure; a read of another target tells nothing), `sandbox-choice.ts` (the
      sandbox chosen per configuration file, `sandboxChoices` in core's storage, keyed by the
      folder `b2c.configFolder()` names so worktrees that share a file share it; and
      `sandboxSalt`, 32 random bytes made once per machine; read only by `b2c.ts`), `store.ts`
      (storage, one namespace per piece), `workspaces.ts` (the workspace list; the uploading workspace
      with its code version: `uploading()`, `upload()`; and the workspace the plugin works on,
      `active()` (read through `activeWorkspace()`) with its reason, whose folder `configRoot()`
      names: the uploading one; else the focused one when it has a configuration file
      (`b2c.hasConfig`, which reads nothing, bounded by `HAS_CONFIG_BOUND_MS`); else the last
      local workspace focused with one, or released from uploading with one, kept by id in core's
      storage (`keptWorkspace`), let go once a whole list lacks it, it is no longer local or its
      file is gone (asked each time it is read); else the focused one. Each focus change is heard
      (`workspace.changed`, core's one event, `focusMoved()`, awaited by `active()`), so the kept
      one is the last focused with a file even when nothing asked. A burst is coalesced: one step
      runs at a time with one list, and the changes that come while it runs only record their
      workspace, taken in together by one more step, the newest with a file kept; so `active()`
      waits for at most two lists, however many changes came. A step whose list fails asks once
      more at once, then leaves its changes to the next step (a change to no workspace too) or to
      the next `active()`, which takes them in with its own list (again, while a drain that ran
      meanwhile carried more) before it reads the focus, so a failed list drops none. Every event
      that may keep a workspace takes a tick when it happens (a focus change when Orca tells it, a
      release when it is asked, `active()`'s read of the focus when it starts), and only a newer
      tick replaces what is kept, whatever order their writes land in (every read and write of the
      kept id goes in turn, each one's read, check and write ended before the next reads, so a
      stale read never skips a write; `active()` reads the kept id in that turn too, and reads
      again once a change that came while it read is taken in): a release keeps the
      workspace released over every change made before it, never over one made after it, even
      while it reads storage. So the kept one is never older than one list per change would keep,
      but for a workspace removed before its changes are taken in: whether it had a file cannot be
      asked any more, so it is skipped and the newest one still listed with a file is kept, where
      one list per change would have kept it and then let it go. Every change of one drain gets
      the same promise, and the worker reads
      the settings and the panel's workspace again once per drain (`workspaceMoved`), so a burst of
      60 changes costs the whole worker a few lists. A remote workspace is never asked about nor kept. The setup view says which
      workspace and why (`CoreStatus.workspace`); the status line's tooltips do not, as a name has
      no bound and a tooltip is held to `NOTICE_MAX_CHARS`), `i18n.ts` (texts, English and Spanish),
      `open-file.ts` (opens a file of a workspace at a line through `orca file open`; with
      `inEditor`, a file of a type the plugin's editor takes (`EDITOR_EXTENSIONS`) through
      `orca plugin open <plugin-key> --editor <file>`, after recording the file and its line in
      `EDITOR_OPENS` for the editor to find; the key is found at run time in
      `orca plugin list --json`, the one running plugin whose key ends with `.sfcc-tools`, and
      without it, or when that call fails, the file opens through `orca file open`).
      `b2c.ts`, `open-file.ts` and the engine's `checkout/git.ts` are the only modules that start
      a process: `open-file.ts` imports nothing of `b2c.ts` or `dw-config.ts`, starts `orca.exe`
      (or `orca`) directly, never through a shell or a `.cmd`, with the worker's environment plus
      `APPDATA`, `LOCALAPPDATA` and `USERPROFILE`, and opens only a file inside the workspace.
      `git.ts` is held to the same (see the engine below).
      `test-support.ts` holds the invented `dw.json` and the fake process the tests use;
      `b2c-commands-fixture.ts` lists every command of the b2c the allow list was checked
      against, for the tests that walk it.
    - `src/protocol.ts`: the panel–worker contract (`core.status { locale?, recheck? }`, whose
      `b2c` is one of four states: found, with its version; `checking`, a first read of it still
      running; `b2c_timeout`, slow to answer; or missing, with its `reason` (`b2c_not_found`,
      `b2c_failed`, `no_version`, …); `recheck` reads b2c's version again; and whose `sandbox` gives the
      names the file lists under `configs`, the one chosen and `file`, the token of that file (a
      salted hash of its folder, never the path); `core.chooseSandbox { name | null, file }` sets
      it, refused with nothing chosen (`sandbox_not_found` for a name the file does not list,
      `sandbox_file_changed` when `file` is not the token of the file the choice would apply to
      now), after which the view reads the setup again; the worker posts `core.changed`
      (`workspace`) when a focus change moves the workspace the plugin works on, so the names shown
      are always that file's; `core.status` gives `settings` too, the values of the project worked
      on, whether they are kept (`kept`), the token of their scope (`token`, null when nothing can be
      set), `unknown` when the project cannot be told and never was, `stale` when the values are the
      last told while it cannot be now, and the b2c path set for the machine with the
      home folder as `~`; `core.setSetting { key, value, token }` sets one (a project's value with
      that token, the b2c path with none; a leading `~` of a b2c path is the home folder), refused
      through the bridge with `checkSetting`'s code, `settings_unavailable` or
      `settings_scope_changed`, and nothing kept; the view then reads the setup again), importing
      each piece's `protocol.ts`. Request names start with the
      piece id. **A refusal crosses as a value:** Orca passes a code thrown through
      `orca.panels.handle` to the caller only when it is one of the host's error codes
      (`HostErrorCode`; `.orca/types/orca-worker/index.d.ts`), any other arriving as
      `action_failed`. So `src/core/refusal.ts` (no imports: the panel, the worker and the editor's
      frame load it) has a handler answer an error with a code of the plugin's own (lower case, not
      the host's) as `{ $refusal: { code, detail?, argument?, exitCode? } }`, never its message, and
      `answered()` throws it again on the caller's side as a `RefusedError` with that code, the
      error every caller already catches; a host error, or an error with no such code (`ENOENT`),
      is thrown as before. The worker side is `bridgedOrca()` of `src/core/bridge.ts`, which core
      builds once: it is the only `orca` a piece is given (`PieceContext.orca`) and the one core's
      own handlers use, so no handler is left out. The callers are bridged **by construction**,
      each in one module: the panel's `plugin` is imported from `orca` only by
      `src/panel/bridge.ts` (`bridgedPlugin` of `refusal.ts`, whose `request` answers through
      `answered()`), and every view imports it from there; the frame's API is read from Orca's
      global only by `src/pieces/editor/app.ts`, once, through `bridgedFrameApi`, and every frame
      module is handed that one; the worker's API, `activate`'s argument in
      `src/worker/worker.ts`, goes only to `bridgedOrca`. A bridged object inherits from Orca's
      (frozen, so neither changed nor proxied), holds its methods bound to Orca's, and changes only
      `request` (or `panels.handle`), so an alias, an element access, `.call` or taking it apart
      still answers through the bridge. `src/core/bridge.test.ts` holds it. The callers' bridge
      (`bridgedPlugin`) refuses a request whose input holds `undefined` anywhere (`undefinedIn`, at
      most 32 levels down) with Orca's own `invalid_params`, naming the key, before Orca sees it:
      Orca refuses such a request, so an optional key is left out, never sent as `undefined`. On
      the raw text of every module: an import from `orca` or its subpaths only of names (never `plugin` but in the
      panel's bridge, only types of `orca/worker` and `orca/frame`), no `export … from` of them, no
      dynamic `import()`, `require` or `createRequire`. On the code of what the panel and the frame
      load (followed from their entries, type-only imports aside), with strings, template texts,
      comments and regular expressions blanked by a small lexer (`codeOnly`) that takes as code
      whatever it cannot tell (a quote right after a name, as in a JSX text's `it's`, starts no
      string): the word `orca` never written as a name, and `globalThis`, `window`, `self`,
      `frames`, `parent`, `top`, `opener`, `eval`, `Function`, `Reflect` and `defaultView` never
      read but for a listed member; a local only of `parent`, `top` or `opener` (other windows,
      which a sandboxed frame cannot read into) may be declared, never one of the frame's own
      window, so a local `window` cannot make the window's pass elsewhere in the module; a `/`
      after `++` or `--` divides. Orca's worker API used only in `bridgedOrca(host)`. The rules
      guard against a slip, not against intent: a text rule cannot read every program as a parser
      would, so code written to look like a string, a comment or a regular expression to it (a
      division that only a parser tells from a regular expression) can still pass. The tests stand in for
      Orca's bridge as Orca does: `throughOrca()` and `orcaHost()` of `src/core/test-support.ts` turn
      a thrown code that is not the host's into `action_failed`, so a test that expects a refusal's
      code passes only through the bridge.
    - `src/worker/worker.ts` builds core and starts every piece of `src/worker/pieces.ts`; its
      `deactivate()` awaits every piece's `dispose()` (which may be async) side by side, each
      within `DISPOSE_BOUND_MS`, then core's own handlers, logging only piece ids and codes;
      `src/panel/panel.tsx` draws a bar with one view per delivered piece of
      `src/panel/sections.ts` that has one, the status line and the setup view (the whole panel
      while no piece has a view). The setup view is drawn with the blocks in Orca's style: a
      header (*Setup*, the workspace worked on as its subtitle, the refresh as its icon, which the
      status line then leaves out) and a `Section` per part, each folding, which are folded kept in
      a persisted atom (`SETUP_FOLDED_KEY`): *Workspace* (why it is the one, the state of its
      dw.json, a notice to fix it, the line on settings that cannot be kept or set now); the
      environments (`Environments (4)`, rich rows of one line led by nothing: the name and the
      state as a pill beside it, said once, why it is not ready under them; then the key suffixes
      as three text fields in a `Section` nested in it, folded away, its
      state a persisted atom, `SUFFIXES_OPEN_KEY`); *Sandbox* when the
      file lists other sandboxes under `configs`, a `Select` of *dw.json keys* or one name (its
      label hidden: the section's title names it), and a
      notice back to the plain keys for a name no longer listed, its option cut to
      `NOTICE_MAX_CHARS` by `sandboxNotListedLabel`; the plain keys' option shows the name the
      file gives them at its top level (`CoreStatus.sandbox.plain`), `<name> (dw.json keys)` when
      an entry of `configs` has the same name, and the notice's button goes back to it by that
      name, `sandboxPlainLabel`; *b2c CLI* (its state; under it, while it is not found (slow to
      answer is not missing: a notice with *Check again*) or a path is set, a text field for its
      path: empty with no example path until one is saved, then the path saved (the home folder
      as `~`), still editable, and emptied and saved, `b2c` on PATH again; the one place the
      panel shows a path, the one the person typed); *Errors* (*Read errors*, the interval, a
      `Select` on one line with its label, and *Log files*, `Checkbox`es under their label, the
      system's `error` file named *System errors*, the service framework's `service-` *Service
      calls*); *Analysis* (*Read metadata*, a `Select` of
      *Read* or *Do not read*, and *Metadata location*, a text field that keeps the ref while it is
      not read, each on one line with its label); the pieces (`Pieces (n)`,
      rich rows of one line, each led by the piece's icon as its
      bar button, which opens its view the same way (named *Open <piece>*; disabled for a piece
      with no view), the state beside the name). A control has one label (`Control`). A text field
      (`TextField` of `ui.tsx`), its label, the field and *Save* on one line, keeps a draft while
      typing and sends it only on Enter or its
      *Save* button, with the token of the scope shown; drafts and refusals belong to that token
      and go when another comes; a value refused leaves the control on the value kept and says why
      under it (`settings_scope_changed`: the setup is read again); with nowhere to keep them, or
      a project that cannot be told now (`unknown`, `stale`), one line says so, with *Check again*
      when Orca may answer, and the project's controls are disabled;
      every label is held to `LABEL_MAX_CHARS`, a test of both languages. The shell knows no piece by name; `src/panel/ui.tsx` holds the blocks
      every view is built from (see *Panel look*); `src/panel/navigation.ts` keeps the view
      open and gives a view `openSetup()`, for a notice whose fix is in the setup view, and
      `refreshSetup()`, which the refresh of a view whose section says `refreshes` (its header has a
      refresh of its own: the sandbox's) calls, so its one refresh reads the setup too and the
      status line leaves its own out; `src/panel/testing.ts` finds a row by its title for the tests;
      `src/panel/checks.ts` merges core's check
      scenarios with every piece's, and `src/panel/panel.check.ts` hands them to Orca.
    - `src/pieces/<piece>/`: `manifest.json`, `section.tsx` (its name, `delivered`, `hasView`,
      an optional `setup(ctx)` for its own events, the body of its view), `scenarios.ts` (its
      check scenarios, each named after the piece), `i18n.ts`, and `protocol.ts` and `worker.ts`
      unless it runs nothing (`isml`). Pieces: `isml`, `sandbox`, `errors`, `debugger`,
      `engine`, `editor`. A phase works inside its own piece folder: the three registries
      (`src/worker/pieces.ts`, `src/panel/sections.ts`, `src/panel/checks.ts`) and
      `src/protocol.ts` already list every piece, and a test fails when any other shared module
      imports one. The shared tests (`src/panel/panel.test.tsx`, `src/worker/worker.test.ts`)
      expect nothing of what the pieces are today: keep them that way, and test a piece beside
      its own files. A section whose `setup` throws is shown as not started until the panel is
      opened again.
    - `src/pieces/sandbox/`: `ownership.ts` (who uploads: none, deploying, watching,
      uploading, failed; deletes the version of a removed workspace, deferred while active; each
      deploy record keeps the `b2c.sandboxId()` it went to, and each version queued for deletion the
      ids of every sandbox a copy of it is left on (`pendingSandboxes`, a list per version; one id
      as the previous shape kept it is read as a list of one), each copy deleted on its own sandbox
      only; a pick or redeploy on a sandbox other than one its copy is its own on queues the copy
      left there, and takes out of the queue a copy of the name on the sandbox it now deploys to;
      only a copy shown to be the workspace's own is ever queued (below); a deletion
      pass and a deploy of one version on one sandbox never overlap: the pass looks again at the
      queue as it is (and at the owner's version and sandbox) right before each `code delete` and
      marks the copy unsettled at once (`unsettledCopies`, stored before the delete starts, so it
      holds across a restart; the writes of the marks are made one after the other, each the marks
      as they are then); once that write is stored, with no other wait before the delete is
      issued, it looks again (still unsettled, still queued for that sandbox, not the owner's) and
      gives the delete up otherwise, leaving no mark of its own on a copy it did not delete. A
      mark stays until the delete ends cleanly or a fresh `code list` of
      that sandbox shows it gone or renamed `.deleted_…` (Salesforce can answer a timeout and go on
      deleting), or a person forgets the version (`dropStuck` drops its marks with it). A pick or
      redeploy never deploys over an unsettled copy, nor over one whose `code delete` this worker
      issued and b2c has not returned (`deletesInFlight`, in memory, until the call itself returns,
      whatever a list shows meanwhile), and never waits for a delete: it looks at that sandbox's list once (with its id expected) and, while the copy is
      still there, takes a new name as for a taken one (`renameOn`; the unsettled copy stays queued
      on its own sandbox), then takes the copy off the queue with no wait after its last look; the
      pass removes from the queue only the copies it really deleted, never rewriting it from what
      it read; and every b2c call of an operation (the name's `code list`, the
      deploy, the watcher, a reload, a deletion pass's lists and deletes) passes that id as
      `sandboxId`, so the runner refuses it on any other sandbox; a change of sandbox
      (`b2c.onSandboxChanged`) whose id is not the owner's deploy's stops its watcher and deploy and
      fails it `sandbox_changed`, shown as a deploy needed, its record left as it is; the sandbox of
      a whole deploy chosen again watches it again, with no deploy; a restart watches a version only
      when its record is complete and its id is the role's now, else `deploy_needed` (no id: an
      older worker's) or `sandbox_changed`. **A copy is deployed over, activated or deleted only
      when it is shown to be the workspace's own there:** a deploy of that name by the workspace on
      that sandbox, begun right after that sandbox's `code list` showed the name free (or over a
      copy already its own), whose copy is known to be there: the deploy ended well, or it failed
      and a `code list` of that sandbox taken after it (its id expected, bounded, `uploadedBy`) shows
      the name, which was free when it began, so the upload made it. A failed deploy whose list
      shows no such name uploaded nothing and leaves no proof, and so does one that provably started
      no process: never called, or refused by the runner before a spawn, or whose process could not
      start, as the runner's error says (`spawned` false, `neverStarted` of `b2c.ts`, never a list
      of codes); such a deploy lands as having uploaded nothing whatever a list could say. Each
      deploy is marked begun before it starts (`begunDeploys`: per workspace, per sandbox id, the
      name and the time it began, stored so it holds across a restart; its writes chained one after
      the other, as `unsettledCopies`'), and the mark goes when the deploy lands, or when a list of
      that sandbox shows the name absent; one cut by a restart, or whose list after a failure could
      not answer, keeps it, and the next list of that sandbox tells: the copy is that deploy's only
      when its `lastModificationTime` (which b2c 2.11's `code list --json` gives on every backend,
      optionally) falls while the deploy could have run, from its start to `DEPLOY_TIMEOUT_MS`
      after, `MARK_CLOCK_SLACK_MS` (15 minutes) either side for the two clocks; one modified at any
      other time, or with no time, is a person's. `nameOn` finding the name so keeps it and deploys
      over it, else takes a new name; a removal or rename queues the marked copy with its deploy's
      start (`pendingMarks`), and the deletion pass deletes it only if its list shows it modified in
      that span, and otherwise takes it off the queue undeleted; a copy queued on a mark alone is no
      proof for `ownCopy`. A mark is for its own sandbox: elsewhere a listed name is a person's. The
      window left is a name a person makes by hand on that sandbox while our deploy could have run
      (that span), read as ours, however long the workspace stays away from that sandbox.
      The sandboxes a workspace's name is its own on are kept
      (`ownedCopies`, per workspace, emptied when it takes a new name); a deploy still running in
      this worker counts on its sandbox until it ends (`flights`, in memory), and a copy it left on a
      sandbox it moved from counts while queued (a queued name is never given to another
      workspace). A copy it began whose workspace has another name, was removed or moved meanwhile
      is queued once its list shows it. A name with no such proof on a sandbox is listed there again
      before each use (`nameOn`): free, it is used; listed, it is taken, whoever made it, and the
      workspace gets a new name from its branch and name now (`renameOn`: a workspace kept as
      `ws-…` whose name is taken on a sandbox it moves to may so take its ticket), the copy there
      neither deployed over nor queued, and the old name's own copies queued, each on its sandbox (an
      older worker's version with no sandbox id queued with none, not deletable). After an upgrade
      a whole deploy an older worker recorded is the copy's proof there; its `checkedSandboxes`
      (a name once free) proves nothing and is not read. Every comparison of two version names
      (taken names, a listed copy, the active one, the `.deleted_` renames, the queue,
      `unsettledCopies`, `deletesInFlight`, the owner's) is `sameVersion` of `code-version.ts`, and
      a command about a copy a list shows (a deploy, the watcher, a delete) names it as the list
      spells it (`listedEntry`), and the reload and a watcher restored after a restart or a change
      of sandbox as the list spelled it at the last whole deploy (the record's `version`), the
      workspace's own name otherwise; a deletion pass drops its lists
      when a change comes),
      `code-version.ts` (no setting names a version: the ticket the workspace's branch holds, as
      Orca's workspace list gives it, else the one its name holds, exactly as it stands, with no
      prefix; else `ws-` (`DEFAULT_PREFIX`, fixed) and the slug of its name. A ticket, `ticketOf`,
      is an upper-case key (a capital letter, then capital letters or digits, 2 to
      `MAX_TICKET_KEY` (10) characters), one hyphen and 1 to `MAX_TICKET_DIGITS` (10) digits, not
      part of a longer run of letters or digits on either side (a letter or digit of any script
      breaks it), the first found; lower case never counts (`feature/abc-1234-fix` holds none and
      gets `ws-feature-abc-1234-fix`). The text is cut into words with one fixed pattern, `_`, `.`,
      `/`, spaces and combining marks being no part of a word, so `fix_ABC-1234_cart` holds
      `ABC-1234` and `ABC-12.5` holds `ABC-12`; any upper-case word before a hyphen and digits
      reads as one (`UTF-8`, `V2-3`). The branch first: the work is started under it and a
      ticket's tools link to it, where the name in the sidebar is often reworded; a workspace whose
      branch and name hold different tickets gets the branch's. Derived when a name is made, kept
      per workspace id, so a ticket taken later renames a workspace that has a version only when
      its name is taken on a sandbox it moves to (`renameOn`); a name another workspace holds, or
      one queued, gets `-2`, `-3`, …; the one rule every comparison of two names in the piece
      follows, `sameVersion` (in any letter case, as Salesforce compares names: `ABC-1234` and a
      listed `abc-1234` are one version), and `listedEntry`, the entry of a `code list` for a
      name), `uploader.ts` (reads
      `code watch --jsonl` lines), `status.ts` (the sandbox state from `sandbox list`, start and
      stop followed on it: each takes the configuration in force when it is asked, the folder
      whose `dw.json` is read and the id the list gives under it, and every call of its follow
      names that folder (`configRoot` of a call), so moving the focus never loses the sandbox;
      an answer made with another `dw.json` does not count for it; the id fired comes from a list
      read on the sandbox named at the press (read again when the last one was another's), and the
      start or stop and every list of its follow carry that sandbox's id (`sandboxId`), a refusal
      of them said `sandbox_switched` (worded for the sandbox's state, not the upload's); a change of
      sandbox (`sandboxChanged()`) stops following, drops the id and every list asked before it, and
      the worker reads the list again), `status-bar.ts` (its two
      items' texts), `worker.ts` (requests, commands, `workspace.removed`; a request still running
      after `ANSWER_WITHIN_MS` (20 s, under the view's 90 s) is answered with the state as it is and
      goes on behind it, a later refusal shown as the problem of its action (`pick`, `deploy`,
      `release`, `forget`, …); its state gives each
      workspace's branch; whether its project has a configuration file (`configured`: some
      workspace of that project has one, asked of every workspace listed with `b2c.hasConfig`,
      bounded, side by side, a folder that does not answer in time counting as it last answered,
      and as having one when it never did; the uploading one always), and the view lists only those, no other
      project, saying so in its empty state when none has one; and whether it is of a project in
      use, which only chooses what the view lists first: the uploading workspace's project; else
      that of the workspace the plugin works on (`activeWorkspace()`) when it has a configuration
      file; else every project with one; else all); `testing.ts` holds the fakes
      its tests share.
    - `src/pieces/errors/`: `reader.ts` parses `logs get` (the shapes of an entry's first line
      are listed at its top: the thread, the logger, a custom logger's `[]` and a system
      logger's context of site, session and request, none of which is the error's text),
      `signature.ts` (its rules written beside the code; a change of them, or of what the reader
      takes as the text, makes the errors it touches read as new once and drops their marks)
      and `seen.ts` (over a store it is given) are pure; `digest.ts` holds what
      one read becomes (its arguments, each entry's signature, the masked and normalised samples),
      pure over the mask it is given. **A service entry keeps only tokens** (phase 13, spike S14):
      one whose logger is `custom.service.<rest>`, in any file, or any entry of a `service-` file
      (`isServiceFile`), whatever logger the reader found for it or none (names matched as
      written, case told apart). Its logger is looked for only in the first line's head, before
      the first `errorMessage=`, as the table over `readEntry` says (one test per row): the
      logger `parseMessage` reads when it is a service's and stands in the head, whatever its
      thread; else a `custom.service.` word where a logger stands (after nothing, one word or a
      job's thread) with no logger `parseMessage` reads before it, so a dotted name in a body or a
      `LOG` line's text never hides it; a name in a body, or after a stray word, is never one,
      and an error file's entry that has no service logger so stays what it was. `readEntry` of `reader.ts`
      hands on of it only a `ServiceEntry`:
      its service id and category from the logger (the category the last dotted part when it is
      upper-case ASCII letters, else none and the whole rest is the id; an entry of a `service-`
      file with no service logger has neither, and a logger found for it is neither signed nor
      kept) and the `status`, `errorCode` and `unavailableReason` values of its first line before
      the first `errorMessage=` (after it comes the failed call's body), each only when a token (1
      to 64 ASCII letters, digits, `.`, `_`, `-`); never its free text, later lines, thread or
      frames. An entry of category `COMM` (a call's payload) is left out of a read whatever its
      level: not counted, signed or sampled. `signatureOfService` hashes the service id as the
      logger gives it, the category, the level and the pairs, never through `normalize` and never
      the controller (one failing service from four controllers is one row; with no pairs, every
      message of one service at a level is one row); its sample is the pairs as `key=value`
      (`serviceText`), masked and not normalised, its service's logger, its level, no pipeline and
      no frames, and a row with no text is titled by its logger, else *Service log entry*, its detail
      with no *Message* section. Every
      other error is read, signed and sampled as before, to the byte: `baseline.test.ts` holds
      every fixture entry to `fixtures/signatures.json`, committed before this rule came in. A
      service error that also lands in an `error` file is one row counted twice; service text there
      under a logger that is no service's is outside the rule; `frames.ts` finds which stack frames are files
      of a local cartridge (such a frame of a row carries its path in the workspace, for a
      breakpoint). **The seen list is not in Orca's storage** (spike S8: it is rewritten whole with
      no lock): it is `seen.json` in the plugin's data folder (`data-folder.ts`: `%APPDATA%`, that
      is `~\AppData\Roaming`, `~/Library/Application Support` or `~/.local/share`, then
      `orca-sfcc-tools`, from the home folder only, since the worker has no `APPDATA`;
      `ORCA_SFCC_TOOLS_DATA` overrides it: `src/core/test-support.ts` sets it to a throwaway
      folder in every test process that loads it, and **under a test runner the real folder is
      refused** (`data_folder_in_test`) unless the override is set, so no test can touch the
      owner's list; a test that does not load test-support sets it or the piece's `dataFolder`),
      `{ version: 1, roles: { <list>: table } }` (a list is a role's; the sandbox has one per
      sandbox: `sandbox` for the plain keys, as before the selector, and `sandbox:<name>` for an
      entry of `configs`, `sandboxListKey()` of `b2c.ts`; the cursor, the read's state and its
      `asked` mark are per list too, `cursor.<list>`, `status.<list>`, `asked.<list>`; a read takes
      its list when asked and records nothing once another sandbox was chosen meanwhile; a name no
      longer listed refuses the read with `sandbox_not_found`. A list is keyed by the entry's name
      alone, not by its file or host: two files that name an entry alike share one list, and a host
      changed under the same name keeps its list, as the plain keys' `sandbox` list always was),
      shared by every copy of the plugin, written by
      the worker only, under an exclusive lock file and an atomic rename, read by anyone. A lock
      older than 30 s is taken over atomically (under a second `wx` lock, `.lock.break`, checked
      again, renamed to a name of the writer's own, then removed), and what a killed process left
      (old temporary files, moved `.stale` locks, a `.lock.break`) is swept. A file that does not parse is refused, never read as empty or
      overwritten. On its first start the piece copies the `errors.seen.<role>` keys of storage
      into it, once (`seenMoved` in storage), only when the file does not exist, and leaves
      storage alone; every read and write of the seen list waits for that copy, and a write that
      still finds no file starts from those keys, so no mark is lost to it. Marking nothing writes
      nothing. The cursors and the state of each read stay in storage. A read
      stores per signature
      only its counters and a masked, bounded sample (the normalised first line, the logger, the
      pipeline or controller, the level and the top frames; never the site, which names the
      shop), never a raw entry; a notification says how many, never what. The workspace whose cartridges a frame is looked
      for in is chosen by `frameRoot()` in its `worker.ts` (the workspace the plugin works on, `activeWorkspace()`),
      once per read: every b2c call of the read, and the check of the request that asked it,
      names that folder as its `configRoot`. A read passes `--level ERROR` and
      `--level FATAL`, and the parser drops any other level too. It reads the log files the
      settings of its folder's project name (`errorsFilter`, as `--filter`; a project that cannot be
      told reads nothing, `settings_unavailable`), chosen in the setup view among `LOG_FILES` of
      `settings.ts`: `error`, `customerror`, `fatal` and `customfatal` (the files the platform
      writes ERROR and FATAL entries to, the system's and the custom loggers'), `custom-` (every
      named custom logger's file, which holds every level) and `service-` (the service framework's
      files, every level too, read by the rule above; large, so the missed-entries line shows on a
      first read, after a long gap and in a burst); a file of another level (`warn`,
      `info`, `debug`) holds nothing a read keeps and is not offered. The sandbox is read on its
      own every `errorsInterval` minutes of the project worked on (0: only when asked), the last
      interval read kept while that project cannot be told. The first read comes `START_DELAY_MS`
      after the interval is first known: at the start, or, when the worker started while the
      project could not be told (an unknown interval is not off), once it is told; then every
      interval. It stays owed until it runs: an interval changed meanwhile keeps it at its time and
      follows it, and off lets it go. No URL host is kept: a URL is
      reduced to its path, its locale segment to `<locale>`, and a host written without a scheme
      to `<host>`, in any letter case (never a file name, a `dw.*` name or a Java package);
      where the text around says it is one, two labels do: inside brackets (in a list there
      too) or quotes, on any country or common ending but one that reads as a property
      (`(item.id)`), and after `domain`, `host`, `hostname`, `server`, `url`, `@` or `//` on
      any known ending, with a port or a path after it; a script expression stays. A read that
      cannot run with the `dw.json` read now (the role is not ready there) answers at once with
      why, keeps the time of the last read and starts nothing. A read is marked as asked in
      storage until it ends, so one a worker restart cut short runs again when the worker
      starts (within `RESUME_MS`, fifteen minutes, of being asked, longer than the most a read's
      calls may take; such a read may notify with nobody there, and
      may count again what the cut one recorded before its cursor was written). Every answer
      carries its version (the worker, and a number raised on each change of the role), and the
      view keeps only the newest, since two answers can cross. Numbers become `#`, but
      an HTTP status after `status`, `statusCode` or `HTTP` and an error code after `error code`:
      an order, a gift card, a product or a one-time code is never kept, and a `LETTERS-digits`
      token becomes `<code>`. **The limit of `b2c logs get`:**
      with a level, b2c 2.11.0 reads the files matched newest first, each file's last 64 KB (not
      a flag), and stops once it holds five times `--count` entries of any level (1,000 here);
      only then it filters by level and date and keeps the newest `--count` (200). In one call
      for every file, a file that holds every level (`service-`, `custom-`) could so fill that
      fetch and leave the error files unread, with nothing said: **a read is one call per log
      file chosen** (`readCalls` of `digest.ts`), one after the other, each with the same
      levels, `--count`, `--since`, `configRoot` and `sandboxId` (the sandbox the read began
      on, `sandbox_changed` otherwise), their entries taken together (`mergeEntries`: an entry
      two calls return counted once; two alike that one call returns count twice). Whole or
      nothing: a call that fails records nothing, the cursor stays and the read says why; a
      sandbox chosen, or a refusal `sandbox_changed`, before or between the calls, and a piece
      disposed, drop the read: no further call, nothing recorded, nothing said in the view (the
      reason goes to the worker's log). Inside the
      files of one kind the fetch's limit stays (a burst of INFO lines in the `service-` files
      can still hide an error of theirs, never one of the error files), and a busy log can hold
      entries no read sees. The piece cannot fix that; it detects it per call (200 entries
      returned by a call, 48 KB of error entries from one file in a call, or a file that `logs
      list`, run before each read, shows grew by more than 64 KB, whatever the level of its
      lines) and the view says "some entries may have been missed since <time>" when any call may
      have, never a notification.
    - **The weekly report is not the plugin's.** The bot `sfcc-tools` writes it each Monday from
      an MCP server of the owner's, given to the bot as a tool of its own and no part of this
      repository; `docs/bot-prompt.md` is its prompt, which names that server's tools and no
      project. The plugin has no command line: nothing outside Orca reads `seen.json`.
    - `src/pieces/debugger/`: `dap-client.ts` (the debug adapter protocol's framing and
      request matching), `session.ts` (one `b2c debug` session: its states, driven by the
      adapter's events, never by its responses), `breakpoints.ts` (the single store of
      breakpoints, per workspace, paths relative to it, lines of the file as saved; the editor
      reads and writes it too), `workspace.ts` (which workspace is debugged, by
      `activeWorkspace()` like `configRoot()`, its folder named as the `configRoot` of every b2c
      call of a session so credentials and cartridges come from one folder, and how a file is
      opened, each in one function), `files.ts` (the walk that finds the workspace's cartridges and
      their scripts; `isScriptPath` decides from a path whether a breakpoint can go in it; read by
      `debugger.breakpoint`, `debugger.setBreakpoints`, `debugger.file` and `debugger.hover`),
      `inspect.ts` (what the editor may ask the value of: a plain name, `this` or a chain of
      property reads with literal indexes, read by the engine's parser; any call, `new`,
      assignment, update, operator or expression index is refused. What passes is **never
      evaluated**: it is a path of names the worker walks through the halted frame's scopes and
      members with the `scopes` and `variables` requests the view's tree makes, so a hover runs
      nothing that expanding those names would not, a getter with a side effect included),
      `line-diff.ts` (where each line of one text stands in another: equal start and end, then
      Myers' O(ND) diff on the rest within `MAX_DIFF_EDITS` and `MAX_DIFF_WORK`. When that left out
      a significant line (one with a letter or a digit) that occurs once on each side, a shortest
      script having kept a brace or a blank line instead, those lines anchor the match first
      (patience) and Myers matches each gap between them; past its budget, every line that occurs
      once on both sides anchors a gap, grown over the equal lines around it. So an unchanged
      unique statement always follows its text (a seeded fuzz test holds it), and unchanged lines
      stay right in a file of any size (50,000 lines in tens of milliseconds, a test holds it). A
      line moved past another (Alt+Up), or deleted in one place and written again in another, is
      a move a diff cannot see: one of the two lines keeps its breakpoint. A hunk of as many new
      lines as old ones pairs in order, a line rewritten in place keeping its breakpoint; an
      uneven one pairs by likeness, a line deleted whole dropped. Pure and with no imports: the
      editor's frame loads it too),
      and `fake-adapter.ts`, the scripted adapter its tests use. The view lists no scripts and
      shows no script's lines: breakpoints are set in the editor; it shows the session, while
      halted the threads, the call stack (the frame shown takes *Add breakpoint here*), the
      variables and an expression to evaluate, and the breakpoints, each pressed to open it in the
      editor at its line or remove it, and *Remove all breakpoints* in words at the end of their
      section (never in the header, where it read as ending the session); their short names
      (`shortNames`, which compares every path with every other) go through `memo`.
      `debugger.breakpoint` sets or removes one line; the Errors view calls it too, for *Add
      breakpoint here* on a frame. The editor names its own workspace (`workspaceId`) on it and on
      `debugger.setBreakpoints`, and then only a script of its cartridges is taken
      (`not_script`); it asks `debugger.file { workspaceId, path }` (whether the file takes
      breakpoints, its lines with the session's verdict, the topmost frame of the halt in it)
      again on every `debugger.state` post, and `debugger.hover` reads an `inspect.ts` path in a
      frame of the halt in that file, masked and cut to `HOVER_MAX_TEXT`; its listings are kept
      until the halted stack changes, so resting on names again asks the instance nothing. A line
      the editor sets carries the text it believes the line holds on disk (`text`), refused with
      `line_changed` when the disk holds another (an editor that took another tab's unsaved edits
      for the file). On every `editor.save.before` (from any editor tab, the plugin's or Orca's
      own; observed only, it waits at most `REMAP_HOOK_MS` for the file to be read before Orca
      writes it) the worker computes where the saved file's breakpoints go with `line-diff.ts`,
      the file on disk against the text saved, and moves them once the disk holds that text
      (looked at for `SAVE_WAIT_MS`; a save that failed or was refused moves nothing), so the
      store, the session and every view keep the lines that now run. The saves of one file move
      it one after another: a save made while another waits starts from that one's text, and a
      save counts as written once the disk holds its text or a later one's. A session belongs to
      the sandbox it began on (its `b2c.sandboxId()`, kept at its start, and passed as `sandboxId`
      to every `b2c debug` it starts): a change of sandbox whose id for the debugged folder is
      another one stops it, `sandbox_changed`. Every
      way out of a session disconnects first (a halted request is otherwise held), and a flag
      in its storage makes the next start run a cleanup session after an unclean end. The flag is
      kept per sandbox (`debugger.unclean`, the ids of the sandboxes that may hold a client): a
      cleanup runs only for the sandbox the new session begins on, with its id expected, and a
      flag of another sandbox waits until that one is chosen again. An older worker's `true`
      names no sandbox: it is dropped with nothing cleaned (the next session on its sandbox
      replaces the client with its own first `launch`).
    - `src/pieces/engine/` (phase 6, delivered with its **Problems** view since 6.5): the syntax
      layer, the checkout index, the queries and the problems (below), pure modules with no Node
      and no Orca imports (a test checks it) that the editor will load in its frame too,
      exported with their types by `index.ts`, the contract of 6.3 to 6.5.
      `js/lexer.ts` and `js/parser.ts` read SFCC scripts (ES5 plus what Rhino accepts, `for
      each` and conditional `catch` included) into an ESTree-shaped tree (`js/ast.ts`) with
      `start` and `end` offsets on every node; they never throw, report problems by code
      (`PROBLEM_CODES`, `too_deep` once per parse) and recover at statement boundaries. Their
      recursion is bounded (`MAX_DEPTH`, `MAX_TREE_DEPTH`), but an `else if` chain is not, so a
      tree can be as deep as its input: walk it with `walk` (`js/ast.ts`) or an explicit stack,
      never one recursion per level. CR, CRLF and LF are line breaks alike, positions stay
      offsets of the text as given. JSDoc rides on the next declaration as `doc`. `js/facts.ts`
      (an explicit stack too): scopes (parameters in a `params` scope around the body's, so a
      default sees earlier parameters and outer names only), declarations, the declaration of
      each use, `require` calls and their bindings, exports (`module` and `exports` only when
      unshadowed; `Object.assign` as a value or a statement) and `module.superModule`.
      `isml/parser.ts`: a template into elements, ISML and custom tags, text, `${…}`, comments
      and `<isscript>`, tolerant the same way. A `${…}` may span lines when it balances; an
      unclosed one ends with its first line, and the search for its `}` stops at a line that
      starts with a tag (bounded by `EXPRESSION_LINES`/`EXPRESSION_CHARACTERS`). A quoted value
      may hold ISML tags anywhere, a line start included; it is unclosed only before a line that
      starts with an HTML tag. Searches for a construct's end are remembered per pattern, and
      what is read and thrown away (a failed lenient `${…}` pass in a value, an unclosed value
      cut at its line) is charged to a rescan budget of about twice the text, past which only
      the cheap reading runs: any template parses in linear time (`limits.test.ts` checks every
      shape it knows at two sizes). `isml/embedded.ts` parses its JavaScript in template
      positions, where a template-level name is seen only after it is declared. Fixtures are
      invented and read with LF (`fixtures/read.ts`); `line-endings.test.ts` runs each with LF,
      CRLF and CR, and `limits.test.ts` holds the inputs that once broke a bound or took
      quadratic time, checked by the work the parsers count (`work.ts`: characters scanned,
      facts' steps; no clock) and by the best of several timed runs. `fixtures/generate.ts` makes the large script and the seeded mutations.
    - `src/pieces/engine/checkout/` (phase 6.3): the checkout index, which 6.4 and 6.5 read.
      `checkout.ts` (`CheckoutIndex`) and the readers it uses (`xml.ts`, `properties.ts`,
      `sites.ts`, `metadata.ts`, `scan.ts`) are pure like the syntax layer (a test checks it):
      they read files only through `CheckoutFiles` (`files.ts`: list a folder, read a file, a
      file's time; paths relative, `/` between parts, never leaving the root) and a git ref only
      through `RefReader`. `memory.ts` is a checkout in memory; `disk.ts` (the real disk, no
      link followed, and the watcher) and `git.ts` are worker only. A cartridge is a folder with
      `.project` and `cartridge/` (`modules` with `.project` is SFRA's module folder); the walk
      skips dot folders and `node_modules`, within `MAX_WALK_DEPTH` and `MAX_FILES`. Server
      scripts are the `.js`/`.ds` under `cartridge/` but `static/` and `client/`; controllers
      are those directly in `controllers/`. Per file it keeps only what `scan.ts` takes (the
      literal `require`s, template and `Resource.msg`/`msgf` uses with their ranges,
      `module.superModule`, a controller's route operations, `extend` and export, what a script
      exports (each member with its place, parameters and JSDoc cut at `MAX_DOC_CHARACTERS`,
      whether it builds on `module.superModule`, the modules it re-exports) and a template's
      `<ismodule>` tags) with the
      file's time: a build reads again only a file whose time changed, `update(paths)` only the
      paths named (a folder is walked again). A change works on its own copies of the files and
      records; at its end it builds a whole new published state (cartridges, paths, bundles,
      metadata) and swaps it in synchronously, so a query during a build or an update answers
      from the last complete index, never a half-built one. After every update the cartridges
      are decided again from the files as they are then, whatever batch each event came in; when
      they changed, every file is classified again. A cartridge's change, a site archive or a
      change of `metadataRef` rebuilds the paths. The cartridge path, per storefront: each
      `sites/<site>/site.xml` `<custom-cartridges>` of the checkout; else the same at the
      `metadataRef` ref; each storefront says its `source`. A project with no site archive in
      either gets no storefront path (`pathSource` `none`): routes are every cartridge's, each
      labelled with its cartridge, a `*/` reaches every copy unlabelled, and nothing is warned
      per storefront; to get paths, it commits a site archive or points `metadataRef` at a ref
      that holds one. There is no setting for the path. `metadataRef` defaults to
      `origin/data/metadata` (`DEFAULT_METADATA_REF` of `checkout.ts`, the settings' default
      too, a test keeps them equal; the worker reads the ref of the settings while their choice,
      `readMetadataRef`, is on, and none while it is off, the ref kept for when it is on again).
      Each index is built and configured with its own workspace's project's settings
      (`Entry.applied`): a change heard because the plugin moved to another project leaves the
      outgoing index as it is, a change of the indexed project's own configures it again, and a
      kept index whose project's settings changed meanwhile is configured when it is the target
      again.
      The default is read only
      when it exists: while git answers that it names no commit (or cannot resolve it before it
      was ever read) nothing is read, no `gitError` is said and each check is one `rev-parse`;
      it is read once it appears.
      A failed check of git (busy, a timeout) keeps the default's last good paths and metadata, as
      for any ref, with no `gitError` said; the default gone for real (a `fetch --prune`) is
      dropped, quietly, where a typed ref that no longer exists keeps its last good data and says
      `ref_not_found`. It is told from a typed ref by its value alone, since a project with
      nothing kept reads the default; any other ref that does not exist says `ref_not_found` as
      before. Only the setup view's *Read metadata* turns the ref off: its field always holds a ref. Metadata (custom attributes per object type, site
      preferences as `SitePreferences`', custom object types) is merged from `meta/*.xml` of the
      checkout and of the ref, per type and attribute: the checkout's definition wins where both
      have one, and each attribute says its `source`. Resolution: `*/` the first cartridge of
      each storefront's path that has it (with every copy as a candidate), `~/` the file's
      cartridge, relative, `<cartridge>/…` (and `/<cartridge>/…`), a bare name in `modules`, else
      a cartridge's name to the `main` of its `package.json`; `dw/…` a class or a package of the
      `dw.*` index; `module.superModule` the next cartridge after the file's own on each path.
      Templates and bundles go locale (`fr_FR`, `fr`, `default`) first, then cartridge; a bundle
      `x_fr` or `x_fr_FR` is a locale of `x` only when `fr` is an ISO 639-1 language
      (`checkout/locales.ts`): `x_tile` and `x_ui` are bundles of their own. `Resource.msg` reads
      the bundle `dw.web.Resource` documents (`resourceBundle` of `scan.ts`): `message`
      (`DEFAULT_BUNDLE`) for `msg(key)`, `msg(key, defaultMessage)` and a `null` bundle, else the
      literal of `msg(key, bundle, default)` and `msgf(key, bundle, …)`. A route chain
      applies the deepest base first (`extend(module.superModule)` or a required controller): a
      `get`/`post`/`use` declares, `prepend` runs before and `append` after in the order applied,
      `replace` drops the chain. A controller that reads `module.superModule` at its top without
      `server.extend` gets that base applied too (SFRA's `require('server')` is one server per
      request, on which the base declares its routes first), with no `base_missing`. A
      controller with no `require('server')` (written before SFRA)
      declares a route by exporting it (`exports.Show = guard.ensure([…], show)`, a function, a
      name of one, `module.exports = { Show: … }`): method `export`, its `handler` the function. A
      call is a route only when it wraps a function (`guard.ensure([…], show)`), never a value
      (`exports.Total = compute()`); a plain exported function is one whether or not it sets
      `.public`. What SFRA refuses when the controller loads is a problem and not applied:
      `route_redefined` (a declaration of a name that exists) and `route_missing` (an `append`,
      `prepend` or `replace` of one that does not); `base_missing` and `not_exported`
      too, all for 6.5. `git.ts` runs only `rev-parse --verify --quiet <ref>^{commit}`, `ls-tree
      --full-tree -r --name-only <ref> -- <path>` (from the repository's root, as `show` takes
      paths, whatever folder of it the workspace is) and `show <ref>:<path>` (null for a file the
      commit lacks, told from a failure by `ls-tree` of that path), at the commit (never the
      moving ref), each refused before git starts unless the ref passes `validRef` (`REF_PATTERN`,
      no leading `-`, `..` or `@{`; both in `src/core/git-ref.ts`, which has no imports, so the
      setup view refuses a metadata ref by the same rule) and the path is relative with no leading `-` or `..`; `git.exe`
      only, no shell, in the workspace, with `GIT_OPTIONAL_LOCKS=0` and `GIT_NO_LAZY_FETCH=1`, a
      timeout and an output cap; stderr is never kept, a failure is a code (`GitFailure`). It
      writes nothing. Its `stop()` kills every git still running and waits for each to exit (at
      most `GIT_STOP_BOUND_MS`), and starts none after: the engine stops the reader of an index it
      drops, and on dispose every reader it made and has not stopped (one a retarget holds out of
      its list included), and awaits them, so no git is left with a workspace's folder as its
      working directory (Windows then refuses to remove it). The worker (`worker.ts`) indexes the workspace the plugin works on
      (`activeWorkspace()`: the uploading one, else the focused one with a configuration file,
      else the last one that had one), when local; `engine.index.status` answers at once and
      starts a build on its own when the target changed. The indexes and problems of the last
      `KEPT_INDEXES` (two) targets stay in memory, the least recently used dropped (its passes
      stop); only the target is watched, and a kept one that becomes the target again is walked
      by file time, reading only what changed (a generated checkout of 10,251 files holds about
      18 MB). A folder that is gone (a removed worktree) is said so
      (`failed`, `folder_missing`), never built over, and looked for on every status request
      and every `FOLDER_RETRY_MS` (at most `FOLDER_RETRIES` times); once back it is watched and
      rebuilt. The watcher stops on its own once its folder is gone (`disk.ts`: on Windows, Node
      reports a removed folder thousands of times a second and never fails). A watcher's changes are debounced: taken in once no change
      came for `DEBOUNCE_MS`, at the latest `MAX_WAIT_MS` after the first. A change of
      `.git/HEAD`, `packed-refs` or `refs/`, and a timer every `REF_CHECK_MS` (a worktree's refs
      are outside the folder watched), ask whether the ref moved (`refreshRef`: one `rev-parse`,
      read again only when it did). Only a successful read of the ref replaces what it gave: a
      failed check keeps the last good paths and metadata of the same ref, with `gitError` saying
      why. `checkout/testing.ts` reads the invented checkout of `fixtures/checkout/` (two
      storefronts, three cartridges and `modules`, a modules template with a custom tag, a core
      helper that extends its base through `module.superModule`) and generates large ones.
    - `src/pieces/engine/query/` (phase 6.4): the queries, pure like the rest (a test checks
      it), on the two indexes (`QueryContext`), a file's text and an offset, answering in
      positions of that text. `analysis.ts` reads a text once for every query on it (the tree or
      the template's fragments, the facts, each use by offset, the values assigned to each
      declaration, each parameter's JSDoc). `types.ts`: the type of an expression (`QType`): a
      `dw.*` instance or class, a package, a method before its call, a cartridge module or one of
      its members, `x.custom` of a metadata type, or `project` (what project code builds, never
      guessed). From the initialiser (`new`, `require('dw/…')`, a method's return type, chosen
      among overloads by the number of arguments, `CustomObjectMgr.getCustomObject('T', …)`),
      then `@type`/`@param`, the globals (`request`, `session`, `customer`, `response`, global
      functions; `pdict` unknown; `Resource`, `URLUtils`, `StringUtils` in a template only), and
      the previous call in a chain; a module function's `@returns` when every copy agrees. One
      variable, one type, over the whole binding (every declaration of a name in one function,
      its parameter included: `analysis.bindings`): two types, an unknown value, a JSDoc tag that
      disagrees, any write but a plain `=`, or a name inside a pattern, make it unknown. A
      parameter is typed by its `@param` only (the caller passes anything); a name inside `with`
      is unknown. The index marks a property static when its page's getter is (`Site.current`),
      and a constant listed as a property (`Status.ERROR`) static and constant (`DwMember`'s
      `static` and `constant`); the queries read those flags. Statics are read off the class (`Object`'s own aside), the rest off an instance. `modules.ts`: the
      copies a `require` reaches and the members each exports, its re-exports and
      `module.superModule` followed (`MAX_MODULE_DEPTH`), and a member exported as another
      module's (`tax: base.tax`, `alias` in `scan.ts`; never through a name written again) read
      as that one when every copy it may reach agrees, else as the export line. A `*/` read
      resolves only for the storefronts whose path holds the reading file's cartridge
      (`storefrontsOf`); a file on no path gets every copy the paths reach, unlabelled (it may be
      loaded by name from any of them, so a storefront would be a guess). `complete.ts` decides
      where the offset is, then offers at most `MAX_COMPLETION_ITEMS` filtered by what is typed: ISML tags (custom
      ones of the template and of what it includes, one level) and their attributes
      (`isml-tags.ts`), template paths, `dw.*` members, custom attributes and site preferences,
      a module's members, resource keys and bundles, `require` paths, route ids; each item has a
      kind, a detail and an id `hoverItem` expands. A type is guessed from a name only for
      `name.custom.` with nothing else known, from `GUESSED_NAMES` (said `guessed`), and only
      for a name whose values are all read from elsewhere (`guessable`). With no storefront path,
      routes are those every cartridge's controllers declare, labelled with their cartridge
      (`routes.ts`). `hover.ts`
      answers data, not words (the editor words it from `i18n.ts`): a `dw.*` member or class with
      `describe`, a module and its copy per storefront, a member and where each copy defines it,
      `module.superModule`, a route (its steps in the order they run and the one that serves),
      a template, a resource key, a custom attribute, a tag; lists cut at `MAX_HOVER_ENTRIES`.
      `definition.ts`: where the thing at the offset is defined, one `Target` per place with the
      storefronts it serves (`null` when none can be named: the place does not depend on one,
      or the reading file is on no storefront path; never "every storefront"): a template's copy per
      storefront, a `require`'s file, a key's line in the bundle each storefront reads, a module
      member's declaration in each copy (along `module.superModule` too), the declaration that
      serves a route, a custom attribute's metadata (only from the checkout, not the ref), a
      custom tag's template, a name's declaration in the file; with no storefront path, every
      copy (for a route, every cartridge's declaration of it). `references.ts`: the references
      of a function a script exports, asked on the export, on the function it names, or on a
      read of it: every member read the index keeps per file (`MemberUse` of `scan.ts`: through
      a name bound to a `require`, `require(…).x`, a pattern's names, `module.superModule`; never
      a member assigned to) whose `require` reaches a file that defines it, labelled with the
      storefronts that reach it, the file asked on read from its text; at most
      `MAX_REFERENCES`. `signature.ts`: inside a call's parentheses (not inside a function written
      as an argument), the `dw.*` method's overloads (the one that fits the arguments chosen), a
      `dw.*` constructor, a module function per copy, a model's constructor, or a function of the
      file, with the active parameter.
      The worker answers `engine.complete`, `engine.hover`, `engine.definition`,
      `engine.references` and `engine.signature` (`{ workspaceId, path, text, offset }`, the path
      checked by `checkQuery`) with the index of the workspace indexed, else an empty one
      (`index: 'none'`), keeps `KEPT_ANALYSES` texts read, and waits up to `DESCRIBE_WAIT_MS` for
      a description read through `dw/describe.ts` (`describe: 'wait'`, the default). With
      `describe: 'cached'` (the editor's) `engine.hover` answers at once: the description when it
      was read already (the last `MAX_DESCRIBED` kept in memory), else none with
      `descriptionError: 'pending'` and the read started; a read it started that fails is answered
      as that failure, by both modes, for `DESCRIBE_FAILURE_MS` with no new read (the panel's hovers
      alone never record one). `query/performance.test.ts` times each on a
      5,000-line script and template.
    - `src/pieces/engine/problems/` (phase 6.5): the warnings, pure like the rest (a test
      checks it), each a code with its severity (`PROBLEM_SEVERITY`: `error` what the platform
      refuses, `warning` a name that exists nowhere, `info` one some storefronts lack), a range,
      its line and column, and the names its message needs (`args`), worded by `i18n.ts`
      (`problemMessage`). Each rule is written beside its code: `code.ts` (unknown custom
      attribute and site preference, template, resource key and bundle), `routes.ts` (the
      checkout index's route problems, on the route's name in the controller where they happen),
      `forms.ts` (over the strict `xml.ts`; its elements, children and attributes are those of
      the official `form.xsd`, `b2c docs schema form`, names and structure only, plus `checked`
      on a `field`, which SFRA's forms carry) and `steptypes.ts` (over `json.ts`, which keeps
      positions). **No false warnings:** a type is only one the types of 6.4 know, never a
      guess; metadata counts for a type only when a site import defines some of its attributes
      (a `meta/` beside a `sites/` folder) or the `metadataRef` ref does, never a cartridge's own
      metadata or loose files; a name is looked for only along the storefronts whose path holds
      the file's cartridge (`lookup.ts`, `presence`), a storefront whose path names a cartridge
      the checkout lacks counts neither way, a file of a cartridge on no path gets no warning,
      and a route chain that extends past such a cartridge is not read on that storefront, nor
      one whose base is read inside a function or that requires another controller; an
      attribute or preference the code tests for existence (`in`, `hasOwnProperty`, `typeof`, a
      comparison with `undefined` or `null`) is not warned after that test, in the same function
      (the whole file for a test outside every function); a truthiness test (`if`, `!`, `?:`,
      `&&`) and a fallback (`|| ''`) are no existence test. A template, resource key, bundle or
      form include is **not confirmed** (`presence`'s `unconfirmed`, apart from `doubt` and
      `found`; the codes `template_unconfirmed`, `resource_unconfirmed`, `bundle_unconfirmed` and
      `form_include_unconfirmed`, of the severity `unconfirmed`, below `info`) when all of these
      hold: the file's cartridge is on at least one storefront path, every path it is on names a
      cartridge the checkout lacks, no cartridge of those paths that is present has the name, and
      no cartridge the checkout holds, on a path or not, has it. Its `args.cartridges` is how
      many distinct cartridges those paths lack, never their names, and its words say the name
      was not found in this checkout and may be in a cartridge not here, never that it does not
      exist. Custom attributes, site preferences and routes have no such code. They are counted
      apart (`isUnconfirmed`, `countUnconfirmed`): cut at `MAX_UNCONFIRMED_PROBLEMS` (100) a file,
      after its others, so they never push an error or a warning past `MAX_FILE_PROBLEMS`; never
      in a notification (`newProblems` leaves them out, alone or beside others), in *All*, in the
      counts of each severity (`countProblems`, `ProblemCounts`: error, warning and info, the
      whole list's and a listed file's `counts`, one pill each) or in the number of files
      (`fileCount`); a listed file counts them apart (`ListedFile.unconfirmed`), drawn as a pill
      of their own only under their filter, and `unconfirmedCount` and `unconfirmedFileCount`
      count the whole list's. Every other
      problem of the fixtures is committed as an expected list (`fixtures/problems-expected.json`,
      `problems/expected.test.ts`, the new codes aside), so no rule changes an existing code's
      meaning or severity unseen.
      Why the view may be quiet is said, never guessed at: `uncheckedPaths` (`lookup.ts`, read by
      `CheckoutProblems` off the index, with no `Lookup` built) counts the storefronts whose path
      names a cartridge the checkout lacks, of all of them, and `engine.problems.list` carries it
      (`unchecked`); a change of it posts
      `engine.problems.changed` as a change of the problems does. While one does, the
      **Problems** view shows one `Notice` (tone `off`, no button): missing names are listed as
      not confirmed, and how many storefronts of how many use cartridges not in the checkout. It
      names no cartridge, path or host, is in no count, is no problem of a file (no squiggle) and
      is never notified. The names not confirmed are listed under a filter of their own, *Not
      confirmed* with its count (`engine.problems.list`'s `unconfirmed`, problems and files, and
      `engine.problems.changed`'s too; a `ProblemFile`'s `unconfirmed`), offered while there are
      some: a file with only such problems is listed under it alone, its pill there in the `off`
      tone, each row's line saying how many cartridges not here may hold the name. With no problem
      at all under *All* while the notice shows, the empty state says only that nothing else was
      found (`nothingElseTitle`), never *No problems*, and with names not confirmed listed, that
      they are under their own filter (`unconfirmedGuidance`). In the editor they are a dotted
      underline in a muted colour (`--ed-unconfirmed`), dots where the others are waves, and a
      dotted ring in the hover, whose section says the same words and under them how many
      cartridges may hold the name. `engine.problems` gives the editor every one of them past the
      others' cut.
      `analyse.ts` splits a file in two steps: `readUses` (what the text names, parsed once per
      change) and `checkUses` (against `Lookup`, read once per state of the index, its
      `generation`). `checkout.ts` (`CheckoutProblems`) keeps them per file: a pass reads every
      file whose time changed after a build, only the paths named after an update, and checks
      every file again, pausing every `SLICE_MS`. `list.ts` pages them for the view, which lists the
      files as rich rows (the file's name as the title, its path under it, a pill per severity
      with its count), each followed by its first problems as plain rows that open the file at
      their line. The worker
      runs one pass at a time after each build, update and change of settings (a ref that did
      not move runs none), posts `engine.problems.changed` when the results changed, and answers
      `engine.problems` (a text, now), `engine.problems.list`, `.file`, `.open` (through
      `src/core/open-file.ts` with `inEditor`: a type the plugin's editor takes opens there at the
      problem's line, any other, a `steptypes.json`, through `orca file open`) and `.refresh`,
      every name masked. The `editor.save.before` hook
      only schedules an analysis of the text saved and returns at once, never changing or
      refusing a save; a save, or a watcher's batch, that brings a file new problems
      (`newProblems`: by code and names, not place) is told in one notification of how many,
      never what or where, a file at most once per `NOTICE_INTERVAL_MS`, nothing before the first
      pass. The fixtures are `fixtures/problems/`, laid over `fixtures/checkout/`
      (`problems/testing.ts`).
    - `src/pieces/editor/` (phase 7.1, the surface; 7.2, the language features): the plugin's
      editor, `customEditors` of its
      manifest, `frame: "isolated"`: the default for `.isml`, an option of the view toggle for
      `.js`, `.xml` and `.properties` (Orca keeps `.js` for its own editor whatever the manifest
      says). Each editor has its entry, `main.ts` (`.isml`) and `main-view.ts` (the others), both
      starting `app.ts`: the frame imports only relative files (a test walks them: the piece's
      frame modules, `core/i18n.ts`, the engine's `js/` and `isml/` and its texts (`i18n.ts`),
      never Node or worker code).
      `surface/` is the editing surface written here (spike S9): `buffer.ts` (lines with the break
      written after each, so CRLF, LF and mixed breaks come back as read), `history.ts` (its own
      undo: Orca keeps none for a plugin's editor), `model.ts` (selection and every command, no
      DOM: what typing does is tested in Node; a leading BOM is held apart from the editable text
      and written back by `text()`, and `textOffset()` counts it; an outside write that comes
      during an IME composition is held and merged with what the composition commits),
      `view.ts` (a hidden textarea at the caret takes keys, IME and the clipboard; only the lines
      in view and `OVERSCAN` around them are in the DOM; a gutter with numbers and a mark column
      for 7.3; for 7.2 a layer of underlines drawn from ranges, a pop-up layer, `boxAt()` (a
      place on screen, one for every pop-up), `posAtPoint()` (the place under the pointer, null
      off the text, the one hit test of 7.2 and 7.3), `addKeyHandler()` (a key before the surface's
      own commands) and `onCaretMove`). `highlight/` colours line by line with a state
      carried from line to line, cached per line and re-lexed only from a change until the state
      agrees again, never past what is drawn: JavaScript through the engine's own `Lexer`, ISML
      (tags, values, `${…}` also inside values and among attributes, comments, `<isscript>` and
      `<script>` through the JavaScript one), `.xml` and `.properties` with small lexers of their
      own. The frame gets no file name: the `.isml` editor colours a template, the other guesses
      among JavaScript, XML and `.properties` from the text, until the file is named. `sync.ts` is the only code that talks to Orca about the document
      (`orca.document.session`), with the three-way line merge of `merge.ts` (an overlap keeps the
      person's version and is said in a one-line notice). Typography and theme come from Orca
      (`editor.readTypography`, `editor.typography.changed`, `--orca-*`, `theme`); syntax colours
      are the editor's own, one set per scheme. **Which file it shows** (spike S3):
      `editor.locate { workspaceId, text | hash }` answers `{ path, line?, column? }`,
      `{ candidates, more }` or null, from (a) a file the plugin opened in its editor within
      `OPEN_WINDOW_MS` that holds this text now, with its line, given to the first editor that
      asks and then forgotten, (b) the SHA-256 of every `.isml`, `.js`, `.xml` and `.properties`
      of the workspace (`locate.ts`, built in the background, refreshed by file time on a miss),
      which answers only once a walk of the whole workspace has ended (`walked`): a file read on
      its own before that (a save's `refreshFile`, or a walk still running) never makes one of
      several identical copies the answer. Reads of one file that overlap (a save's and the
      walk's) keep the one started last, and a walk drops only the files it could have listed, so
      a file saved in a folder it had already passed stays. A walk cut at `MAX_FILES` or
      `MAX_DEPTH`, or that could not list a folder (one gone, `ENOENT`, holds nothing and is no
      failure), did not see everything (`whole` false): it names no file as the only copy (one
      found is answered null, the editor's notice of a file not named; several are still the
      candidates found), and it is walked again only once its walk is `RETRY_PARTIAL_MS` (a
      minute) old, never on every call; the first file it leaves not named is said in the
      worker's log once per workspace and cause, by its code alone (`file_limit`,
      `depth_limit`, `list_failed`, `time_failed`; no path or name). Before a whole index answers, it looks again (`look()`):
      it reads the time of every folder its walks listed (a folder's time changes when an entry
      is added, removed or renamed in it) and lists only a folder whose time changed, reading its
      files by time and walking a folder new in it whole; so a file copied after the walk (an
      override made by copying a base cartridge's file) is offered with its original, and a copy
      removed goes. A folder whose time is not older than the moment it was listed by `RACY_MS`
      (2 s) is not trusted (a file made in the tick of its listing moves no time: about one
      create in twenty on NTFS shows the same time) and is listed again at every look until its
      time is that much older than its listing. A look costs one time per folder (about 25 ms for 2,300 folders and 10,000
      files on Windows, where a walk took 560 ms); walks and looks run one after another, and a
      look not started yet is shared, never one already running. The window left: a file
      overwritten in place outside Orca's saves changes no folder's time, and is seen by the next
      walk, which a miss runs once the index is `FRESH_MS` old.
      A save names a file only for the editor that saved it: the worker posts every
      `editor.save.before` (observed only, never refused) as `editor.saved { path, hash }`, and an
      editor takes the path only when Orca flushed it (`editor.flush`) within `OWN_SAVE_MS` with
      that text and the saves gathered for that flush name one file (`locate-client.ts`); an
      identical copy in another cartridge is never named by another tab's save. Identical files:
      a picker in a notice, the choice kept per workspace and hash (`editor.choose`). Not named: a
      one-line notice, and `identity.ts` says so to the features that read other files (7.2). With
      a workspace the notice says to save (`notNamedNotice` of `identity.ts`; with none it does
      not, a save naming nothing): a save names the file only for a file of a local workspace,
      inside its folder, in a frame whose workspace (`workspace.readContext`) is the tab's. The
      frame cannot tell three cases from unsaved edits, where the notice says to save and a save
      names nothing: a workspace that is not local (`workspaceOfSave` keeps only local ones), a
      file outside the workspace's folder (`recordSave` answers null) and a frame whose workspace
      is not the tab's. A save of a tab with no edits (a walk cut short, its text already on disk)
      relies on Orca sending `editor.flush` and `editor.save.before` for it, which is not verified.
      The command `editor.openInEditor` ("SFCC: Open in SFCC editor", `Alt+Shift+E`; `Mod+Alt+E` is
      AltGr text on Windows, so Orca never matches it on a Spanish layout) opens the file last
      saved in the focused workspace in the editor: no host call gives the focused tab's path. The
      errors', the debugger's and the problems' jumps open their file with `inEditor`. The piece
      has no panel view.
      **The language features** (`features/`, phase 7.2) ask the engine through the worker
      (`requests.ts`: `engine.complete`, `.hover`, `.definition`, `.references`, `.signature`,
      `.problems`, and the editor's own `editor.open`) and draw the answers. `features.ts` routes
      what the surface hears to one controller per feature (`completion.ts`, `hover.ts`,
      `problems.ts`, `navigation.ts` for definition and references, `signature.ts`), all with no
      DOM and tested in Node against a fake engine and the real one over the engine's fixtures;
      `dom.ts` turns the frame's events into their calls and draws what they decide (`ui.ts`) in
      the surface's pop-up and underline layers, every text with `textContent`. The pop-up layer is a
      box of no width, so each pop-up takes its content's width (`max-content`) between a minimum
      and a maximum of `POPUP_WIDTHS` (list, hover, signature, hint), held inside the frame less
      `POPUP_MARGIN`, and wraps at words (`overflow-wrap`, never `word-break`); `words.ts` words
      the engine's data from the engine's `i18n.ts` and the editor's. `document.ts`: the text is
      sent without its BOM (as the engine reads files, so a query's and a problem's offsets are
      both the buffer's), joined once per change for every feature, and every answer is drawn
      only while it is the newest of its feature and the text and offset are the ones it was asked
      on (`Latest`); typing never waits for one. A file 7.1 could not name is asked under no
      workspace (`NO_WORKSPACE`) and a stand-in name (`STAND_IN`, none for XML or `.properties`):
      only what needs no other file answers, nothing is opened, and no problems are asked. Keys,
      read in the frame (no manifest keybinding): `Ctrl+Space` completion (it also opens by itself
      after `.`, `<`, an ISML tag's name, a quote opening an argument or a value, `${`),
      `Ctrl+Shift+Space` signature help (and after `(` and `,`), `Mod+I` the hover at the caret
      (the pointer's after `HOVER_DELAY_MS`), `F12` and `Mod+click` go to definition,
      `Shift+F12` references; none is one of Orca's shortcuts. A list takes arrows, Page keys,
      Enter (and Tab for completion); every other key goes to the surface. The completion list's
      range moves with each change by its place; a change before it, across its edge, or in it
      with the caret left before its end (a write from outside at the caret) closes the list, so
      an accept never replaces what this editor did not type. Escape closes the
      pop-up opened last (every pop-up goes through one tracked UI in `features.ts`, a hint fading
      after `HINT_MS` through it too), one per press, and stops there, so it never leaves the
      editor; with none open it goes on as before. One place
      in this file moves the caret; another file opens in this editor at its line through
      `editor.open` (src/core/open-file.ts, `inEditor`, a path inside a local workspace only);
      several are a list labelled with their storefronts. Keys go through the surface's `addKeyHandler` (as 7.3's F9), clicks through a capture
      listener on its root. Problems are asked `PROBLEMS_DELAY_MS`
      after typing pauses, only for a named file, and between answers the squiggles move with the
      text. A hover is asked with `describe: 'cached'` and drawn at once; a `dw.*` description
      still `pending` is said as being read, asked again with `wait` and drawn in when it comes
      (only while that hover is still the one shown). The hover is the editor's one pointer
      pop-up: while a thread is halted and the name has a value (7.3's `valueAt`, set with
      `setValueSource`), the value comes first in the same box, the language hover under it;
      otherwise the language hover alone; each part is drawn as it comes. The index not ready, another workspace indexed, or a file too large is said once
      per state in a hint at the caret. `latency.test.ts` prints the time from the key to the
      drawn answer on 3,000-line files, with canned answers and with the real engine, each
      feature's median held to its bound by its best of up to three rounds (a round runs only
      while a bound is missed), so one loaded moment of a busy machine fails nothing.
      **Colours, descriptions and completion** (phase 11.1). The colours are those Orca's own
      editor gives each token with its default colours (Monaco's `vs` for the light scheme,
      `vs-dark` for the dark one, spike S12; a frame cannot read them): one palette per scheme,
      `SYNTAX_COLOURS` of `styles.ts`, a test holding every class of `highlight/tokens.ts` to a
      colour in both; plain text in `var(--orca-foreground)`; a capitalised name a `type`;
      `true`, `false`, `null`, `this` and `undefined` as keywords (`literal`); no italics. A
      markup attribute's value (`value`) and a tag's `<`, `>` and `/>` (`html-delim` in a
      template, with its `=`; `xml-delim` in XML, whose `=` is plain) have classes of their own,
      as Monaco colours them apart; `<?xml …?>` and `<!DOCTYPE …>` are read as tags, as Monaco
      reads them: `<?`, `<!` and `?>` delimiters, the name a `meta`, then attributes and values. A
      `.properties` value and a CDATA section are plain, as in Orca; a key stays a `key` even when
      dotted, where Orca leaves a dotted key plain, since nearly every key of a bundle is dotted
      (the owner's choice). A class with no counterpart
      takes the nearest one's: `istag` a tag's, in bold; `expr` a script's delimiter; `escape` a
      string's; `meta` a metatag's. A template has no grammar in Orca's editor: its colours follow
      HTML's. A person whose Orca takes the editor's colours from the terminal sees other colours
      there. A `dw.*` description (Markdown, as `b2c docs read` gives it) is read by
      `features/markdown.ts` (pure, no imports; linear in its input, with no recursion per level,
      brackets nested past `MAX_NESTING` read as text, and never throwing: on a failure the text
      is one paragraph, plainly; `markdown-limits.test.ts` holds each hostile shape at two sizes
      by the steps it counts, `readerSteps`, and by the clock) into blocks of plain text and code runs
      (paragraphs, list items, code): a link by its words only, emphasis and escapes gone, the
      signature a member's section repeats over its description dropped, a text cut short kept as
      it is; the whole text is read, then a hover shows it whole in the part of the hover that
      scrolls, under a head that does not (the halted value and the signature, the language
      hover's first lines of code: `HoverView.fixed`, `drawHover` of `dom.ts`; a part with nothing
      in it is not drawn), the wheel scrolling it, never the editor (the pop-up layer is outside
      the editor's scroller), cut only past `MAX_DESCRIPTION` (16,000 characters; the largest
      section of Script API 26.10 is 10,340) or `MAX_DESCRIPTION_BLOCKS` (400; the most is 113)
      at a block's end with `…` (`cutAtBlock`), and a completion item's description is
      its first block only, within `MAX_TEXT` (`firstBlock`); both draw the blocks with
      `textContent` (`descriptionSection` of `words.ts`; `drawSections` of `dom.ts`, which a test draws into a stand-in document). The completion list draws the selected item's documentation page under its
      description: an ISML tag's own `link`, else the hover's. The engine offers every ISML tag of
      Salesforce's list (`ISML_TAG_ATTRIBUTES` of `isml-tags.ts`; the ISML page of
      `b2c docs read b2c-commerce/b2c-isml` and the tag pages it links; a test holds the list),
      each item with its page (`ismlTagLink`) and a line of the plugin's own words in both
      languages (`ismlTagDescription` of the engine's `i18n.ts`, shown in its description and its
      hover; Salesforce's text is not copied); the parser's `ISML_TAGS` names the same tags (a
      test keeps the two equal), so none of them is read as a custom tag, even where a module
      declares one of its name. At the start of a name in a template's
      JavaScript (an empty `${`, after an operator, a name typed with no dot before it; never on a
      name being declared, in a number, a comment (the analysis keeps each fragment's, `comments`),
      a string or a regular expression, nor on an object's key before its `:`), `complete.ts` answers the context `name`: the
      template's own names visible there (`<isset>`, an `<isloop>`'s, an `<isscript>`'s), then
      `TEMPLATE_GLOBALS` (`pdict`, `dw`, `Resource`, `URLUtils`, `StringUtils`, `request`,
      `session`, `customer`). A script gets no such list.
      **Breakpoints** (phase 7.3, `debug/`, started by `attachDebug` in `app.ts`): for a named
      file only, `controller.ts` draws the store's lines in the mark column, by shape and in a
      tooltip (a disc verified, a ring not verified, a ring with a dot with no session, a dashed
      ring until saved), and a click or `F9` (Orca binds no F9; handled in the frame, no
      keybinding) sets or removes one through `debugger.breakpoint`, only where the worker says
      the file is a script of a cartridge. The store keeps lines of the file as saved; `marks.ts`
      keeps the text it believes is on disk and draws each stored line where the debugger's
      `line-diff.ts` from that text to the text now puts it, the same diff the worker moves the
      store with on save, so a mark shows before a save where the store has it after. A line
      deleted whole hides its mark, and undo brings it back. That text is the last save this
      editor saw of the file (its own, `editor.flush` then an `own` `editor.saved`, or any save
      whose hash is its text), or the last write from outside (the outside side of a merge, else
      the replaced text): marks never move with an outside write, they stay on the store's lines,
      which is what runs, and the stopped line and a click use them too. A click on a line
      written since is held (`line-map.ts` moves it with edits) and set once a save makes it a
      line of the file. Two editors of one file agree after every save; while one has unsaved
      edits, the other takes them as a write from outside, and a click there on a line the disk
      holds differently is refused with a one-line notice (`line_changed`). The halted line (the topmost frame of
      the halt in this file, or a caller's) is highlighted with its frame's name and scrolled into
      view once per halt; a halt elsewhere opens nothing. While halted in a script (never a
      template), a pointer resting on a name asks its value, in that topmost frame of the file:
      `expression.ts` takes the chain of reads that ends at it, and the worker checks it again
      and walks it (`inspect.ts`). `attachDebug` draws no pop-up of its own: its `valueAt` gives
      the value to the language features' hover, which shows it first, and its `onState` closes a
      value shown when the session changes.
      **Editing commands** (phase 11.2, `commands/`, started by `startCommands` in `app.ts` after
      the features, so their key handler runs first and an open pop-up takes Escape, Enter and the
      arrows; an Escape no pop-up took closes the find bar and stays in the editor; `dom.test.ts`
      fails when `app.ts` starts them the other way round). The keys are S13's, read in the frame
      (`keys.ts`, no manifest keybinding): `Mod+F` find, `Mod+H` replace, `Mod+G` go to line,
      `Mod+/` (on a Spanish layout `key` `/` with Ctrl+Shift, `code` `Digit7`; or `NumpadDivide`)
      toggle comment, `Alt+Up`/`Alt+Down` move lines, `Shift+Alt+Down` duplicate them; never with
      Ctrl+Alt (AltGr text), never `Ctrl+P` or `Ctrl+K` (Orca's, which never reach a frame). Every
      command is a function over the model, tested in Node: each goes through
      `EditorModel.commandEdits` (one undo step, sealed both sides, with the selection it leaves),
      one edit per match of a replace all, per line commented, per tag of a block comment, two for
      a move and two for a wrapped selection, at most `MAX_COMMAND_EDITS` (one span edit past it).
      Each is a change of its own, so what follows the text by its changes (the problems'
      underlines of 7.2, a pending closer) moves with it as with typing; a line passed over by a
      move loses its underlines at once. Undo, the sync with outside writes and the breakpoints'
      marks (by the line diff, as for any edit) keep working. `find.ts`: a plain-text search (no
      regular expressions offered), match case and whole word as options, the matches found again
      on every change of the text in one pass, at most `MAX_MATCHES`; replace one only replaces
      the match selected (after an outside write that changed it, it only selects the next),
      replace all only when the text is the version the bar's count was last taken of
      (`FindSession.seen`), else refused and said in a line under the replacement
      (`replaceAllRefused`). `session.ts` is the bar's logic (the query it starts from: a one-line
      selection, else the last query, else the word at the caret; where an incremental search
      starts; the count's words), `bar.ts` its DOM (a bar at the top right, Enter and Shift+Enter
      next and previous, Enter in the replacement replaces, Escape closes, every text from the
      editor's `i18n.ts` with `textContent`; `bar.test.ts` and `dom.test.ts` drive them through the
      stand-in document of `testing.ts`), `goto.ts` what go to line reads (`line` or
      `line:column`, 1-based). `lines.ts` moves and duplicates whole lines, the copy selected; a
      move takes the line passed over out with its break and writes it on the other side, so it
      and the block's last line exchange breaks, and the last line of the file keeps having none.
      `comment.ts` comments with `//` in a script and in a template's `<isscript>` (`syntax.ts`'s
      `inScript`), `#` in a `.properties`, `<iscomment>…</iscomment>` around the lines of a
      template and `<!-- … -->` in an `.xml`, taken off only when the text between the outer tags
      pairs its own (two comments on a line are wrapped whole, their tags kept). `pairs.ts` is the
      model's `typingAid`: brackets and quotes close as they open, only before a space, a closer or
      the line's end, never inside a string or a comment as the highlighter's tokens of the line
      tell (read only, no parse), a quote after a letter never (an apostrophe), no quote in a
      `.properties`, a backtick only in a script, `${` in a template even in a value; a closer it
      put is typed over while the caret stays on its line before it; Backspace in an empty pair
      removes both (a quote pair only when it opens a string); an opener wraps a selection; Enter
      between brackets puts the closer on its own line. `syntax.ts` reads the matching bracket
      (punctuator tokens of the engine's lexer: a script whole, a template's `${…}` and
      `<isscript>` each apart) and the matching tag (the ISML parser's elements with an end tag)
      at most once per version of the text (`parses` counts it), only once the caret rests
      (`MATCH_DELAY_MS`) and the frame is idle (`requestIdleCallback`, a key meanwhile calls it
      off), never past `MAX_SYNTAX_CHARACTERS` (200,000; the size counted line by line up to it,
      the text not joined): past it there is no matching bracket or tag and no script, with
      nothing said, while the occurrences and auto-close go on. `occurrences.ts` the word at the
      caret on the lines drawn. They are drawn by the surface's range sources (`setRangeSource`,
      `ed-range-<kind>`, `commands/ranges.ts`), asked for the lines in the DOM and, on a line past
      `LONG_LINE` (1,024 characters), only the columns in view with `RANGE_MARGIN_PX` around them
      (`surface/ranges.ts` cuts each range to them and lays out at most `MAX_RANGE_BOXES`); the
      place of a column on such a line comes from checkpoints every `STEP` characters kept per text
      of the line (`surface/geometry.ts`), so a draw costs what is in view whatever the line's
      length or its matches out of view (a test holds it by counted work on a 600 KB line). Their
      CSS and the bar's are in `commands/styles.ts`.
      **Folding** (phase 11.3, `surface/folding.ts` and `surface/folds.ts`). Folding is the
      view's only: the model's text, offsets and history and what is saved never change. The
      ranges come from the engine's lexer and ISML parser (`foldRanges`): in a script what stands
      between a `{` and its `}` or a `[` and its `]` (a block, an object, an array, a class's body,
      a `switch`'s cases), punctuator tokens as the matching bracket reads them, and a comment of
      several lines; in a template (and an `.xml`, read by the same parser) an element with its
      end tag, `<isscript>` and `<script>` with the script in them, an `<iscomment>` or `<!-- -->`
      of several lines; nothing in a `.properties`. A script is lexed, not parsed: a parse of a
      dense 200,000-character script took several times as long. A range hides lines `start + 1`
      to `end` under its first line: a bracket or a tag up to the line before its closer, which
      stays in view, a comment through its last line unless code follows it there; one that would
      hide no line is none, one line opens at most one (the widest), a broken file folds what was
      recovered (a closer with no opener skipped, an opener never closed folding to the end of its
      script). They are read `FOLD_DELAY_MS` after the text last changed and once the frame is
      idle (`requestIdleCallback`, at most `FOLD_IDLE_MS` later; a change meanwhile calls it off),
      never on a key, and never past `MAX_FOLDING_CHARACTERS`, the matching bracket's bound
      (`MAX_READ_CHARACTERS` of `surface/parsed.ts`, 200,000): past it nothing is read, the ranges
      read before stay and follow the text, with nothing said (a file opened past it folds
      nothing). A read at the bound, of a dense script or a template, is held to `BOUND_READ_MS`
      (150 ms) by the wall clock at high priority (`atHighPriority` of `src/core/test-support.ts`),
      its best of up to three rounds (`folding.test.ts`); the least of nine reads, on a machine
      loaded to the full, was 18 to 32 ms for the script and 13 to 20 ms for the template.
      `surface/parsed.ts` keeps the template parsed last and the script lexed last, so the matching
      bracket and tag and folding read a text once per version between them.
      Ranges read again as they were draw nothing. The language is the guessed one until the file
      is named (`setFoldLanguage`, from `app.ts`, which also gives the texts, `setFoldWords`).
      `FoldState` keeps which are folded and turns a line into its row on screen and back, the
      union of the folded ranges' lines taking none; between two reads the ranges follow the text
      by its changes, and a change in one (a line it hides, across its edges, a line break on its
      first line; an outside write and an undo included) drops it and unfolds it, while a new read
      keeps a folded range only where the same range is read again. Every place that turns a line
      into a row goes through it: the lines in the DOM, the gutter (numbers, breakpoint marks, the
      fold marks), the underlines, the range layer (a source asked per run of lines shown, never
      for hidden ones), the halted line, the caret, the selection, the composition, `boxAt()`,
      `posAtPoint()`, the gutter's clicks, `revealCaret()`, `revealLine()` and the scroller's
      height, which is written as soon as what is folded changes and before `revealCaret()` and
      `revealLine()` scroll, since a browser clamps `scrollTop` to the content's height when it is
      written (the stand-in scroller clamps as one does). A caret or a selection's end that lands
      in a folded range (a find, a go to line, a definition, a halt, an undo) unfolds it, and so
      does a halted line set in one; folding a range the caret or a selection's end is in puts that
      end at the end of its first line, a caret having no place in lines drawn nowhere: the one
      way folding changes the selection's offsets, with no undo step. The model's caret moves
      (`EditorModel.hidden`) step over the lines folded away: an arrow down from a folded line
      lands after it, right at its end goes past it, a page counts rows; deleting works on the
      text. The gutter's chevron (`ed-fold`, shown on hover while open, always once folded) folds
      and unfolds; the sign after a folded line (`ed-fold-sign`, three dots drawn with a gradient,
      its tooltip how many lines it hides, one in the singular) unfolds; no key is bound. `view-folds.test.ts` drives
      the real surface in the stand-in document of `surface/testing.ts`; scrolling a 3,000-line
      template with 700 ranges folded is held to half a frame at the median and a frame at the 95th
      percentile of one round's draws, timed at high priority (`folding-performance.test.ts`).
      With it, the tints behind the text are held where they are
      drawn together (`commands/styles.test.ts`): the text lies over at most two, the halted line's
      faint one (the line is framed) and either the selection's or one range's, since a range the
      selection covers is drawn as its frame alone (`ed-range-selected`, the view splits it at the
      selection's edges) and the matching bracket and tag are frames only; every syntax colour of
      both schemes keeps 3:1 over each stack, with Orca's fallback colours (its own are looked at
      in the loaded editor), and every frame keeps 3:1 against what can lie behind it. The current
      match has a 2px frame and no tint; the other matches a tint and no frame, so the current one
      is told at a glance, but on the halted line or a caller's (the view marks a range there
      `ed-range-highlighted`), where a match's tint alone does not stand out, and where the
      selection covers them, where each has a 1px frame.
    - `scripts/build-manifest.ts`: the manifest merge (run by Node, which strips the types).
- **Rules of the plugin:**
    - Upload, logs, the sandbox, debugging and API documentation go through the official `b2c`
      CLI. Everything else is written here: no binaries, no code from other tool repositories, no
      runtime npm dependencies.
    - The plugin reads the workspace's `dw.json` (or the main checkout's, when a worktree has
      none; never another file) for one purpose: to hand `b2c` the host and
      credentials of each role, in the environment of the child process (`SFCC_SERVER`,
      `SFCC_CLIENT_ID`, …). Never in its arguments, never stored, logged, shown or put in an error
      message. With them goes how the role's client sends its secret to Account Manager, when the
      file says it: `client-auth-method`, or the other spelling b2c's schema takes,
      `clientAuthMethod` (b2c keeps whichever comes first in the file; the plugin reads both by
      the same rule and refuses a role whose two spellings differ, `auth_method_invalid`, rather
      than choosing) (under the role's suffix, or an entry's own; values
      `basic`, b2c's default, `basic-unencoded` and `body`, as the installed b2c's `dw.schema.json`
      and `--client-auth-method` help list them), as `SFCC_CLIENT_AUTH_METHOD`
      (`RoleConfig.clientAuthMethod`), never the flag, which stays out of `ALLOWED_FLAGS`. Without
      the key b2c gets no such variable (an inherited one is dropped with every `SFCC_*`), and any
      other value leaves the role `incomplete` (`auth_method_invalid`), never taken as the
      default, which would send the secret another way than the file asks. The rest of the plugin only learns the state of the file (`ok`, `missing`,
      `invalid`), of each role (`ready`, `incomplete`, `absent`), and, with `b2c.hasConfig(root)`,
      whether a workspace has a file at all (asked of `dw-config.ts` without reading it). One
      exception (ground rule 2): the names of the sandboxes the file lists under `configs`
      (`InstancesState.sandbox`, `CoreStatus.sandbox`), shown in the setup view to choose one; the
      name chosen is kept in core's storage and may key a list (`sandbox:<name>`), never logged.
      A piece tells one sandbox from another with `b2c.sandboxId(options)` (SHA-256 of the host in
      lower case, salted with `sandboxSalt`; null with no host), never by holding the host, and
      hears a change with `b2c.onSandboxChanged`. An operation that began on one sandbox passes its
      id as `sandboxId` to `run()` and `start()`: the call is refused before anything starts
      (`sandbox_changed`) unless the read of `dw.json` that very call uses (the one whose variables
      `b2c` would get) names that sandbox; a check before the call is not enough.
    - Roles: `sandbox` reads the plain keys, or the entry of the file's `configs` chosen in the
      setup view (an object with a `name`, a `hostname` and credentials under the plain keys, as
      `b2c` reads them; a name of 1 to 64 characters, no control character, listed once, the
      first entry of a name read), with no fallback either way: a name chosen that the file no
      longer lists leaves the role `incomplete` (`sandbox_not_found`), and the entry's `active`
      flag is ignored. A `name` at the file's top level names the plain keys' sandbox for display
      only (`LoadedConfig.plainName`, by the rules of a name of `configs`, none when it breaks them):
      the plain keys stay the choice null, their seen list `sandbox`, and nothing stored changes; like
      the names of `configs` it is shown in the setup view and nowhere else, never logged, put in
      an error or masked. One sandbox at a time; `development`, `staging` and `production` the same
      keys with their suffix (`-dev`, `-stg`, `-prd` by default), with no fallback to the plain
      ones. The guard is an allow list of whole commands, `ALLOWED_COMMANDS`: the sandbox runs
      `code list`, `deploy`, `watch`, `activate` and `delete`, `sandbox list`, `start` and
      `stop`, `debug` and the three `logs` commands; the other roles run `logs get`, `list` and
      `tail` and nothing else; `docs read`, `docs search` and `--version` need no role. Anything
      else is refused for every role, the `ods` alias and the rest of each topic included
      (`sandbox delete`, `code download`). A command the plugin needs is added there, and to
      `TAKES_VALUE` beside it when it takes an argument of its own. Only a `ready` role is
      started: a host and a client id and secret (on the sandbox a user and password also
      count), none of them with a control character. Without usable credentials `b2c` would
      open a browser sign-in.
    - Arguments: a flag passes only when it is in `ALLOWED_FLAGS` (`flag_not_allowed`
      otherwise): nothing that names a host, a user, a credential, an instance, a configuration
      or `.env` file, a project folder, a certificate or a sign-in method goes in it, and
      `--wait` is left out on purpose with its `--poll-interval` and `--timeout`. The one
      exception is the debugger's own client id: `--client-id orca-sfcc-tools` (or
      `--client-id=orca-sfcc-tools`, `DEBUGGER_CLIENT_ID`), once, on `debug` only, so only on
      the sandbox; any other value, form or command with it is refused. No argument
      may hold a value of `dw.json` or a base64 form of its Basic pairs, in any letter case (one
      of eight characters or more anywhere in it, a shorter one as the whole argument or the
      whole value of `--flag=value`), and when `b2c` is a
      `.cmd` or `.bat` none may hold `" % ^ & | < > !` or a control character
      (`unsafe_argument`, with the position of the argument): a version manager's shim would
      let it run another command.
    - A call of `run()`, `start()`, `instances()` or `isHost()` may name the folder whose
      `dw.json` it reads (`configRoot`); left out, it is the one `configRoot()` names at that
      moment. Only an operation followed over several calls names it (a sandbox start or stop,
      a deletion), so a focus change in between does not give it another file. Only the folder
      of a local workspace Orca lists (`knownRoots`), or the main checkout of one, may be named;
      any other is refused with `config_root_refused` before anything is read. A command that
      needs no role (`--version`, `docs`) gets no credentials and reads no `dw.json` and no
      project's settings (a folder it names is still checked against `knownRoots`, and what it
      prints is masked with every value read before it), so it runs while Orca cannot yet tell the
      project. The key suffixes a
      read uses are those of the project of the folder read (`settings.suffixes({ configRoot })`),
      never of the one worked on at that moment; a folder whose project cannot be told reads
      nothing (`settings_unavailable`).
    - `run()` is for one-shot commands and adds `--json`. `start()` is for long-lived ones: it
      hands over stderr line by line and stdout in raw chunks, takes `write()` and `end()` for
      stdin, always reads both streams, and adds `--jsonl` only with `jsonl: true`; its `exited`
      carries a `reason` (`b2c_not_found`, `cwd_not_found`, `b2c_failed`) when the process could
      not be started. A `B2cError` says whether a process was started (`spawned`): false for every
      refusal of `prepare`, an abort before the start and a process that could not start (spawn
      threw, or reported an error with no pid, Node's sign of a spawn that failed); true once one
      ran; `neverStarted(error)` reads it. Output is decoded as a stream, so a character cut between
      two chunks arrives whole.
    - Masking is by exact value, never by shape: guessing what looks like a host destroys
      ordinary names (`jquery.min.js`, `dw.order.calculate`, a Java package in a stack trace).
      What is masked is every value the runner has read from a `dw.json` since the worker
      started, for every role, every entry of `configs` (chosen or not, and the plain keys once
      an entry is chosen) and from every file, all refused in arguments too, so it does not depend on the workspace
      focused at the moment: each value as written; a host in any letter case, and its first
      label on its own when it has six characters or more and holds a digit or a hyphen
      (`abcd-005`; a plain word such as `staging` is masked only within the whole host); the
      base64 of each role's Basic pairs, `basicForms` (`user:password`,
      `client-id:client-secret` raw and form-encoded, and `user:REDACTED` and
      `client-id:REDACTED` as `b2c` redacts a header; UTF-8, and Latin-1 when it differs;
      standard and URL-safe alphabets, with and without padding); the percent-encoded and
      JSON-escaped forms of a value; the home folder as `~`. A value shorter than eight
      characters is masked only where it stands alone (a user `admin` leaves `admin-fix` whole),
      and a masked neighbour counts as an edge (`admin.<host>` gives `***.***`). Where two values
      overlap, both are masked whole (a client id that begins the secret leaves none of it). A
      host the file does not hold, or an IP address, is not masked. `client-auth-method` is the
      one value of a role neither masked nor shown: it is no secret and its values are ordinary
      words (masking `body` or `basic` everywhere would destroy ordinary text), so it is kept apart
      from the values the masker learns and refuses in arguments, and it is never put in a view, a
      log or an error.
    - Error details, the stderr events of `start()` (raw lines without their ANSI escape
      sequences, and the strings and keys of a JSON line, once the line is whole; a line nested
      deeper than `MAX_JSON_DEPTH` arrives as its text with each string masked as the walk
      would, so masking never throws on what `b2c` prints) and the runner's own log lines are
      already masked. `run()` results and stdout chunks are as `b2c` printed them, hosts
      included, because a piece needs the data: whatever a piece shows, logs, stores or sends to
      a panel of them goes through `b2c.mask(text)` first (it reads no file: join the rows and
      mask once; it strips ANSI escape sequences before masking, and the child is started with
      `NO_COLOR=1` and without `FORCE_COLOR` or `CLICOLOR_FORCE`, so `b2c` prints no colour that
      a chunk could cut in two). The masker builds two patterns per change of the known values
      (one for the long values, one for the short ones that must stand alone), finds every match
      of each, overlapping ones included, and masks their union, a run of it as one `***`. Its
      test keeps the per-value masker it replaced and fails if the new one ever masks less on
      thousands of seeded lines. A piece finds its own instance in a list with
      `b2c.isHost(role, value)`, never by holding the host.
    - One workspace uploads, the one picked by hand; it never follows the focused workspace. A
      workspace on another host (`hostId` other than `local`) is never read as a local folder.
      Picking deploys it whole to its own code version with `--activate`, then runs `code watch`
      in it, with the workspace as the working folder and never its path as an argument.
      Releasing leaves the version active. A version already active cannot be activated again
      (b2c 2.11.0's SCAPI backend refuses it after the upload; its OCAPI one takes it as done), so
      each deploy first asks that sandbox's `code list` (its id expected, bounded): active, it
      deploys without `--activate` and goes on to watching as after any deploy (the cartridges are
      in the version that runs, as the watcher's own uploads are); inactive, `--activate` as
      before; the list unavailable, `--activate`, and b2c's refusal is read as the version being
      active (`isActiveRefusal`: Salesforce's own sentence naming that version, since b2c gives no
      code for it). Nothing is activated or reloaded by itself: b2c's reload activates the first
      other version of the list and then this one again, so it may pass through someone else's
      version or a `.deleted_…` one; only a person's Reload runs it. When that Reload fails, the
      sandbox's list (its id expected) says what is active: when the owner's version no longer is,
      the watcher stops, the record is no longer a whole deploy and the upload fails `not_active`;
      nothing is activated to repair it (a deploy does, with `--activate`); a list that cannot say
      leaves the reload's problem alone. Every change of ownership goes through one queue, so
      there is never more than one watcher; every wait in it is bounded (host calls a few
      seconds, b2c calls their own timeout), release stops the watcher without waiting its turn,
      and after `dispose()` nothing queued starts and nothing is deployed. A version is deleted only on its workspace's
      `workspace.removed` event (once another version is active) or by a person's hand, from a
      whole list and never for a project hidden from the sidebar; a workspace missing from a
      list is never taken as removed. A delete that fails is checked in `code list`: Salesforce
      can answer a timeout and go on deleting, renaming the version `.deleted_<n>_<name>`, so a
      version gone or renamed counts as deleted and one still there waits for the next
      activation; a `.deleted_…` version is never shown as a workspace's or deleted again.
      A version is deleted only with the `dw.json` of its own workspace: the folder that file
      was read from when the workspace was picked (its root, or its main checkout's,
      `b2c.configFolder()`), kept with its version and named in every call of its deletion.
      When there is none, or it no longer holds a ready sandbox role (a removed worktree whose
      file went with it), nothing is deleted: the version stays queued and the view lists it as
      not deletable, for a person to forget. Never the focused workspace's file, which may name
      another sandbox holding a version of the same name. Nor on another sandbox: a version is
      queued with the `b2c.sandboxId()` it was deployed to and deleted only while its folder's
      sandbox role has that id; one of another sandbox, or one an older worker kept with no id
      (nothing proves where it is), is listed as not deletable the same way. A
      worker restart restarts the
      watcher without a redeploy, but only for a version whose last full deploy ended; the
      others show that a deploy is needed and are never reloaded.
    - **Public repo:** nothing of a project it is used on. No hosts, sandbox names, credentials
      or customer data, in code, tests, fixtures, commit messages or pull requests. Fixtures are
      invented, with hosts under `example.com`. Never open or copy a real `dw.json`.
- The plugin guide of the installed Orca: `orca skills get orca-plugin-authoring`.
- `assets/draw-images.ps1` (`powershell -NoProfile -File assets/draw-images.ps1`) draws the README
  cover (`cover.png`), the icon (`icon.png`, also the project's icon in Orca, drawn from shapes),
  the GitHub social preview (`social-preview.png`, uploaded by hand in Settings) and the gallery,
  one image per tab and theme (`assets/screenshots/<tab>-<light|dark>.png`, 1600x1000, by
  `Save-Gallery`; the window and ground are dark in all, the capture inside is in its own theme).
  The README shows the five tabs (Sandbox, Errors, Debugger, Problems, Setup), each a `<picture>`
  of its pair; the manifest's `screenshots` holds six, Orca's maximum: Sandbox, Errors and
  Debugger in both themes. The cover and the gallery carry captures of the real panel
  (`Draw-Screenshot`): `assets/screenshots/cover.png`, a copy of `panel/sandbox-dark.png`, and
  `assets/screenshots/panel/<tab>-<light|dark>.png`. The base is shared by every repo (the one in
  `moilolon/workbench`); only the repo's own part changes here. It is saved as UTF-8 with BOM, or
  PowerShell 5.1 breaks the accents; redraw it when what it shows changes.
- **Gallery captures:** taken with `orca plugin shot local.sfcc-tools --out <file>` (no
  `--width`: the panel comes out 614x1282; `--height` is only for editors) while Orca's window is
  minimized, on the real workspace the plugin is loaded for (the owner decided on 2026-12-18 that
  what the panel shows is not sensitive), the five tabs in each theme. Never press anything that
  writes (upload, deploy, start or stop, *Retry*, *Read now*, *Save*, *Remove*): only move between
  tabs. Both themes are taken the same way, and the two of a tab must show the same content.
    - **`--theme` is not used:** in Orca 1.4.309 `--theme light` is reported applied
      (`themeApplied` true) but leaves the panel's dark ground. Each theme is taken with Orca
      itself set to that theme (the owner changes it), and the result's `theme` says which it is.
    - **Write the PNGs outside the repository, and take them all before writing anything in it:**
      Orca watches the development folder, so a file written into the checkout reloads the plugin
      and restarts its worker, and the panel then shows skeletons, "Indexing the checkout" or a
      sandbox read that "took too long" until the worker settles (a minute or two). Copy them in
      afterwards.
    - An `--act` run does not show its effects in its own capture and they are undone soon after
      (observed, not a rule of Orca). A tab is taken by an `--act` run that presses the bar's
      button, then a run without `--act` that is the capture:

      ```text
      orca plugin shot local.sfcc-tools --act '[{"press":{"text":"<Tab>"}}]' --out <scratch>/tmp.png
      orca plugin shot local.sfcc-tools --out <scratch>/<tab>-<theme>.png
      ```

    - Take the second run at once, then look at it (observed with Orca 1.4.309): the highlighted
      button of the bar and the body come back from the act at different moments, so a capture
      taken a few seconds later, or a second one, shows the Sandbox body under another tab's
      button, or the tab's body under Sandbox's. Both must be the tab's, with the `SBX`, `DEV`,
      `STG` and `PRD` chips painted and no skeleton; if not, take it again, leaving a little time
      between tries (a delay of about 3 s after the act worked in light).
    - Sandbox needs its read to have answered (a state and *Checked*, not "b2c took too long")
      and Debugger needs a breakpoint, set in the editor, or it shows nothing.
    - Then copy them to `assets/screenshots/panel/`, `panel/sandbox-dark.png` to
      `assets/screenshots/cover.png`, and redraw with `draw-images.ps1`.

## Panel look

The panel is one column in Orca's sidebar, often under 320 px wide, drawn after Orca's own tabs
(sessions, files, source control) as far as a components panel can (spike S11). At the top, a bar
of buttons, one per delivered piece with `hasView` and then *Setup*; it wraps onto a second line
when narrow (Orca's segmented control is not offered to a panel, and an underline `Tabs` strip of
six would scroll the panel sideways). Under it, the status line: one chip per environment (`SBX`,
`DEV`, `STG`, `PRD`), each a small ghost button with an icon for its state (check ready, warning
incomplete, minus not configured), its state in the tooltip, opening *Setup*; a `b2c` chip only
when `b2c` is missing (a cross) or slow to answer (a warning; its version is in *Setup*, never
here); only when something is wrong, a badge saying what in two or three words with a button to
*Setup*; and the refresh, while a piece's view is open, unless its header has one (*Setup*'s and
the sandbox's do, and theirs reads the setup too: one refresh icon on screen). Then the
open view: the piece's `render(locale)`, or *Setup*. A piece not delivered is not shown; one with
no view (`isml`) is only listed in *Setup*. Write a view only with the blocks of
`src/panel/ui.tsx` and Orca's own components; there is no DOM or CSS, and nothing is drawn with
text characters (no `●`, `→` as a control, ASCII boxes).

- **Understood at a glance:** state first, the action beside what it acts on, and no paragraph
  under a section. One line of guidance only in an empty state.
- **Which block** (the blocks in Orca's style, phase 12): `ViewHeader` at the top of a view, its
  title, a muted subtitle of what it is about (the workspace, the session) and its actions as
  named icons (`IconAction`), a section's actions among them; `Section` for each part of a view,
  folding (`Collapsible`), its count written in its title (`Workspaces (3)`, `sectionTitle`),
  never actions of its own (a folded section has no room for them: they go in the header), which
  are folded kept in an atom; `RichRow` for the items that matter most in a view and for any row
  whose state belongs on its own line (a lead, `RowLead`: a state mark, an icon of its own as a
  named icon button, disabled with nothing to open since a button that does nothing is never
  drawn (Orca has no icon outside a button, a list item, a callout or a tree item), or nothing
  when its pills say the state, so a state is never said twice; then Orca's list item, the whole
  of which opens the item and is tinted while it is the one chosen (`current`, its title bold
  too), holding the title's line and a muted subtitle under it; its actions as named icons
  outside it, as a pressable list item holds no other control);
  `PlainRow` for every other list (Orca's `ListItem`: an icon, the title's line, a muted
  description under it; a row not pressed may hold one action, a named icon at the end of its
  title's line after its pills, in the description's place (`RowAction`), so it costs no more (the
  Sandbox view's two lists of versions: *Left behind* deletes by a bin, *Cannot delete* forgets by
  a cross, `close`, as forgetting deletes nothing on the sandbox and a minus is too faint to read
  as an action), and a row of its list with
  none leads alike (a version left behind in a hidden project)), always inside
  a `PlainList` (Orca refuses a `ListItem` outside a `List`). Both draw the title's line the same way (`titleLine`): the title left-aligned, never
  cut, in a box of at least `TITLE_MIN_PX` (120 px) that grows to the rest of the line, and its
  pills at its right, held together, under it only when the line cannot hold that much beside
  them. The title is never a `Link` (Orca draws one as a button, whose wrapped lines the browser
  centres) nor the list item's `title` (Orca cuts it and puts the item's children, the pills,
  under it); a subtitle or description that is a text is cut, any other node drawn as given; a
  row's time (`at`: when an error was last seen) goes on the title's line, muted and relative,
  held with the pills, in place of that line, never with it (`RowTime`), so it costs no more;
  `Control` for
  one setting or fact with its one label, small and muted, lighter than the section's title:
  beside it for a state or a value (label left, a text or a `StateBadge` right); for a `Select`,
  on one line in the section's label column (`column`), the `Select` filling the rest of the line,
  the shape of a `TextField`, so the controls of a section are one shape and start at one place,
  and the control goes under its label when the line cannot hold both; above it for `Checkbox`es
  (the control's own label hidden in every shape); a refusal under it;
  no `Switch` in the setup view: Orca's switch always draws its own label, heavy and bright, and
  has no `labelHidden` (one is dropped with a warning), so a toggle there is a `Select` of its two
  choices (*Read metadata*: *Read*, *Do not read*); and a control the section's title already names
  (the sandbox choice under *Sandbox*) shows no label of its own, its label hidden. Never a label
  stacked on a section's title of the same weight. A path in a row is its subtitle, cut by
  `truncate`, with the file's name as the title, so a name is never cut in two. Shared by both
  generations: `Actions` for the buttons of a view or section; `Empty` when there is nothing,
  with one line on what brings something; `ShowMore` at the end of a long list; `MaskedText` for
  a masked or normalised text, its placeholders (`#`, `<code>`, `<host>`, `***`) drawn as code;
  `TextField` for a value typed and kept only on Enter or its *Save* button (Orca's `Input`
  reports every key and has no blur): its label, the field and *Save* on one line, which wraps so
  the field and *Save* go under the label together, never apart (`FIELD_MIN_WIDTH`), its refusal
  under them. The label stands in a column of its own (`labelColumn`): every control on one line
  of a view shares one (in the setup view the suffixes, *Read errors*, *Read metadata*, *Metadata
  location* and the b2c path when it shows; `setupColumn`), `labelColumnWidth` of their labels in
  the language drawn, so every control starts at one place down the view and ends at one right
  edge. Orca measures no text for a panel, and a `Box` takes a width only in pixels or a percent,
  so the width is estimated from the characters, an upper estimate (`LABEL_CHAR_PX`, 9.5 px where
  Orca's small text measured about 8.5, plus `LABEL_SLACK_PX` a label; at 7.5 a label broke inside
  a word). The column is a least width (`minWidth`), held to `LABEL_COLUMN_MAX_PX` (160 px, both
  its least and its most for a label past it): a label wider than its estimate but under the cap
  pushes its control rather than break a word, a label past the cap wraps at its spaces inside the
  column (*Metadata location*, *Ubicación de metadatos*), no label's longest word comes near the
  cap, and a test holds every label of both languages, its longest word first, to the column it
  gets. Both languages reach the cap, so a line needs 160 + 4 + `FIELD_MIN_WIDTH` (152) = 316 px
  of the panel's own width (Orca 1.4's right sidebar is 350 px by default and 220 at its
  narrowest, less the panel's padding, so a line may not fit even at the default); narrower, every
  control goes under its label alike, and nothing overflows sideways. A `Row` has one gap for both directions and a `Box` pads only all
  sides or both of an axis, so the room beside the control is the column's own (`LABEL_GAP_PX`
  past the label's estimate), and the line's gap, `CONTROL_GAP`, is what parts the label from the
  control gone under it.
- **The old blocks are gone:** `Group`, `LabelledRow` and `ListRow` were removed with phase
  12.2, when every piece's view moved to the blocks above; a test fails when `ui.tsx` exports
  one again or any module of `src/` imports or draws one.
- **Problems, the notice pattern:** `Notice` for a problem the status line does not say: an
  icon by its tone (`NOTICE_ICONS`), a title of a few words (`Upload stopped`), at most one line
  on why, and one button that fixes it or leads to the fix (`Retry`, `Deploy all`, `Open setup`,
  `Dismiss` when nothing can change it), except a notice of a fact of the project that nothing in
  the plugin can change and that stays true until the project changes, which has none (the
  Problems view's names listed as not confirmed). `ErrorState` is a `Notice` for a request that failed,
  worded with `wordError`, with a retry when trying again can help. When the status line already
  says the problem (an environment not set up), a view shows only a `NoticeLine`: one line with a
  mark and at most one small button, usually *Open setup* (`openSetup()` of
  `src/panel/navigation.ts`). The line of either wraps, never cut, and its row wraps so the button
  goes under the line when it does not fit beside it. Every text a view draws is at most
  `NOTICE_MAX_CHARS` (76) characters, two lines at 300 px, in both languages: a test of each piece
  and of core holds them to it. Never a `Callout` with a paragraph, never "see Setup" in prose.
- **Orca's own:** `Button` (`size="sm"` in a bar or header, `xs` on a row; one `solid` for the
  main action, the others `outline`, `ghost` for a quiet one), `IconButton` (always with a
  `label`), `RelativeTime`, `Spinner`, `Progress` and `Skeleton` as they come; `Tree` for a
  hierarchy (a halted frame's variables); `Table` for many rows of the same shape (no view
  draws one today); `Collapsible` for what is folded away (seen errors, an adapter's own
  words), through `Section` in a view; `Select` and `Checkbox` for a setting that is a toggle or
  a choice among a few, or some of a few, each with its one label (`Control`); `Switch` only where
  its own label, drawn heavy, may stand as the control's one label.
- **Row costs** (S11, then measured again when the title's line moved into the list item): a
  `RichRow` costs up to 19 nodes today (`RICH_ROW_NODES`: S11 measured 16 with a link title and
  the pills under it; the title's line is one more, the list and list item in place of the link
  two more) and may never cost more than 28 (`RICH_ROW_MAX_NODES`, the ceiling a change of the
  block is held to; it was 30 while a plain row cost 6); a `PlainRow` with two pills and a
  description costs 12 (`PLAIN_ROW_NODES`; 6 when Orca's list item drew its title and
  description); a test holds each with its longest texts.
  A view draws at most one list of rich rows that can grow (paged to `MAX_ROWS`), and every other
  such list in it uses plain rows; a short fixed list (the setup view's four environments and its
  pieces) may be rich rows too. One growing list at the ceiling, a full list of plain rows and ten
  fixed rich rows fit `VIEW_BUDGET` (4,284 nodes of 4,500); a second growing rich list does not.
  The views at their caps, by Orca's measure: Sandbox 2,917 nodes, Errors 2,239, Debugger 2,385,
  Problems 1,224 (2,342 for its widest list, 100 files of one problem each), a file's detail 945.
- **A detail in place of a list:** an item with more than a row can say (an error) opens its
  detail in place of the list, with a back button (`collapse`) at its top and the bar still
  above. Orca gives a components panel no second window, dialog or editor tab to put it in. The
  item open is kept in a persisted atom, so a scenario can open it.
- **Size and paging:** Orca refuses a whole panel past 512 KiB or 5,000 nodes, and every draw
  after it. It counts each node as 32 bytes plus its props as JSON (escapes included, a handler
  as `{"$callback":"<id>"}`), and each text as 8 bytes plus its length and as a node. So:
  - what can grow is capped where it is drawn, never left to the guard:
    - a list draws `PAGE_SIZE` (25) rows, and *Show more* adds a page up to `MAX_ROWS` (100); past
      that, one muted line says how many are not drawn. The breakpoints and the left-behind
      versions are lists too, and the threads and the call stack are cut at `MAX_ROWS` the same.
    - a variable's children are cut at `MAX_CHILDREN` (200), with an item saying how many more,
      and only an open variable sends its children.
  - the shell measures each view's tree by Orca's rule (`treeCost`) and, past `VIEW_BUDGET` (448
    KiB or 4,500 nodes), shows that view's error state instead, so the bar, the status line and
    the other views still draw. A section's optional `reset()` closes what is open in its view,
    kept or not (pages drawn, a row pressed, open variables), never its data; the error
    state's one button is then *Reset view*, which resets and draws again, so a view is never
    locked by state it keeps across opens.
- **Cost:** a render reads atoms and draws; it never awaits a request. Orca suspends a panel
  whose answer to its ping (every 10 s, while Orca's window is visible) takes over 5 s, and the
  answer waits for whatever the panel's thread is doing, a draw included; a loaded machine makes
  a draw 20 to 40 times slower. So what is computed from a long list (rows built from a long
  answer) goes through `memo` of `src/panel/ui.tsx`, built again only when an input changed (one
  per language when it holds words). Never Orca's `derived` for that: it is no cache, each `read`
  of it computes again. A worker post or answer that changes nothing sets nothing, and posts that
  arrive while an answer is awaited make one more request, not one each. A view whose draw takes
  over `SLOW_VIEW_MS` (1.5 s) shows its error state until it is reset or tried again.
- **States of a view:** `render` returns null until the piece has its first answer, and the
  panel draws a loading placeholder; with nothing to show, the piece draws `Empty` in its own
  words. A `render` that throws, or a component in its tree that throws, is caught: the view
  shows an error state with *Try again*, the bar and the status line stay, and the next time the
  panel opens it goes to *Setup* instead of that view.
- **Tones** (`StateTone`, drawn with `TONES`): `ok` done or ready (green); `busy` working now
  (accent; a spinner as a mark); `attention` usable but something is missing (amber); `failed`
  broken or refused (red); `off` not set up or not running (grey, a hollow ring). `StateMark`
  draws `ok` as Orca's success `Badge` with no words (a solid green dot in a small outline): Orca
  draws a `Box`'s `success` background and border as faint tints, and no icon of Orca's takes the
  success tone; the others are a 10 px `Box` dot or ring, a spinner while busy, each mark
  `MARK_WIDTH` (24 px) wide so the names beside them line up. Tone is never
  the only sign: a mark sits beside words that say the same, a badge holds them, a notice leads
  with the icon of its tone, and each status chip has its own icon. Orca's `Button` ignores a
  warning tone, so a state goes in a badge or an icon, not in a button's colour.
- **Spacing:** one rhythm, from the widest to the narrowest (the constants of `ui.tsx`): a view
  is a `Stack` of `VIEW_GAP` (`md`), its header, then its sections, which stand that far apart;
  a section nested in another (`sections` of `Section`) stands `VIEW_GAP` from the rows before it
  too, and adds nothing after it, so every section is as far from what comes before it, nested or
  not; what a section holds stands `SECTION_PADDING` (`sm`) under its title and above the next one;
  its rows and controls `SECTION_GAP` (`sm`) apart; a control's label `CONTROL_GAP` (`xs`) from
  its control, so it reads as belonging to it rather than to the control before. No `Card`
  in a view and nothing nested in a card: the panel is already the frame. No `Heading` in a view
  (the header's title is a `Text`) and no `Separator` between sections.
- **Words:** a label of 24 characters or fewer, a pill or a badge of one or two words, a section
  title of three, a notice title of a few words, a note of about 12 characters (`uploading…`, `3×`); a
  row's title, its pills and a field's label wrap, never cut; other long names (a subtitle, a
  header's title, the label and the text value of a `Control` beside it) are cut by `truncate`,
  never by code. Monospace (`Code`) only for code, paths and code
  versions, inside a `Text` so it wraps. Every text in English and Spanish in the piece's
  `i18n.ts`; the Spanish one is often longer, so check it wraps.
- **Never** a host, a path, a credential or a value of `dw.json`, in any block (the names of its
  `configs` in the setup view's sandbox choice are the one exception of `dw.json`; the b2c path
  field is the one place a path shows: the one the person typed, shortened with `~`, and never an
  example path, as a placeholder or in a scenario): whatever a view
  shows of `b2c`'s output, or of a script, goes through `b2c.mask(text)` first.
- **Check it** at a narrow width as well as the default one, in the loaded panel: a capture's
  `--width 300` crops the default width instead of drawing a narrow panel.
- **Scenarios name their view:** each one opens the view in its `persisted.plugin.view`. A
  piece's scenarios open its own view (*Setup* until it is delivered with a view) and core's open
  *Setup*, unless the scenario persists another (`persisted: { plugin: { view: 'setup' } }`). A
  test mounts every scenario and fails when it draws a view other than the one it names.

## Development

- `npm install`. Node 22.18 or later. `tsconfig.json` extends `.orca/types`, which is ignored
  and written by `orca plugin types .`: `npm run typecheck` and `npm test` run it first (a test
  reads them), so a clean clone needs no other step (`npm run types` writes them alone, for the
  editor).
- `npm run typecheck`, `npm test` (`orca plugin types .`, then `orca plugin test .`),
  `npm run check` (`orca plugin check .`), `npm run validate` (`orca plugin validate .`) and
  `npm run manifest -- --check`: all five must exit 0 before a pull request, with their output
  in it. The hosted job `checks` (`.github/workflows/checks.yml`) runs only the last, which needs
  only Node: the other four need Orca and run on the owner's machine.
- `node --import ./scripts/resolve-ts.ts scripts/count-unconfirmed.ts <checkout folder> [<ref> |
  --no-ref]` counts, read-only, the names a checkout's problems pass gives as not confirmed,
  per code, with the files and storefronts behind them: it builds the index from the disk as
  the engine does and reads the metadata ref as the worker does by default
  (`DEFAULT_METADATA_REF`, a ref named by the second argument, or none), through the engine's
  own reader, stopped at the end, and says whether it was read. It prints numbers only, never a
  path, a name or the ref, an error included, and writes nothing: the one way to judge the
  amount on a real checkout before a change of the rule is drawn.
- `npm run docs` builds the project site **outside the repository**, in
  `orca-sfcc-tools-docs/site/` of the temporary folder (`$RUNNER_TEMP` in the workflow), and
  prints where (`scripts/build-site.ts`, `scripts/docs-paths.ts`): the home page of `pages/` and
  the API reference TypeDoc makes of `src/` (`pages/typedoc.json`), each module summed up by the
  first sentence of its `//` header (`pages/typedoc-plugin.ts`, `scripts/docs-summary.ts`), each
  source link at the commit built. TypeDoc and the TypeScript 6 it reads (7 has no compiler API)
  are a package of their own, `pages/toolchain/` (pinned, with its lockfile), installed by the
  build with `npm ci` into `orca-sfcc-tools-docs/toolchain/` of the same temporary folder, never
  into the plugin's `node_modules`: Orca counts that folder, and the plugin must stay under its
  size limit (`orca plugin inspect`). Nothing of the build lands in the repository. The
  `orca` modules are stood in for by their names (`pages/types/orca.d.ts`). `npm run docs:check`
  fails on a local path, a host not allowed, or a path or name of the machine that built it
  (its user, home folder, temporary folder, the checkout's path and the names of the folders it
  sits in, plus `CHECK_SITE_FORBIDDEN`). `.github/workflows/pages.yml` runs both on every push to
  `main` and publishes to GitHub Pages.
- `orca plugin inspect . --json` shows the access list. It is fixed: `storage:own`,
  `settings:own`, `workspace:read`, `workspace:write`, `notifications:show`. A change to it, or
  to the commands, needs the owner's approval in Orca again; a phase that needs more stops.
- **Captures:** `orca plugin shot . --scenario <name> --json` draws a scenario of
  `src/panel/checks.ts` (core's `found`, `configured`, `missing`, `invalidConfig`,
  `settings`, `settingsSuffixes`, `b2cNotFound`, `b2cSlow`, `b2cPathSaved` (an invented path, plainly a
  fixture), `settingsNotKept`, `keptWorkspace`,
  `uploadingWorkspace`, the `selector…` ones and `workerTimeout`, plus each piece's, drawn over a ready setup, each on
  the view it names) with the worker on a stand-in host, without loading the plugin, into
  `.orca/shots/`. It needs Orca's window hidden or minimized and fails otherwise: never bring
  the window forward or change what the owner sees; report the error. Take one capture at a time
  and open each PNG before it is shown or kept: a capture can come out as Orca's own sidebar or
  as the scenario before, and is then deleted and taken again. Say what
  it shows. Spanish needs Orca's own language set to Spanish: scenarios cannot set the locale.
- **Loading the plugin** (`orca plugin dev load` / `dev watch`) runs its code with its access
  list, so only the owner approves it; never pass `--approve` on their behalf. Every worktree
  holds a copy with the same id, and a folder load is keyed `local.sfcc-tools`, so Orca treats
  the copies as one development plugin: load one copy at a time. Before loading another,
  `orca plugin dev unload <the other folder>`; `orca plugin list --json` shows which folder is
  loaded.
- **Where the plugin runs from.** Day to day, from the repository's checkout: Orca reloads it
  on every file change, so the owner sees what the checkout has. Not while workers build a
  phase (`docs/plan.md`): Orca watches the whole development folder, `.claude/worktrees/`
  included, so a plugin loaded from the checkout reloads, and its worker restarts (dropping a
  debugger session, cutting a log read short and restarting `code watch`), every time an agent
  saves a file in any worktree, and several worktrees push the folder past the entries Orca
  loads (`plugin_invalid`). For that time, and for a live check of a branch, it runs from a
  clean copy outside the repository:
    1. `git archive <ref> | tar -x -C <dir>`, with `<dir>` a new, empty folder outside the
       repository (no worktrees, no `.git`);
    2. `npm install` in `<dir>`;
    3. `orca plugin dev unload` the folder loaded before, then the owner loads `<dir>`
       (`orca plugin dev load <dir>`). A folder Orca has not approved needs the owner's
       approval; never pass `--approve`.
  For the next round, extract the new ref into the same `<dir>` (empty it first, keep
  `node_modules` or run `npm install` again): Orca reloads it once. When the work ends and its
  worktrees are removed, unload the copy, delete it, and the owner loads the checkout again.
- `orca plugin inspect .` is refused in a checkout whose worktrees push the folder over its
  size limit; run it on such a clean copy (`orca plugin inspect <dir> --json`).

## Regenerating the `dw.*` index

`data/dw-api.json` is the committed `dw.*` index: classes, inheritance, constants with their
values, properties, constructors and methods with parameters and types, deprecation, and a link
per page and member. **No description of any kind**: Salesforce's terms grant no right to copy
the text, only to link to it. Descriptions are read at run time by
`src/pieces/engine/dw/describe.ts` through `b2c docs read`, kept in memory, never stored.
`src/pieces/engine/dw/index.ts` loads the file and answers the queries (pure: no Node, no Orca).

- `npm run dw-index` regenerates it, on the owner's machine only (the documentation's CDN blocks
  hosted runners after about a hundred requests). It runs `b2c docs search --list` and one
  `b2c docs read <class>` per class (about 500, four at a time, a quarter of an hour) through
  `src/core/b2c.ts` with no role: `docs` needs no instance and no credentials. Every `docs`
  command carries `--workspace all`, or `b2c` walks its working folder first (minutes in a home
  folder).
- `scripts/dw-pages.ts` parses each page's Markdown and fails, naming the class and the section,
  on any shape it does not know; `scripts/generate-dw-index.ts` then writes nothing. A failed
  read (a 403 from the CDN) stops the run. Fix the parser for the new shape, with a fixture in
  `src/pieces/engine/fixtures/dw/` that shows it, rather than loosening a check.
- The file is written whole, sorted, one member per line, so a regeneration's diff shows what
  the documentation changed. A test fails when the committed file is not in that form, and
  another when it holds anything but names, types, keys and constant values.
- Node runs the script with `--import ./scripts/resolve-ts.ts`, which lets it import the
  plugin's extensionless modules.
- `.github/workflows/check-script-api-version.yml` (once the owner approves it) reads the
  version of the public index weekly and opens an issue "Regenerate the dw.* index: <old> →
  <new>" when it differs from the file's `version`. It regenerates nothing.

## Git

The full workflow (commits, branches and pull requests) is in `.claude/rules/git-workflow.md`.

- **`gh`:** always as `GH_TOKEN=$(gh auth token --user moilolon) gh …`, command by command. gh's
  active account is the work one, which must not act on this repo; do not switch it. `git`
  already uses `moilolon` through the `includeIf` of `C:/Developer/PERSONAL/`.
