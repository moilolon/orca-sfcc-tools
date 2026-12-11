// Every check scenario of the panel: core's own, below, and each piece's, which it keeps in
// src/pieces/<piece>/scenarios.ts. src/panel/panel.check.ts hands them to Orca; they live here
// because a test cannot import a `*.check.ts` file. Nothing reads a real dw.json: no workspace is
// focused, so the real worker finds no file.
import { hostError } from 'orca/testing'
import { scenarios as debuggerScenarios } from '../pieces/debugger/scenarios'
import { scenarios as editor } from '../pieces/editor/scenarios'
import { scenarios as engine } from '../pieces/engine/scenarios'
import { scenarios as errors } from '../pieces/errors/scenarios'
import { scenarios as isml } from '../pieces/isml/scenarios'
import { scenarios as sandbox } from '../pieces/sandbox/scenarios'
import { DEFAULT_SETTINGS } from '../core/settings'
import type { CoreStatus } from '../protocol'
import { mergeScenarios, opensOwnView, READY_STATUS, type PieceScenarios } from './scenarios'
import { SECTIONS } from './sections'
import { SUFFIXES_OPEN_KEY } from './views'

const NO_INSTANCES: CoreStatus['instances'] = { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' }
const { b2cPath: _machine, ...DEFAULT_VALUES } = DEFAULT_SETTINGS
/** The settings as the worker gives them for a project with nothing kept. */
const DEFAULT_SETTINGS_STATUS: NonNullable<CoreStatus['settings']> = { values: DEFAULT_VALUES, kept: true, token: 'scenario-token', b2cPath: '' }

const CORE_SCENARIOS: PieceScenarios = {
  /** The real worker running the b2c installed on this machine. */
  found: {},
  /** A stubbed answer: b2c found; two environments ready, one incomplete, one absent. */
  configured: {
    requests: {
      'core.status': (): CoreStatus => ({
        ...READY_STATUS,
        instances: { sandbox: 'ready', development: 'ready', staging: 'incomplete', production: 'absent' }
      })
    }
  },
  /** A stubbed answer: b2c missing and no dw.json. */
  missing: {
    requests: {
      'core.status': (): CoreStatus => ({ ...READY_STATUS, b2c: { found: false, version: null, reason: 'b2c_not_found' }, config: 'missing', instances: NO_INSTANCES })
    }
  },
  /** A stubbed answer: a dw.json that is not JSON. */
  invalidConfig: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, config: 'invalid', instances: NO_INSTANCES }) }
  },
  /** A stubbed answer, everything ready: the settings as they come, the key suffixes folded away. */
  settings: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, settings: DEFAULT_SETTINGS_STATUS }) }
  },
  /** A stubbed answer: settings changed from their defaults (the service calls' logs read too), and the key suffixes unfolded. */
  settingsSuffixes: {
    persisted: { plugin: { [SUFFIXES_OPEN_KEY]: true } },
    requests: {
      'core.status': (): CoreStatus => ({
        ...READY_STATUS,
        settings: {
          ...DEFAULT_SETTINGS_STATUS,
          values: { ...DEFAULT_SETTINGS_STATUS.values, developmentSuffix: '.dev', errorsInterval: 15, errorsFilter: ['error', 'customerror', 'custom-', 'service-'] }
        }
      })
    }
  },
  /**
   * A stubbed answer: b2c is not on PATH and no path is set, so the setup view offers its field,
   * empty, as a person who set nothing sees it.
   */
  b2cNotFound: {
    requests: {
      'core.status': (): CoreStatus => ({ ...READY_STATUS, b2c: { found: false, version: null, reason: 'b2c_not_found' }, settings: DEFAULT_SETTINGS_STATUS })
    }
  },
  /**
   * A stubbed answer: b2c is installed but did not print its version in time and none was read
   * before: slow to answer, with a way to check again, and no field for its path.
   */
  b2cSlow: {
    requests: {
      'core.status': (): CoreStatus => ({ ...READY_STATUS, b2c: { found: false, version: null, reason: 'b2c_timeout' }, settings: DEFAULT_SETTINGS_STATUS })
    }
  },
  /** A stubbed answer: b2c found through a path the person saved, an invented one, shown in its field. */
  b2cPathSaved: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, settings: { ...DEFAULT_SETTINGS_STATUS, b2cPath: '~/invented-fixture/b2c' } }) }
  },
  /** A stubbed answer: the workspace worked on has neither a project nor a dw.json: nothing is kept. */
  settingsNotKept: {
    requests: {
      'core.status': (): CoreStatus => ({ ...READY_STATUS, config: 'missing', instances: NO_INSTANCES, settings: { ...DEFAULT_SETTINGS_STATUS, kept: false } })
    }
  },
  /**
   * A stubbed answer: the focus is on a workspace with no dw.json, so the plugin stays on the last
   * one that had one, and says so.
   */
  keptWorkspace: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, workspace: { name: 'garden-shop-checkout-fix', reason: 'kept' } }) }
  },
  /** A stubbed answer: the uploading workspace, with a name too long for the row. */
  uploadingWorkspace: {
    requests: {
      'core.status': (): CoreStatus => ({ ...READY_STATUS, workspace: { name: 'garden-shop-feature-a-very-long-branch-name-for-the-row', reason: 'uploading' } })
    }
  },
  /** A stubbed answer: the file lists two other sandboxes under `configs`; its plain keys are used. */
  selectorPlainKeys: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, sandbox: { names: ['alpha', 'beta'], chosen: null } }) }
  },
  /** A stubbed answer: the file names its plain keys' sandbox `garden`, which is the one used. */
  selectorPlainNamed: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, sandbox: { names: ['alpha', 'beta'], chosen: null, plain: 'garden' } }) }
  },
  /** A stubbed answer: the entry `beta` of `configs` is the sandbox. */
  selectorEntry: {
    requests: { 'core.status': (): CoreStatus => ({ ...READY_STATUS, sandbox: { names: ['alpha', 'beta'], chosen: 'beta' } }) }
  },
  /** A stubbed answer: the entry chosen, `gamma`, is no longer listed, so the sandbox has none. */
  selectorNotListed: {
    requests: {
      'core.status': (): CoreStatus => ({
        ...READY_STATUS,
        instances: { ...READY_STATUS.instances, sandbox: 'incomplete' },
        sandbox: { names: ['alpha', 'beta'], chosen: 'gamma' }
      })
    }
  },
  /** The worker does not answer in time: the setup view's error state, with its retry. */
  workerTimeout: {
    requests: {
      'core.status': (): CoreStatus => {
        throw hostError('timeout')
      }
    }
  }
}

export const CHECKS = mergeScenarios(CORE_SCENARIOS, [
  { id: 'isml', scenarios: isml, opensOwnView: opensOwnView(SECTIONS, 'isml') },
  { id: 'sandbox', scenarios: sandbox, opensOwnView: opensOwnView(SECTIONS, 'sandbox') },
  { id: 'errors', scenarios: errors, opensOwnView: opensOwnView(SECTIONS, 'errors') },
  { id: 'debugger', scenarios: debuggerScenarios, opensOwnView: opensOwnView(SECTIONS, 'debugger') },
  { id: 'engine', scenarios: engine, opensOwnView: opensOwnView(SECTIONS, 'engine') },
  { id: 'editor', scenarios: editor, opensOwnView: opensOwnView(SECTIONS, 'editor') }
])
