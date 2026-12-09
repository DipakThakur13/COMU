import { memo, useState } from "react";
import type { ActivityEntry, ActivityItem, UserTurnDetails } from "@comu/ui-state";
import { isActivityGroup } from "@comu/ui-state";
import { Icon, IconName } from "../primitives/index.js";
import { MessageText } from "./MessageText.js";
import styles from "./chat.module.css";

/**
 * The conversation, row by row:
 *
 *   - what you said, in a bubble on the right, with "Rewind code to here" when you point at it;
 *   - COMU's words as prose on the page, with Copy when you point at them;
 *   - each tool call as a node on the timeline (its kind, the action, the file as a chip, its
 *     measurement) that opens to show what it did;
 *   - thinking behind a "Thought" disclosure;
 *   - a capsule at the end of a turn saying how it ended, and what it took.
 *
 * Rows come from @comu/ui-state exactly as every other surface gets them. Memoised on identity, so
 * appending an event does not redraw the conversation above it.
 */

export interface RowProps {
  entry: ActivityEntry;
  expanded: boolean;
  onToggle: (id: string) => void;
  onSaveCode?: (content: string, suggestedPath: string) => void;
  onOpenFile?: (path: string) => void;
  onRequestDiff?: (path: string) => void;
  onRewind?: (taskId: string) => void;
  onCopy?: (text: string) => void;
  /** On a turn's closing line: what the turn took. */
  facts?: string;
}

const KIND_ICON: Record<string, IconName> = {
  Read: "file",
  Explore: "folder",
  Search: "search",
  Edit: "edit",
  Write: "edit",
  Create: "create",
  Terminal: "terminal",
  Git: "git",
  Worker: "worker",
  Validation: "verification",
  Web: "search",
  Mcp: "agent"
};

function iconFor(entry: ActivityEntry): IconName {
  if (entry.category === "VALIDATION") return "verification";
  if (entry.category === "COMMAND_OUTPUT") return "terminal";
  if (entry.category === "APPROVAL") return "approval";
  if (entry.category === "SYSTEM_EVENT") return entry.status === "failed" ? "error" : entry.status === "warning" ? "warning" : "info";
  return KIND_ICON[entry.toolCategory ?? ""] ?? "dot";
}

export const Row = memo(function Row(props: RowProps) {
  const { entry } = props;
  if (entry.category === "USER_MESSAGE") return <UserMessage entry={entry as ActivityItem} onRewind={props.onRewind} />;
  if (entry.category === "AGENT_MESSAGE") return <AgentMessage entry={entry as ActivityItem} onSaveCode={props.onSaveCode} onCopy={props.onCopy} />;
  if (entry.level === "outcome") return <TurnEnd entry={entry as ActivityItem} facts={props.facts} />;
  return <ToolCall {...props} />;
});

function rewoundSummary(undone: NonNullable<UserTurnDetails["undone"]>): string {
  const restored = undone.files.filter(f => f.action === "restored").length;
  const deleted = undone.files.filter(f => f.action === "deleted").length;
  const parts = [
    restored ? `${restored} file${restored === 1 ? "" : "s"} restored` : undefined,
    deleted ? `${deleted} created file${deleted === 1 ? "" : "s"} removed` : undefined
  ].filter(Boolean);
  return `Code rewound to before this message${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

/** What you said: a box the width of the conversation. Pointing at it offers to rewind the code. */
function UserMessage({ entry, onRewind }: { entry: ActivityItem; onRewind?: (taskId: string) => void }) {
  const turn = entry.details as unknown as UserTurnDetails | undefined;
  const canRewind = !!(turn?.canRewind && turn.taskId && onRewind);
  return (
    <div className={styles.userRow} data-role="user">
      <div className={styles.userBox}>
        <span className="comu-visually-hidden">You: </span>
        <span className={styles.userText}>{entry.title}</span>
        {canRewind ? (
          <button
            type="button"
            className={styles.hoverAction}
            title="Rewind code to here: put back every file this message's turn changed"
            aria-label="Rewind code to here"
            onClick={() => onRewind!(turn!.taskId!)}
          >
            <Icon name="history" size={12} />
          </button>
        ) : null}
      </div>
      {turn?.undone ? (
        <p className={styles.rewound}>
          <Icon name="history" size={11} />
          {rewoundSummary(turn.undone)}
        </p>
      ) : null}
    </div>
  );
}

/** The agent's words, as plain text on the page; its thinking behind a disclosure above them. */
function AgentMessage({
  entry,
  onSaveCode,
  onCopy
}: {
  entry: ActivityItem;
  onSaveCode?: (content: string, suggestedPath: string) => void;
  onCopy?: (text: string) => void;
}) {
  const text = entry.shortDescription ?? "";
  const reasoning = (entry.details as { reasoning?: string } | undefined)?.reasoning;
  return (
    <div className={styles.agentRow} data-role="agent">
      {reasoning ? <Thinking text={reasoning} /> : null}
      <div className={styles.agentText}>
        <MessageText text={text} onSaveCode={onSaveCode} />
      </div>
      {onCopy && text ? (
        <div className={styles.agentActions}>
          <button type="button" className={styles.hoverAction} title="Copy response" aria-label="Copy response" onClick={() => onCopy(text)}>
            <Icon name="copy" size={12} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.thinking}>
      <button type="button" className={styles.thinkingToggle} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={11} />
        <span>Thought</span>
      </button>
      {open ? <p className={styles.thinkingText}>{text}</p> : null}
    </div>
  );
}

/**
 * How a turn ended, in one quiet line: done, done but unchecked, stopped at a budget, failed, or
 * stopped by you. A failure is red text with its reason, not a box that outshouts the answer.
 */
/** The shared outcome titles, said the way a chat says them. */
const TURN_END_TITLE: Record<string, string> = {
  "Task complete": "Done",
  "Task complete, not verified": "Done · not verified",
  "Task failed": "Failed"
};

function TurnEnd({ entry, facts }: { entry: ActivityItem; facts?: string }) {
  const icon: IconName = entry.status === "completed" ? "check" : entry.status === "failed" ? "error" : entry.status === "pending" ? "approval" : "warning";
  return (
    <div className={styles.turnEnd} data-level="outcome" data-status={entry.status} role={entry.status === "failed" ? "alert" : undefined}>
      <span className={styles.turnEndTitle}>
        <Icon name={icon} size={11} />
        {TURN_END_TITLE[entry.title] ?? entry.title}
      </span>
      {entry.shortDescription ? <span className={styles.turnEndReason}>{entry.shortDescription}</span> : null}
      {facts ? <span className={styles.turnEndFacts}>{facts}</span> : null}
    </div>
  );
}

/** One tool call (or a run of the same kind, folded): a line that opens to what it did. */
function ToolCall({ entry, expanded, onToggle, onOpenFile, onRequestDiff }: RowProps) {
  const group = isActivityGroup(entry);
  const item = group ? undefined : (entry as ActivityItem);
  const details = item?.details as Record<string, any> | undefined;
  const failed = entry.status === "failed";
  const path = typeof details?.path === "string" ? details.path : undefined;
  const hasDetail = group || hasDetails(entry);
  const verb = item?.verb;
  const subject = item?.subject;

  return (
    <div className={styles.toolRow} data-status={entry.status} data-level={entry.level}>
      <div className={styles.toolLine}>
        <button
          type="button"
          className={styles.toolHead}
          aria-expanded={hasDetail ? expanded : undefined}
          disabled={!hasDetail}
          onClick={hasDetail ? () => onToggle(entry.id) : undefined}
        >
          <span className={styles.toolIcon} data-status={entry.status}>
            <Icon name={iconFor(entry)} size={12} />
          </span>
          {verb ? <span className={styles.toolVerb}>{verb}</span> : <span className={styles.toolTitle}>{entry.title}</span>}
        </button>
        {subject ? (
          path && onOpenFile ? (
            <button type="button" className={styles.fileChip} title={path} onClick={() => onOpenFile(path)}>
              {subject}
            </button>
          ) : (
            <code className={styles.subjectChip} title={subject}>
              {subject}
            </code>
          )
        ) : null}
        {entry.metric ? <span className={styles.toolMetric}>{entry.metric}</span> : null}
        {hasDetail ? (
          <button type="button" className={styles.toolChevron} aria-label={expanded ? "Hide details" : "Show details"} onClick={() => onToggle(entry.id)}>
            <Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} />
          </button>
        ) : null}
      </div>

      {failed && !group && entry.shortDescription && !expanded ? <p className={styles.toolError}>{entry.shortDescription}</p> : null}
      {/* A diagnosis is the why of a failure: said inline, not behind the chevron. */}
      {!group && entry.category === "DIAGNOSIS" && entry.shortDescription && !expanded ? <p className={styles.toolNote}>{entry.shortDescription}</p> : null}

      {expanded ? (
        <div className={styles.toolDetail}>
          {group ? (
            <ul className={styles.fileList}>
              {entry.items.map(member => {
                const memberPath = (member.details as { path?: string } | undefined)?.path;
                const label = memberPath || (member.details as { query?: string } | undefined)?.query || member.subject || member.title;
                return (
                  <li key={member.id}>
                    {memberPath && onOpenFile ? (
                      <button type="button" className={styles.fileLink} title={memberPath} onClick={() => onOpenFile(memberPath)}>
                        {label}
                      </button>
                    ) : (
                      <span className={styles.fileText}>{label}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Detail entry={item!} onOpenFile={onOpenFile} onRequestDiff={onRequestDiff} />
          )}
        </div>
      ) : null}
    </div>
  );
}

function hasDetails(entry: ActivityEntry): boolean {
  if (isActivityGroup(entry)) return true;
  const d = entry.details as Record<string, unknown> | undefined;
  if (entry.category === "TOOL_ACTIVITY" && (entry.toolCategory === "Edit" || entry.toolCategory === "Create") && typeof d?.path === "string") return true;
  if (Array.isArray(d?.problems) && d.problems.length > 0) return true;
  if (d?.stdout || d?.stderr) return true;
  if (Array.isArray(d?.checks) && d.checks.length > 0) return true;
  if (Array.isArray(d?.matches) && d.matches.length > 0) return true;
  return !!entry.shortDescription && entry.shortDescription !== entry.subject;
}

/** What a call did, opened: its output, its checks, its matches, the problems it found, the diff. */
function Detail({ entry, onOpenFile, onRequestDiff }: { entry: ActivityItem; onOpenFile?: (path: string) => void; onRequestDiff?: (path: string) => void }) {
  const d = (entry.details ?? {}) as Record<string, any>;
  const path = typeof d.path === "string" ? d.path : undefined;

  if (entry.category === "TOOL_ACTIVITY" && (entry.toolCategory === "Edit" || entry.toolCategory === "Create") && path) {
    return (
      <div className={styles.detailRow}>
        <code className={styles.detailPath}>{path}</code>
        {onRequestDiff ? (
          <button type="button" className={styles.detailButton} onClick={() => onRequestDiff(path)}>
            <Icon name="diff" size={11} />
            Open diff
          </button>
        ) : null}
        {onOpenFile ? (
          <button type="button" className={styles.detailButton} onClick={() => onOpenFile(path)}>
            <Icon name="file" size={11} />
            Open file
          </button>
        ) : null}
      </div>
    );
  }

  if (d.stdout || d.stderr) {
    return (
      <div className={styles.io}>
        {entry.subject ? (
          <div className={styles.ioBlock}>
            <span className={styles.ioLabel}>IN</span>
            <pre className={styles.ioText}>{entry.subject}</pre>
          </div>
        ) : null}
        <div className={styles.ioBlock}>
          <span className={styles.ioLabel}>OUT</span>
          <pre className={styles.ioText}>
            {String(d.stdout ?? "")}
            {d.stderr ? <span className={styles.ioError}>{String(d.stderr)}</span> : null}
          </pre>
        </div>
        {typeof d.exitCode === "number" && d.exitCode !== 0 ? <p className={styles.ioExit}>Exit code {d.exitCode}</p> : null}
      </div>
    );
  }

  if (Array.isArray(d.problems) && d.problems.length > 0) {
    return (
      <ul className={styles.checks}>
        {(d.problems as Array<{ severity: string; message: string; line: number; column: number; source?: string; introduced?: boolean }>).map((p, i) => (
          <li key={`${p.line}-${p.column}-${i}`}>
            <Icon name={p.severity === "error" ? "error" : "warning"} size={11} className={p.severity === "error" ? styles.bad : styles.warn} />
            {path && onOpenFile ? (
              <button type="button" className={styles.fileLink} onClick={() => onOpenFile(path)}>
                {p.line}:{p.column}
              </button>
            ) : (
              <span className={styles.muted}>
                {p.line}:{p.column}
              </span>
            )}
            <span className={styles.checkText} title={p.message}>
              {p.message}
            </span>
            <span className={styles.muted}>{p.introduced === false ? "already there" : p.source ?? ""}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (Array.isArray(d.checks) && d.checks.length > 0) {
    return (
      <ul className={styles.checks}>
        {(d.checks as Array<{ id?: string; name: string; status: string }>).map((c, i) => (
          <li key={c.id ?? `${c.name}-${i}`}>
            <Icon
              name={c.status === "PASSED" ? "check" : c.status === "FAILED" ? "error" : "dot"}
              size={11}
              className={c.status === "PASSED" ? styles.good : c.status === "FAILED" ? styles.bad : styles.muted}
            />
            <span className={styles.checkText}>{c.name}</span>
            <span className={styles.muted}>{c.status.toLowerCase()}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (Array.isArray(d.matches) && d.matches.length > 0) {
    return (
      <ul className={styles.fileList}>
        {(d.matches as Array<{ path?: string; file?: string; line?: number }>).slice(0, 20).map((m, i) => {
          const file = m.path || m.file;
          const label = `${file ?? "match"}${m.line ? `:${m.line}` : ""}`;
          return (
            <li key={`${label}-${i}`}>
              {file && onOpenFile ? (
                <button type="button" className={styles.fileLink} onClick={() => onOpenFile(file)}>
                  {label}
                </button>
              ) : (
                <span className={styles.fileText}>{label}</span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return <p className={entry.status === "failed" ? styles.toolErrorDetail : styles.detailText}>{entry.shortDescription}</p>;
}

/** The reply while it is still arriving. */
export function StreamingMessage({ text }: { text: string }) {
  return (
    <div className={styles.agentRow} data-role="agent" data-status="active">
      <div className={styles.agentText} aria-live="polite">
        {text}
        <span className={styles.caret} aria-hidden="true" />
      </div>
    </div>
  );
}
