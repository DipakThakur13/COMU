# 0023. The panel is a chat, and the editor goes with a message only when it shows

Status: accepted
Area: interface, privacy, approvals

## Problem

The panel had grown into a dashboard around a conversation: a header with a status pill, metrics
and a Changes toggle, a plan ribbon, a drawer strip of tabs, and a composer with three selects
(autonomy, mode, model). Every part reported the task's state in its own place, so the same fact
appeared two or three times, and the conversation, which is what a person reads, had the least
room. People who use an agent's chat in their editor expect one shape: a bar with history at the
top, the conversation, anything waiting on them above the prompt box, and a prompt box that knows
which file is open.

Three behaviours also had no home in the old layout: sending the open file or the selected lines
with a message, mentioning a workspace file, and saying no to a permission prompt while telling the
agent what to do instead.

## Decision

- **One column, one place per fact.** The top bar holds history, the conversation's name, a new
  conversation and a menu; it reports no progress. The conversation says what happened; the live
  line says what is happening; each turn's closing line says how it ended and what it took (time,
  tokens, cost where every model has a published price). Changed files, task details and history
  open as views in place of the conversation and come back with Esc.
- **One control for how much COMU may do.** *Ask before edits*, *Act without asking*, *Plan mode*
  and *Read only* map to the task's autonomy, and Plan to its mode; every other message is sent as
  AUTO for the runtime to classify. The separate mode select is gone; a custom command's front
  matter can still name a mode, and the terminal keeps `/mode`.
- **The editor goes with a message only when the chip shows it.** The host reports the open file's
  path and the selected line numbers to the panel, never their text. When the chip is on as a
  message is sent, the host reads the selection then and the runtime adds it to what the model
  reads (`editor.attached`), bounded to 20,000 characters and fenced so the text cannot close the
  fence. The person's message, the thread and the session keep what was typed. Dismissing the chip
  lasts until another file or other lines are selected.
- **`@` names a file; it does not attach one.** The host matches workspace paths (excluding build
  and dependency folders) and the chosen path is inserted into the message. The model reads the file
  with its own tools, under the same permissions as any other read.
- **A denial can carry an instruction.** *No, and tell COMU what to do instead* sends `DENY` with a
  message of at most 2,000 characters, which reaches the model inside the `APPROVAL_DENIED` tool
  result. It is still a denial: nothing the message says approves anything. A push offers no such
  option, as it offers no session grant.
- **Digits answer a permission prompt** as they do in the terminal, never while typing an
  instruction; the broadest grant still asks a second time whichever way it is chosen.
- **Each surface is its own conversation.** The sidebar and every *Open in New Tab* tab have their
  own controller, event stream and replica. A new tab starts a new conversation on its first
  message; the runtime's rule that a folder runs one task at a time still applies across them.
- **A proposed edit can be read in the editor's own diff** before it is answered, built from the
  file on disk and the proposed patch. If the file changed since the patch was made, it says so
  rather than showing a diff that is not the one being approved.

## Consequences

- The header's metrics are on each turn's closing line instead; "Step 2 of 3" is the to-do card's
  count of steps done.
- The visual baselines are all new and must be regenerated on Windows
  (`pnpm --filter @comu/webview test:visual:update`); the layout checks (no row drawn over another,
  nothing wider than a 280px sidebar, no label broken mid-word) pass unchanged.
- Selected text reaches the model provider only when the person can see the chip that sends it.
