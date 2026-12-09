# 0027. A task's conversation is kept to a working size, whatever the window

Status: accepted
Area: agent core, context engine

## Problem

Every request resends the conversation whole. COMU compacted only to fit the model's window
(`compactMessages` in the context engine). On a 128k model that meant never. On the benchmark, `js-lru`'s requests
grew to 68k tokens by its fortieth call: old test runs, files read before they were rewritten, and
the text of every whole-file write the model had made. The task sent 1.7M tokens.

The NVIDIA endpoint the benchmark uses allows about 55k tokens a minute. At 40k-60k tokens a request,
that is one request a minute. Tasks ran into their time limit waiting on the limiter, not on the
model, and the transcripts show the model rarely looked back past its last few results.

## Options

1. **Leave it to the window.** That is right for a model served locally with no limit, and wrong for
   every hosted model with a per-minute limit. It also gets slower and costlier per call on a
   provider that charges by input token.
2. **Summarise with the model.** Codex and Claude Code do this near the window's edge. It costs a
   call, can lose the detail that mattered, and does nothing for the requests before it fires.
3. **Prune what the model can get back, always.** OpenCode keeps the newest 40k tokens of tool
   output and clears older results. A tool result is the most recoverable thing in a conversation:
   the note left behind names the call, and the model can make it again.

## Decision

Option 3, in three steps before every request, from lossless to lossy:

1. **Superseded results** (`pruneSuperseded`). A result that a later identical call repeated, a read
   that a later whole read or whole write of the file restated, and the text of an old write or edit
   once the file has been written or read whole since all become a note. Nothing is lost: the newer
   text is below.
2. **Working size** (`pruneToWorkingSize`). Past 32k tokens, old tool results become a note, oldest
   first. The newest 16k tokens of tool output, and at least the last six messages, stay whole. The
   request, the model's own messages and the session's earlier turns are never touched.
3. **The window** (unchanged). If the conversation is still too big for the model, the existing
   staged compaction runs.

The file tools refuse text containing COMU's note. A small model copies what it sees in its own
history, and writing the note into a file would replace code with a placeholder.

`AgentLimits.workingContextTokens` sets the working size; 0 turns step 2 off.

## Consequences

- Requests on a long task stay near the working size instead of growing with the task. Under a
  per-minute limit, that is more calls a minute.
- A model that needs an old result back runs the tool again. That costs a call, which is cheaper
  than resending the result on every request after it.
- `context.compacted` events carry `reason: "working"` for step 2, so the journal shows when a result
  was pruned.
