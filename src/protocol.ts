// The panel <-> worker contract, declared once: src/panel/panel.tsx and src/worker/worker.ts both
// read it. Core declares its own requests here; each piece declares its own in
// src/pieces/<piece>/protocol.ts, prefixed with the piece id (`sandbox.status`, `errors.list`).
import type { B2cVersionState } from './core/b2c-version'
import type { ConfigState, Role, RoleState } from './core/instances'
import type { ActiveReason, PieceId } from './core/piece'
import type { ProjectValues } from './core/settings'
import './pieces/sandbox/protocol'
import './pieces/errors/protocol'
import './pieces/debugger/protocol'
import './pieces/engine/protocol'
import './pieces/editor/protocol'

/** What the panel shows of the setup. Never a host, a path or a credential. */
export type CoreStatus = {
  /**
   * `found` once `b2c --version` printed a version (src/core/b2c-version.ts: read once per b2c, and
   * kept while that b2c does not answer in time). Otherwise `reason` says why, as a code the panel
   * words: `b2c_not_found` (no executable), `b2c_failed`, `no_version`, or `b2c_timeout`, b2c slow
   * to answer, never said as missing; or `checking`, with no reason: a first read still runs, and
   * `core.changed` comes when it ends.
   */
  b2c: B2cVersionState
  /** The dw.json file itself: read, not found for the workspace, or not a JSON object. */
  config: ConfigState
  /**
   * Each environment: `ready` (a host and credentials b2c can use), `incomplete` (a host only)
   * or `absent`.
   */
  instances: Record<Role, RoleState>
  pieces: PieceId[]
  /**
   * The workspace the plugin works on, by its name, and why (`Workspaces.active()`): it uploads,
   * it is focused, or it is kept from before. Null when there is none; absent from a stand-in.
   */
  workspace?: { name: string; reason: ActiveReason } | null
  /**
   * The sandboxes the file lists under `configs`, by name (the one value of dw.json shown), and the
   * one the sandbox role reads: null for the file's plain keys. `chosen` may be a name the file no
   * longer lists. Absent from a stand-in: the plain keys, and no other.
   */
  sandbox?: { names: string[]; chosen: string | null; file?: string | null; plain?: string | null }
  /**
   * The plugin's own settings (src/core/settings.ts): the values of the project the plugin works on;
   * whether they are kept (false: the workspace has neither a project nor a dw.json, or there is
   * none, so they are the defaults and cannot be set); and the b2c path set for this machine, with
   * the home folder as `~`, empty when none is. Nothing of dw.json. Absent from a stand-in.
   */
  settings?: {
    values: ProjectValues
    kept: boolean
    /**
     * The token of the scope the values came from (a salted hash, never the scope), which a write
     * carries back; null when nothing of the project can be set now.
     */
    token?: string | null
    /** True when the project could not be told now and never was: the values are the defaults, unread. */
    unknown?: boolean
    /**
     * True when the project cannot be told now but was before: the values are the last ones told,
     * and nothing can be set until Orca says again.
     */
    stale?: boolean
    /**
     * The b2c path set for this machine, with the home folder as `~`; empty when none is. The one
     * path the panel shows: the one the person typed.
     */
    b2cPath: string
  }
}

declare module 'orca' {
  interface PluginRequests {
    /**
     * The setup: whether b2c starts and its version, the state of dw.json and of each role, the
     * pieces. `locale` is the panel's language, kept so the worker words notifications alike.
     * `recheck` reads b2c's version again (the setup's refresh); left out, a version read is reused.
     */
    'core.status': { input: { locale?: string; recheck?: boolean }; output: CoreStatus }
    /**
     * Chooses the sandbox of the workspace's dw.json: a name its `configs` lists, or null for its
     * plain keys. Answers the setup after it. Refused, with nothing chosen, for any other name
     * (`sandbox_not_found`) and when `file`, the token `core.status` gave with the names, is not the
     * token of the file the choice would apply to now (`sandbox_file_changed`), as every refusal
     * of the plugin is: carried to the caller by src/core/refusal.ts.
     */
    'core.chooseSandbox': { input: { name: string | null; file: string }; output: CoreStatus }
    /**
     * Sets one setting, of the project the plugin works on (`b2cPath`: of this machine, where a
     * leading `~` is the home folder). Answers the setup after it. Refused, with nothing kept, when
     * the value is not one the setting takes (`suffix_invalid`, `ref_invalid`, `interval_invalid`,
     * `log_files_invalid`, `b2c_path_invalid`, `setting_invalid`), the key is none
     * (`setting_unknown`, which a code version's prefix or ticket keys now are), there is nowhere to keep it (`settings_no_project`), the project
     * cannot be told now (`settings_unavailable`), or `token`, the one `core.status` gave with the
     * values, is not the token of the scope it would be kept under (`settings_scope_changed`). A
     * project's value must carry its token; the machine's b2c path needs none.
     */
    'core.setSetting': { input: { key: string; value: string | number | boolean | string[]; token?: string }; output: CoreStatus }
  }
  interface PluginPanelEvents {
    /**
     * A setting changed, the workspace worked on, or what is known of b2c (`b2c`): the panel asks
     * for `core.status` again.
     */
    'core.changed': { key: string }
  }
}
