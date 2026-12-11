// The editor frame's stylesheet. Chrome comes from Orca's theme variables (`--orca-*`, updated in
// place on a theme change, with `light` or `dark` on <html>); the syntax colours are the editor's
// own, one set per scheme (`SYNTAX_COLOURS`); the font, size, weight and line height come from
// Orca's editor typography (`--ed-*`, set by the view). Folding (11.3) draws a chevron in the
// gutter and a sign after a folded line with borders and gradients, never with text characters.
import { CLASSES, type TokenClass } from './highlight/tokens'

/**
 * The colour of each class of the highlighter, per scheme: those Orca's own editor gives the same
 * token with its default colours (Monaco's `vs` for the light scheme, `vs-dark` for the dark one),
 * as spike S12 found them; a frame cannot read them (docs/plan.md, S12). Plain text is Orca's
 * foreground, the one token colour that follows Orca's theme. A class Monaco has no counterpart
 * for takes the nearest one's: `literal` a keyword's, `istag` a tag's (in bold), `expr` (`${ }`,
 * `{0}`) a script's delimiter, `escape` a string's, `meta` a metatag's. A person whose Orca takes
 * the editor's colours from the terminal sees other colours there.
 */
export const SYNTAX_COLOURS: { readonly light: Readonly<Record<TokenClass, string>>; readonly dark: Readonly<Record<TokenClass, string>> } = {
  light: {
    plain: 'var(--orca-foreground, #000000)',
    comment: '#008000',
    string: '#a31515',
    keyword: '#0000ff',
    literal: '#0000ff',
    number: '#098658',
    punct: '#000000',
    regex: '#800000',
    tag: '#800000',
    istag: '#800000',
    attr: '#ff0000',
    expr: '#000000',
    key: '#863b00',
    escape: '#a31515',
    meta: '#808080',
    type: '#008080',
    value: '#0000ff',
    'html-delim': '#383838',
    'xml-delim': '#0000ff'
  },
  dark: {
    plain: 'var(--orca-foreground, #d4d4d4)',
    comment: '#608b4e',
    string: '#ce9178',
    keyword: '#569cd6',
    literal: '#569cd6',
    number: '#b5cea8',
    punct: '#dcdcdc',
    regex: '#b46695',
    tag: '#569cd6',
    istag: '#569cd6',
    attr: '#9cdcfe',
    expr: '#dcdcdc',
    key: '#9cdcfe',
    escape: '#ce9178',
    meta: '#569cd6',
    type: '#3dc9b0',
    value: '#ce9178',
    'html-delim': '#808080',
    'xml-delim': '#808080'
  }
}

/** Each class's colour as a variable of the scheme's block. */
const colourVariables = (scheme: 'light' | 'dark'): string => CLASSES.map((cls) => `--t-${cls}: ${SYNTAX_COLOURS[scheme][cls]};`).join(' ')

/** Each class coloured by its variable; an ISML tag in bold, nothing in italics. */
const tokenRules = CLASSES.map((cls) => `.t-${cls} { color: var(--t-${cls});${cls === 'istag' ? ' font-weight: 600;' : ''} }`).join(' ')

export const STYLES = `
:root {
  ${colourVariables('light')}
  --ed-mark-breakpoint: #d1242f; --ed-stopped: #bf8700;
  --ed-error: #d1242f; --ed-warning: #bf8700; --ed-info: #0969da; --ed-unconfirmed: #6e7781;
  --ed-stopped-fill: 4%; --ed-caller-fill: 2%; --ed-selection-fill: 12%; --ed-selection-fill-focused: 16%;
}
html.dark {
  ${colourVariables('dark')}
  --ed-mark-breakpoint: #f85149; --ed-stopped: #d29922;
  --ed-error: #f85149; --ed-warning: #d29922; --ed-info: #58a6ff; --ed-unconfirmed: #8b949e;
  --ed-stopped-fill: 5%; --ed-caller-fill: 3%; --ed-selection-fill: 20%; --ed-selection-fill-focused: 26%;
}
html, body { margin: 0; height: 100%; overflow: hidden; background: var(--orca-background, #fff); color: var(--orca-foreground, #1f2328); }
#app { position: absolute; inset: 0; display: flex; flex-direction: column; }
#surface { position: relative; flex: 1; min-height: 0; }

.ed-notice { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 4px 10px; font: 12px/1.4 var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-muted-foreground, #59636e); background: var(--orca-muted, #f6f8fa); border-bottom: 1px solid var(--orca-border, #d1d9e0); }
.ed-notice[hidden] { display: none; }
.ed-notice .ed-notice-text { flex: 1 1 220px; min-width: 0; }
.ed-notice .ed-notice-icon { flex: none; width: 14px; height: 14px; }
.ed-notice select, .ed-notice button { font: inherit; color: var(--orca-foreground, #1f2328); background: var(--orca-background, #fff); border: 1px solid var(--orca-input, #d1d9e0); border-radius: calc(var(--orca-radius, 6px) - 2px); padding: 1px 6px; }
.ed-notice select { max-width: 100%; min-width: 0; flex: 1 1 200px; font-family: var(--orca-font-mono, ui-monospace, monospace); }
.ed-notice button { cursor: pointer; }
.ed-notice button:hover { background: var(--orca-accent, #eef1f4); color: var(--orca-accent-foreground, #1f2328); }
.ed-notice button:focus-visible, .ed-notice select:focus-visible { outline: 2px solid var(--orca-ring, #0969da); outline-offset: 1px; }

.ed { --ed-font: var(--orca-font-mono, ui-monospace, monospace); --ed-size: 13px; --ed-line: 20px; --ed-weight: normal; --ed-ligatures: normal;
  font-family: var(--ed-font); font-size: var(--ed-size); font-weight: var(--ed-weight); line-height: var(--ed-line); font-variant-ligatures: var(--ed-ligatures); }
.ed-scroller { position: absolute; inset: 0; overflow: auto; }
.ed-inner { position: relative; min-width: 100%; }
.ed-gutter { position: sticky; left: 0; top: 0; width: var(--ed-gutter); height: 100%; z-index: 3; background: var(--orca-background, #fff); color: var(--orca-muted-foreground, #8c959f); user-select: none; cursor: default; }
.ed-gutter-lines { position: absolute; left: 0; right: 0; top: 0; will-change: transform; }
.ed-gutter-line { position: relative; height: var(--ed-line); padding-right: 26px; text-align: right; font-size: 0.92em; }
.ed-gutter-line.ed-current { color: var(--orca-foreground, #1f2328); }
.ed-mark { position: absolute; left: 4px; top: 50%; width: 10px; height: 10px; margin-top: -5px; border-radius: 50%; box-sizing: border-box; }
.ed-gutter-marks .ed-mark { cursor: pointer; }
.ed-gutter-marks .ed-gutter-line:hover .ed-mark:not(.ed-mark-bp):not(.ed-mark-bp-unverified):not(.ed-mark-bp-idle):not(.ed-mark-bp-pending) { border: 1.5px solid var(--ed-mark-breakpoint); opacity: 0.35; }
/* A breakpoint: a disc when the session verified it, a ring when it did not, a ring with a dot with no session, a dashed ring until the file is saved. */
.ed-mark-bp { background: var(--ed-mark-breakpoint); }
.ed-mark-bp-unverified { border: 1.5px solid var(--ed-mark-breakpoint); }
.ed-mark-bp-idle { border: 1.5px solid var(--ed-mark-breakpoint); background: radial-gradient(circle, var(--ed-mark-breakpoint) 0 1.8px, transparent 2.3px); }
.ed-mark-bp-pending { border: 1.5px dashed var(--ed-mark-breakpoint); }
/* Where a thread is halted: a solid arrow on the line it stopped at, a chevron on a caller's. */
.ed-mark-stopped::after { content: ''; position: absolute; left: 1px; top: -1px; width: 0; height: 0; border-left: 9px solid var(--ed-stopped); border-top: 6px solid transparent; border-bottom: 6px solid transparent; }
.ed-mark-caller::after { content: ''; position: absolute; left: 0; top: 2px; width: 5px; height: 5px; border-top: 2px solid var(--ed-stopped); border-right: 2px solid var(--ed-stopped); transform: rotate(45deg); }
/* Folding: a chevron after the number of a line that opens a range, pointing down while it is open (shown when the pointer is over the gutter) and right once folded (always shown). */
.ed-fold { position: absolute; right: 6px; top: 50%; width: 12px; height: 12px; margin-top: -6px; cursor: pointer; opacity: 0; transition: opacity 0.1s; }
.ed-gutter:hover .ed-fold, .ed-fold-closed { opacity: 1; }
.ed-fold::before { content: ''; position: absolute; left: 50%; top: 50%; width: 5px; height: 5px; box-sizing: border-box; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translate(-50%, -75%) rotate(45deg); }
.ed-fold-closed::before { transform: translate(-75%, -50%) rotate(-45deg); }
.ed-fold:hover { color: var(--orca-foreground, #1f2328); }
/* After a folded line: a sign that lines are hidden there (three dots in a pill), a click unfolds them. */
.ed-folds { position: absolute; left: 0; top: 0; height: 0; pointer-events: none; }
.ed-fold-sign { position: absolute; left: 0; top: 0; height: var(--ed-line); box-sizing: border-box; padding: 0 3px; border-radius: 4px; pointer-events: auto; cursor: pointer;
  background: radial-gradient(circle, var(--orca-muted-foreground, #59636e) 0 1.2px, transparent 1.7px) center / 6px 6px repeat-x content-box, color-mix(in srgb, var(--orca-foreground, #1f2328) 9%, transparent); }
.ed-fold-sign:hover { background-color: color-mix(in srgb, var(--orca-foreground, #1f2328) 16%, transparent); }
.ed-highlight { position: absolute; left: 0; right: 0; top: 0; height: 0; pointer-events: none; }
/* The halted line: framed, with a faint tint, so the selection's or a range's tint over it leaves the text its contrast (commands/styles.ts); a caller's line, the bar and a fainter tint. */
.ed-highlight-line { position: absolute; left: -6px; right: 0; top: 0; height: var(--ed-line); box-sizing: border-box; background: color-mix(in srgb, var(--ed-stopped) var(--ed-stopped-fill), transparent); box-shadow: inset 2px 0 0 var(--ed-stopped), inset 0 1px 0 var(--ed-stopped), inset 0 -1px 0 var(--ed-stopped); }
.ed-highlight-caller { background: color-mix(in srgb, var(--ed-stopped) var(--ed-caller-fill), transparent); box-shadow: inset 2px 0 0 var(--ed-stopped); }
.ed-highlight-label { position: absolute; top: 0; padding: 0 6px; white-space: nowrap; font: 11px/var(--ed-line) var(--orca-font-sans, system-ui, sans-serif); color: var(--orca-muted-foreground, #59636e); }
.ed-text { position: absolute; top: 0; bottom: 0; left: calc(var(--ed-gutter) + 6px); right: 0; cursor: text; white-space: pre; tab-size: 4; }
.ed-lines { position: absolute; left: 0; top: 0; will-change: transform; }
.ed-line { height: var(--ed-line); }
/* The selection's tint keeps every syntax colour at 3:1 or more with Orca's fallback primary (commands/styles.test.ts); Orca's own is looked at in the loaded editor. */
.ed-selection > div { position: absolute; left: 0; top: 0; height: var(--ed-line); background: color-mix(in srgb, var(--orca-primary, #0969da) var(--ed-selection-fill), transparent); }
.ed-focused .ed-selection > div { background: color-mix(in srgb, var(--orca-primary, #0969da) var(--ed-selection-fill-focused), transparent); }
.ed-underlines > div { position: absolute; left: 0; top: 0; height: var(--ed-line); pointer-events: none; background-repeat: repeat-x; background-position: left bottom; background-size: 6px 3px; }
.ed-underline.ed-error { background-image: linear-gradient(135deg, transparent 33%, var(--ed-error) 33% 66%, transparent 66%); }
.ed-underline.ed-warning { background-image: linear-gradient(135deg, transparent 33%, var(--ed-warning) 33% 66%, transparent 66%); }
.ed-underline.ed-info { background-image: linear-gradient(135deg, transparent 33%, var(--ed-info) 33% 66%, transparent 66%); }
/* A name that cannot be confirmed (phase 14): a row of dots in a muted colour, told from the others' waves by its shape too. */
.ed-underline.ed-unconfirmed { background-image: radial-gradient(circle, var(--ed-unconfirmed) 0.9px, transparent 1.1px); background-size: 4px 2px; }
.ed-composition > div { position: absolute; left: 0; top: 0; height: var(--ed-line); border-bottom: 1px solid currentColor; box-sizing: border-box; pointer-events: none; }
.ed-caret { position: absolute; left: 0; top: 0; width: 2px; height: var(--ed-line); background: var(--orca-foreground, #1f2328); opacity: 0; pointer-events: none; }
.ed-focused .ed-caret { opacity: 1; }
.ed-focused .ed-caret.ed-blink { animation: ed-blink 1.06s steps(1) 0.5s infinite; }
@keyframes ed-blink { 50% { opacity: 0; } }
.ed-input { position: absolute; left: 0; top: 0; width: 1px; height: var(--ed-line); padding: 0; border: 0; margin: 0; outline: none; resize: none; overflow: hidden; opacity: 0; font: inherit; white-space: pre; z-index: -1; }
.ed-probe { position: absolute; visibility: hidden; white-space: pre; }
.ed-popups { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 10; font-family: var(--orca-font-sans, system-ui, sans-serif); }
${tokenRules}
`
