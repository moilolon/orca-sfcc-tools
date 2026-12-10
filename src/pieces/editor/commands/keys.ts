// The keys of the editing commands, read inside the editor frame (no manifest keybinding, so no new
// approval). Spike S13 typed each on a Spanish layout in an isolated editor frame: all seven reach
// it, the frame keeps the focus after each, and none is AltGr text (Ctrl+Alt) or one of Orca's
// shortcuts in the frame (Orca binds Ctrl+F and Ctrl+H for its own editor only). Ctrl+P and Ctrl+K
// are Orca's and never reach a frame, so neither is used. Pure: a key is described, not a DOM event.

/** A key as the frame's keydown event gives it. */
export type CommandPress = { key: string; code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean }

/** What a key asks of the commands. */
export type EditorCommand = 'find' | 'replace' | 'gotoLine' | 'toggleComment' | 'moveUp' | 'moveDown' | 'duplicateDown'

/** The shortcuts, as a person reads them (the bar's tooltips, the pull request). Mod is Ctrl, Cmd on a Mac. */
export const COMMAND_SHORTCUTS: Readonly<Record<EditorCommand, string>> = {
  find: 'Mod+F',
  replace: 'Mod+H',
  gotoLine: 'Mod+G',
  toggleComment: 'Mod+/',
  moveUp: 'Alt+Up',
  moveDown: 'Alt+Down',
  duplicateDown: 'Shift+Alt+Down'
}

/** The command a key runs, or null for a key left to the surface and Orca. */
export function commandKey(press: CommandPress, isMac: boolean): EditorCommand | null {
  const mod = isMac ? press.meta : press.ctrl
  const other = isMac ? press.ctrl : press.meta
  if (mod && !other && !press.alt) {
    const key = press.key.toLowerCase()
    if (!press.shift && key === 'f') return 'find'
    if (!press.shift && key === 'h') return 'replace'
    if (!press.shift && key === 'g') return 'gotoLine'
    // A Spanish layout gives `/` on Shift+7: it arrives as key "/", code Digit7, with Ctrl+Shift.
    if (press.key === '/' || press.code === 'NumpadDivide') return 'toggleComment'
    return null
  }
  if (press.alt && !press.ctrl && !press.meta) {
    if (press.key === 'ArrowUp' && !press.shift) return 'moveUp'
    if (press.key === 'ArrowDown') return press.shift ? 'duplicateDown' : 'moveDown'
  }
  return null
}
