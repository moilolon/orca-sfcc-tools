// The panel <-> worker contract, declared once: src/panel/panel.tsx and src/worker/worker.ts both
// read it. Core declares its own requests here; each piece declares its own in
// src/pieces/<piece>/protocol.ts, prefixed with the piece id (`sandbox.status`, `errors.list`).
import type { ConfigState, Role, RoleState } from './core/instances'
import type { ActiveReason, PieceId } from './core/piece'
import './pieces/sandbox/protocol'
import './pieces/errors/protocol'
import './pieces/debugger/protocol'
import './pieces/engine/protocol'
import './pieces/editor/protocol'

/** What the panel shows of the setup. Never a host, a path or a credential. */
export type CoreStatus = {
  /**
   * `found` once `b2c --version` printed a version. Otherwise `reason` says why, as a code the
   * panel words: `b2c_not_found`, `b2c_failed`, `b2c_timeout` or `no_version`.
   */
  b2c: { found: boolean; version: string | null; reason?: string }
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
  sandbox?: { names: string[]; chosen: string | null; file?: string | null }
}

declare module 'orca' {
  interface PluginRequests {
    /**
     * The setup: whether b2c starts and its version, the state of dw.json and of each role, the
     * pieces. `locale` is the panel's language, kept so the worker words notifications alike.
     */
    'core.status': { input: { locale?: string }; output: CoreStatus }
    /**
     * Chooses the sandbox of the workspace's dw.json: a name its `configs` lists, or null for its
     * plain keys. Answers the setup after it. Refused, with nothing chosen, for any other name
     * (`refused: 'sandbox_not_found'`) and when `file`, the token `core.status` gave with the
     * names, is not the token of the file the choice would apply to now
     * (`refused: 'sandbox_file_changed'`): answered with the setup as it is, never thrown, since
     * Orca passes only its own error codes to a panel.
     */
    'core.chooseSandbox': { input: { name: string | null; file: string }; output: CoreStatus & { refused?: 'sandbox_file_changed' | 'sandbox_not_found' } }
  }
  interface PluginPanelEvents {
    /** A setting changed: the panel asks for `core.status` again. */
    'core.changed': { key: string }
  }
}
