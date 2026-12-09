# 0026. Settings are one table, and the panel saves them for you or for the workspace

Status: accepted
Area: interface, extension

## Problem

The panel's settings were a stack of provider cards. Every other `comu.*` setting (the step and
time limits, the sandbox, the repository outline, Ollama, diagnostics) could be changed only in
VS Code's settings editor, and the panel did not show what they were set to. VS Code keeps a
setting at two levels that matter here, the user's and the workspace's, and the workspace's wins.
A person who sets 150 steps for themselves in a folder whose `.vscode/settings.json` says 60 gets
60, and nothing in the panel said why.

Moving every setting into the panel risks three copies of the same facts drifting apart: the
extension's `package.json`, which VS Code reads; the host, which writes settings; and the panel,
which shows and checks them.

## Options

1. **Open VS Code's settings editor filtered to `comu.`.** No drift, but it shows neither what the
   other level sets nor COMU's own explanation of a setting, and it is a context switch out of the
   panel.
2. **A panel form per setting, written by hand in the webview.** Fast to start; it is how the copies
   drift.
3. **One table of settings shared by the host and the panel, checked against `package.json` by a
   test.** Chosen.

## Decision

- `packages/ui-state/src/settings.ts` holds `SETTING_SPECS`: every `comu.*` setting the panel knows,
  its type, default, range or choices, and whether the panel may change it. The host and the panel
  both import it. `packages/ui-state/tests/settings.test.ts` fails if a key, default, range or
  choice differs from the extension's `package.json`.
- The host sends each setting with its default, its user value and its workspace value, from
  VS Code's own `inspect`; the panel never works out what applies by itself from one number.
- The panel saves to one **scope** at a time, picked once at the top of the page. A row set at the
  other scope says so, and says which one applies. Resetting removes the value at the scope being
  edited; it never writes the default in its place, so the setting goes on following the default
  if the default changes.
- The host checks every update again (`checkSettingUpdate`): a key it does not know, a setting the
  panel may not change, a workspace scope with no folder open, or a value out of range is refused
  with a sentence, and the panel is sent the real values back.
- Two settings are shown but not changed from the panel, because a mistake in them is hard to undo
  from the panel itself: `comu.runtime.baseUrl` (the panel talks to the runtime through it) and
  `comu.mcp.servers` (an object; a server's command line deserves the settings file). Both link to
  the settings file at the scope being edited.
- Settings are levels: a home with search and a card per category, a page per category and a page
  per provider. The route lives in the store, so a host message (open provider X) and the
  harness's `page=` parameter land on the same page.

## Consequences

- Adding a setting means a line in `package.json`, a line in `SETTING_SPECS` and its copy in
  `apps/webview/src/components/settings/catalog.ts`; the test catches the first two disagreeing.
- An invalid value never reaches VS Code from the panel: it is stopped as you type and again by
  the host.
- Workspace values can be changed only with a folder or workspace open; the Workspace choice is
  disabled otherwise.
- Provider keys are not settings. They stay in the operating system's keychain and are the same in
  every workspace.

## See also

- `packages/ui-state/src/settings.ts`: the table and `settingValueProblem`
- `apps/vscode-extension/src/providers/settings_bridge.ts`: reading with `inspect`, checking updates
- `apps/webview/src/components/settings/`: the levels, rows and controls
- [DESIGN_LANGUAGE.md](../DESIGN_LANGUAGE.md#settings)
