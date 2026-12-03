<div align="center">

# <img src="assets/icon.png" alt="" width="40" align="absmiddle"> SFCC Tools for Orca

**Orca plugin for Salesforce Commerce Cloud work: cartridge upload, sandbox errors, a debugger and an editor that knows SFRA.**

[![Orca plugin](https://img.shields.io/badge/Orca-plugin-D9466B?style=for-the-badge)](https://github.com/stablyai/orca)
[![No build](https://img.shields.io/badge/TypeScript-no%20build-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](#-how-it-works)
[![Salesforce Commerce Cloud](https://img.shields.io/badge/Salesforce-Commerce%20Cloud-00A1E0?style=for-the-badge)](https://developer.salesforce.com/docs/commerce/b2c-commerce/overview)

<img src="assets/cover.png" alt="The plugin name beside a panel with the sandbox status, the upload of each cartridge, the new errors of the log and a line of ISML" width="820">

</div>

---

## ✨ What this is

What it takes to work on a Salesforce Commerce Cloud project from
[Orca](https://github.com/stablyai/orca), in one plugin. An **SFCC** panel holds a view per
piece, a line with whether each environment of the workspace's `dw.json` is ready, and a setup
view that says what is missing and how to fix it.

| | Piece | What it does |
|---|---|---|
| 🧩 | **ISML** | Colours `.isml` templates in Orca's own Source view: HTML, `<is…>` tags, `${…}` expressions, `<isscript>` and both kinds of comment |
| ⬆️ | **Upload** | Deploys the workspace you pick to a code version of its own, named after the ticket its branch or name holds (`ABC-1234`), else `ws-` and its name; activates it and uploads every change after that; removing the workspace deletes its version |
| 🚦 | **Sandbox** | Started, stopped or busy, with start and stop, and which workspace uploads to which code version, in the status bar |
| 🪵 | **Errors** | The new errors of each environment's log, one row per error however often it repeats, until marked as seen; each with its detail, its stack trace and a breakpoint on any of its frames; the sandbox's count in the status bar |
| 🐞 | **Debugger** | Breakpoints on the sandbox, set by clicking a line of a script, and the threads, call stack and variables of a request halted on one, with continue and step |
| 🔎 | **Problems** | Reads the workspace's cartridges and lists what would fail: custom attributes and site preferences the metadata lacks, templates and resource keys missing on a storefront, SFRA route chains the platform refuses, broken form definitions and `steptypes.json`; each opens at its line, and a save or an agent's edit that adds some is notified, never with what |
| ✏️ | **Editor** | An editor of its own for templates, scripts, bundles and site XML: opens `.isml` by default and the rest from the view toggle or `Alt+Shift+E`; every file the plugin opens goes to it. It completes tags, `dw.*` members, templates, resource keys and modules, explains what the pointer rests on, underlines the problems of the file as you type, and goes to a definition (`F12`) or the references (`Shift+F12`) on each storefront. In a script, breakpoints in the margin (a click or `F9`), the line where a request is halted, and the value of a name under the pointer while it is, above what the editor says of it |

---

## 🧭 How it works

- **On the official CLI.** Upload, logs, the sandbox, debugging and the `dw.*` documentation go
  through `b2c`, Salesforce's CLI. The plugin ships no binaries of its own.
- **Four environments.** The sandbox reads the plain keys of `dw.json`, or one of the other
  sandboxes it lists under `configs`, chosen in the setup view; development, staging
  and production read the same keys with a suffix (`-dev`, `-stg`, `-prd`, set in the setup view).
  Only the sandbox can be uploaded to, started, stopped or debugged; the other three are read
  for their logs only.
- **One workspace uploads.** With several worktrees and one sandbox, the workspace that
  uploads is picked by hand; switching tabs never changes what the sandbox runs.
- **The analysis reads your checkout.** Completion, hover, navigation and the problems read the
  workspace's cartridges on this machine and, when the checkout has no site archive, a git ref
  of your metadata; only the `dw.*` descriptions are read through `b2c`.
- **No build.** Orca loads the `.ts` and `.tsx` files as written.

### 🔐 Credentials

- They are read only from `dw.json`: the workspace's, or its main checkout's when a worktree has
  none. Nothing is typed into the plugin and nothing is read from Orca's settings.
- They reach `b2c` only in the environment of the process the plugin starts, never as its
  arguments.
- They are never stored, logged or shown: whatever the panel shows of `b2c`'s output has every
  value of `dw.json` masked first.
- `b2c` only runs the commands each environment needs: the sandbox uploads, starts, stops,
  debugs and reads logs; development, staging and production read logs and nothing else.

---

## ⚙️ What it needs

- **Orca 1.4.259 or later**, the desktop app (the editor runs in its isolated frame).
- **`b2c`**, Salesforce's CLI ([`@salesforce/b2c-cli`](https://www.npmjs.com/package/@salesforce/b2c-cli)),
  on `PATH`; when it is somewhere else, its path is set in the setup view, for this machine.
- **A `dw.json`** in the workspace, or in its main checkout, with the sandbox's plain keys:
  `hostname`, and `client-id` and `client-secret` (or, for the sandbox only, `username` and
  `password`). Development, staging and production use the same keys with their suffix
  (`hostname-dev`, `client-id-dev`, …); an environment without its `hostname` is simply off.

There are no environment variables, and nothing in Orca's settings page. The settings are
chosen in the panel's setup view and kept per project (all its worktrees share them).

| Setting or requirement | Default | What it does |
|---|---|---|
| Key suffixes | `-dev`, `-stg`, `-prd` | Suffix of the keys of the development, staging and production instances in `dw.json` (folded away) |
| Error reads | only when asked | How often the sandbox's log is read on its own: every 5, 15, 30 or 60 minutes |
| Log files read | `error`, `customerror` | Which log files are read for errors: also `fatal`, `customfatal` and the named loggers' `custom-` |
| Metadata git ref | on, `origin/data/metadata` | A git ref whose site archives and metadata the analysis reads when the checkout has none; the default is read only when it exists |
| Orca | `>=1.4.259` | The host the plugin runs in |
| `b2c` | on `PATH` | Salesforce's CLI; when it is not found, the setup view takes its path, for this machine |

---

## 🚀 Getting started

1. In Orca, install **SFCC Tools** (`moilolon.sfcc-tools`) from the plugin catalog, and approve
   the access it asks for.
2. Install `b2c`: `npm install -g @salesforce/b2c-cli`.
3. Open a workspace whose folder, or main checkout, holds a `dw.json`.
4. Open the **SFCC** panel in the right sidebar and go to **Setup**: each environment says
   whether it is ready, and what is missing when it is not.

To work on the plugin itself: Node 22.18 or later, `npm install`, then `npm run typecheck`,
`npm test`, `npm run check`, `npm run validate` and `npm run manifest -- --check`; see
[`CONTRIBUTING.md`](.github/CONTRIBUTING.md).

---

## ☀️ Weekly error report

A bot can leave a weekly error report in its own chat. The plugin does not make it: the bot
`sfcc-tools` reads an MCP server that keeps a ledger of the shared environments' errors and
reads each sandbox's log files, and writes one section per environment from the prompt in
[`docs/bot-prompt.md`](docs/bot-prompt.md). That server is no part of this repository: the
prompt names the tools it expects, for whoever brings their own.

---

<div align="center">
<sub><a href="https://moilolon.com">moilolon.com</a> · <a href="https://github.com/moilolon">@moilolon</a></sub>
</div>
