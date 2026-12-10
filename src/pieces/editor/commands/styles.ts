// The editing commands' stylesheet, apart from the editor's own (../styles.ts): the find bar and
// the ranges the commands draw behind the text (find's matches and the current one, the
// occurrences of the word at the caret, the matching bracket and tag). Chrome from Orca's theme
// variables (`--orca-*`); the controls' shapes drawn with borders, never with text characters.
//
// The text is read over at most two tints, whatever is drawn together, so every syntax colour of
// both schemes (SYNTAX_COLOURS of ../styles.ts) keeps 3:1 or more over any of them (styles.test.ts):
// the halted line's faint tint (../styles.ts), and over it either the selection's or one range's.
// The layers lie background, halted line, selection, ranges, text (../surface/view.ts), and:
// - a range where the selection covers it is drawn as its frame alone (`ed-range-selected`, the
//   view splits its box at the selection's edges), never as a tint over the selection's;
// - the matching bracket and tag are frames only, so they add no tint over a find match or over
//   the occurrence their tag's name is;
// - no occurrence is drawn while the bar shows matches (dom.ts), so find's and an occurrence's
//   tints never meet.
// The current match, always the selection, has no tint of its own but a 2px frame in find's
// colour; the other matches are a tint with no frame, so the current one is told at a glance, but
// on the halted line or a caller's (`ed-range-highlighted`, whose faint tint and frame a match's
// tint alone does not stand out from) and where the selection covers them, where each has a 1px
// frame. Each frame keeps 3:1 or more against what can lie behind it.

export const COMMAND_STYLES = `
:root { --ed-find: rgba(234, 92, 0, 0.14); --ed-find-border: #b34700; --ed-occurrence: rgba(87, 96, 106, 0.14); --ed-occurrence-border: #57606a; --ed-bracket-border: #6e7781; }
html.dark { --ed-find: rgba(234, 92, 0, 0.16); --ed-find-border: #ff8c32; --ed-occurrence: rgba(139, 148, 158, 0.14); --ed-occurrence-border: #8b949e; --ed-bracket-border: #8b949e; }
.ed-ranges { position: absolute; left: 0; top: 0; height: 0; pointer-events: none; }
.ed-range { position: absolute; left: 0; top: 0; height: var(--ed-line); box-sizing: border-box; border-radius: 2px; }
.ed-range-find { background: var(--ed-find); }
.ed-range-find-current { background: none; border: 2px solid var(--ed-find-border); }
.ed-range-occurrence { background: var(--ed-occurrence); }
.ed-range-bracket, .ed-range-tag { background: none; border: 1px solid var(--ed-bracket-border); }
.ed-range-selected { background: none; }
.ed-range-occurrence.ed-range-selected { border: 1px solid var(--ed-occurrence-border); }
.ed-range-find.ed-range-highlighted, .ed-range-find.ed-range-selected { border: 1px solid var(--ed-find-border); }

.ed-findbar { position: absolute; top: 0; right: 18px; z-index: 9; box-sizing: border-box; max-width: calc(100% - 24px); width: 460px; padding: 4px 6px; display: flex; flex-direction: column; gap: 4px;
  font: 12px/1.4 var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-popover-foreground, var(--orca-foreground, #1f2328));
  background: var(--orca-popover, var(--orca-background, #fff)); border: 1px solid var(--orca-border, #d1d9e0); border-top: 0;
  border-radius: 0 0 calc(var(--orca-radius, 6px) - 2px) calc(var(--orca-radius, 6px) - 2px); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16); }
.ed-findbar[hidden], .ed-findbar [hidden] { display: none; }
.ed-fb-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
.ed-fb-row.ed-fb-indent { padding-left: 24px; }
.ed-fb-input { flex: 1 1 120px; min-width: 60px; height: 22px; box-sizing: border-box; padding: 0 6px; font: 12px var(--ed-font, var(--orca-font-mono, ui-monospace, monospace));
  color: var(--orca-foreground, #1f2328); background: var(--orca-background, #fff); border: 1px solid var(--orca-input, #d1d9e0); border-radius: calc(var(--orca-radius, 6px) - 3px); outline: none; }
.ed-fb-input:focus { border-color: var(--orca-ring, #0969da); }
.ed-fb-input[aria-invalid="true"] { border-color: var(--ed-error, #d1242f); }
.ed-fb-count { flex: none; min-width: 64px; padding: 0 4px; color: var(--orca-muted-foreground, #59636e); white-space: nowrap; }
.ed-fb-count.ed-fb-none { color: var(--ed-error, #d1242f); }
.ed-fb-button { position: relative; flex: none; height: 22px; min-width: 22px; box-sizing: border-box; padding: 0 6px; font: inherit; color: inherit; background: none;
  border: 1px solid transparent; border-radius: calc(var(--orca-radius, 6px) - 3px); cursor: pointer; white-space: nowrap; }
.ed-fb-button:hover:not(:disabled) { background: var(--orca-accent, #eef1f4); color: var(--orca-accent-foreground, inherit); }
.ed-fb-button:focus-visible { outline: 2px solid var(--orca-ring, #0969da); outline-offset: 0; }
.ed-fb-button:disabled { opacity: 0.45; cursor: default; }
.ed-fb-button[aria-pressed="true"] { border-color: var(--orca-ring, #0969da); background: color-mix(in srgb, var(--orca-primary, #0969da) 14%, transparent); }
.ed-fb-option { font-family: var(--ed-font, ui-monospace, monospace); padding: 0 4px; }
.ed-fb-word { text-decoration: underline; text-underline-offset: 2px; }
.ed-fb-icon { width: 22px; padding: 0; }
.ed-fb-icon::before, .ed-fb-icon::after { content: ''; position: absolute; left: 50%; top: 50%; box-sizing: border-box; }
.ed-fb-up::before, .ed-fb-down::before, .ed-fb-expand::before { width: 7px; height: 7px; border-left: 1.5px solid currentColor; border-top: 1.5px solid currentColor; }
.ed-fb-up::before { transform: translate(-50%, -25%) rotate(45deg); }
.ed-fb-down::before { transform: translate(-50%, -75%) rotate(225deg); }
.ed-fb-expand::before { transform: translate(-75%, -50%) rotate(135deg); }
.ed-fb-expand[aria-expanded="true"]::before { transform: translate(-50%, -75%) rotate(225deg); }
.ed-fb-close::before, .ed-fb-close::after { width: 11px; height: 0; border-top: 1.5px solid currentColor; }
.ed-fb-close::before { transform: translate(-50%, -50%) rotate(45deg); }
.ed-fb-close::after { transform: translate(-50%, -50%) rotate(-45deg); }
.ed-fb-note { padding: 2px 4px 0 28px; color: var(--ed-error, #d1242f); overflow-wrap: anywhere; }
.ed-fb-message { flex: none; color: var(--ed-error, #d1242f); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
`
