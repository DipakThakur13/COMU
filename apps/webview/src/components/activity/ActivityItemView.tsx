import { memo } from "react";
import type { ActivityEntry, ActivityItem, ActivityStatus, UserTurnDetails } from "@comu/ui-state";
import { isActivityGroup } from "@comu/ui-state";
import { Icon, IconName } from "../primitives/index.js";
import { MessageText } from "./MessageText.js";
import styles from "./activity.module.css";

const STATUS_CLASS: Record<ActivityStatus, string> = {
  completed: styles.statusOk,
  active: styles.statusRunning,
  pending: styles.statusWaiting,
  warning: styles.statusWarn,
  failed: styles.statusError
};

const OUTCOME_ICON: Record<ActivityStatus, IconName> = {
  completed: "check",
  active: "sync",
  pending: "approval",
  warning: "warning",
  failed: "error"
};

export interface ActivityRowProps {
  entry: ActivityEntry;
  expanded: boolean;
  onToggle: (id: string) => void;
  onSaveCode?: (content: string, suggestedPath: string) => void;
  onOpenFile?: (path: string) => void;
  /** Opens the host's diff view for a written file. Undefined in surfaces that cannot show one. */
  onRequestDiff?: (path: string) => void;
  /** Rewinds the code to before a turn. Undefined where rewinding is not offered. */
  onRewind?: (taskId: string) => void;
}

/**
 * One line of the thread.
 *
 * The conventions of a coding agent's conversation: the user's prompt in a compact box; the agent's
 * prose on the page behind a quiet dot; each tool call one line, led by a dot whose colour is its
 * status, the action in bold and its subject in the code face, with the result on the line beneath
 * behind an elbow. The outcome of a task keeps a shape of its own so a failure can never read as a
 * directory listing. Memoised on identity, so appending an event does not re-render the history.
 */
export const ActivityRow = memo(function ActivityRow({
  entry,
  expanded,
  onToggle,
  onSaveCode,
  onOpenFile,
  onRequestDiff,
  onRewind
}: ActivityRowProps) {
  if (entry.category === "USER_MESSAGE") {
    return <UserMessageRow entry={entry as ActivityItem} onRewind={onRewind} />;
  }
  if (entry.category === "AGENT_MESSAGE") {
    return <MessageRow entry={entry as ActivityItem} onSaveCode={onSaveCode} />;
  }
  if (entry.level === "outcome") {
    return <OutcomeRow entry={entry as ActivityItem} />;
  }

  const group = isActivityGroup(entry);
  const detail = detailOf(entry);
  const failed = entry.status === "failed";
  // The line under the call: its measurement, or for a failure, what went wrong.
  const result = entry.metric ?? (failed && !group ? entry.shortDescription : undefined);
  // A failure whose only detail is its message has already said everything on the result line.
  const expandable = group || (!!detail && !(detail === "text" && result === entry.shortDescription));
  const verb = !group ? (entry as ActivityItem).verb : undefined;
  const subject = !group ? (entry as ActivityItem).subject : undefined;

  return (
    <div className={styles.row} data-level={entry.level} data-status={entry.status}>
      <button
        type="button"
        className={styles.rowHeader}
        onClick={expandable ? () => onToggle(entry.id) : undefined}
        aria-expanded={expandable ? expanded : undefined}
        disabled={!expandable}
      >
        <span className={`${styles.dot} ${STATUS_CLASS[entry.status]}`} aria-hidden="true" />
        <span className={styles.rowLine}>
          {verb ? (
            <>
              <span className={styles.verb}>{verb}</span>
              {subject ? <code className={styles.subject}>{subject}</code> : null}
            </>
          ) : (
            <span className={styles.rowTitle}>{entry.title}</span>
          )}
        </span>
        {expandable ? <Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} className={styles.rowChevron} /> : null}
      </button>

      {result ? (
        <div className={`${styles.result} ${failed ? styles.statusError : ""}`}>
          <span className={styles.elbow} aria-hidden="true" />
          <span className={styles.resultText}>{result}</span>
        </div>
      ) : null}

      {expanded && group ? (
        <ul className={styles.groupList}>
          {entry.items.map(item => (
            <li key={item.id} className={styles.groupItem}>
              <Subject item={item} onOpenFile={onOpenFile} />
            </li>
          ))}
        </ul>
      ) : null}

      {expanded && !group ? <RowDetail entry={entry as ActivityItem} onOpenFile={onOpenFile} onRequestDiff={onRequestDiff} /> : null}
    </div>
  );
});

/**
 * The outcome of the task: the line the eye should land on first. A compact box with a status dot,
 * the outcome, and the reason as a sentence rather than the runtime's code.
 */
function OutcomeRow({ entry }: { entry: ActivityItem }) {
  return (
    <div className={styles.outcome} data-level="outcome" data-status={entry.status} role={entry.status === "failed" ? "alert" : undefined}>
      <span className={`${styles.outcomeIcon} ${STATUS_CLASS[entry.status]}`}>
        <Icon name={OUTCOME_ICON[entry.status]} size={13} />
      </span>
      <span className={styles.outcomeBody}>
        <span className={styles.outcomeTitle}>{entry.title}</span>
        {entry.shortDescription ? <span className={styles.outcomeReason}>{entry.shortDescription}</span> : null}
      </span>
    </div>
  );
}

function rewoundSummary(undone: NonNullable<UserTurnDetails["undone"]>): string {
  const restored = undone.files.filter(f => f.action === "restored").length;
  const deleted = undone.files.filter(f => f.action === "deleted").length;
  const parts = [
    restored ? `${restored} file${restored === 1 ? "" : "s"} restored` : undefined,
    deleted ? `${deleted} created file${deleted === 1 ? "" : "s"} removed` : undefined
  ].filter(Boolean);
  return `Code rewound to before this turn${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

/**
 * What the user said, opening a turn. A compact box sized to its text; hovering it offers to rewind
 * the code to before this turn when the turn changed files. A rewound turn says so beneath.
 */
function UserMessageRow({ entry, onRewind }: { entry: ActivityItem; onRewind?: (taskId: string) => void }) {
  const turn = entry.details as unknown as UserTurnDetails | undefined;
  return (
    <div className={`${styles.row} ${styles.rowUser}`} data-level="outcome" data-status="completed" data-role="user">
      <div className={styles.userBox}>
        <span className="comu-visually-hidden">You: </span>
        <span className={styles.userText}>{entry.title}</span>
      </div>
      {turn?.canRewind && turn.taskId && onRewind ? (
        <button
          type="button"
          className={styles.rewind}
          title="Put every file this turn changed back as it was before it"
          onClick={() => onRewind(turn.taskId!)}
        >
          <Icon name="history" size={12} />
          Rewind code to here
        </button>
      ) : null}
      {turn?.undone ? (
        <p className={styles.rewound}>
          <Icon name="history" size={11} />
          {rewoundSummary(turn.undone)}
        </p>
      ) : null}
    </div>
  );
}

/** The assistant's prose, in full, never clamped and never repeated. */
function MessageRow({ entry, onSaveCode }: { entry: ActivityItem; onSaveCode?: (content: string, suggestedPath: string) => void }) {
  const reasoning = (entry.details as { reasoning?: string } | undefined)?.reasoning;
  return (
    <div className={`${styles.row} ${styles.rowMessage}`} data-level="substance" data-status={entry.status}>
      <span className={`${styles.dot} ${styles.dotMessage}`} aria-hidden="true" />
      <div className={styles.messageBody}>
        {reasoning ? (
          <details className={styles.reasoning}>
            <summary>Thought about it</summary>
            <p>{reasoning}</p>
          </details>
        ) : null}
        <div className={styles.messageFull}>
          <MessageText text={entry.shortDescription ?? ""} onSaveCode={onSaveCode} />
        </div>
      </div>
    </div>
  );
}

/** One member of a folded run: the file or query it was about, clickable when it is a file. */
function Subject({ item, onOpenFile }: { item: ActivityItem; onOpenFile?: (path: string) => void }) {
  const details = item.details as { path?: string; query?: string } | undefined;
  const path = details?.path;
  if (path && onOpenFile) {
    return (
      <button type="button" className={styles.groupItemLink} title={path} onClick={() => onOpenFile(path)}>
        {path}
      </button>
    );
  }
  return <span className={styles.groupItemText}>{path || details?.query || item.shortDescription || item.title}</span>;
}

/** Whether a row has anything to show when opened, and what. */
function detailOf(entry: ActivityEntry): "output" | "checks" | "matches" | "problems" | "text" | undefined {
  if (isActivityGroup(entry)) return undefined;
  const details = entry.details as Record<string, unknown> | undefined;
  if (Array.isArray(details?.problems) && (details?.problems as unknown[]).length > 0) return "problems";
  if (entry.category === "COMMAND_OUTPUT" && (details?.stdout || details?.stderr)) return "output";
  if (entry.category === "VALIDATION" && Array.isArray(details?.checks) && (details?.checks as unknown[]).length > 0) return "checks";
  if (Array.isArray(details?.matches) && (details?.matches as unknown[]).length > 0) return "matches";
  if (entry.shortDescription) return "text";
  return undefined;
}

function RowDetail({
  entry,
  onOpenFile,
  onRequestDiff
}: {
  entry: ActivityItem;
  onOpenFile?: (path: string) => void;
  onRequestDiff?: (path: string) => void;
}) {
  const details = entry.details as Record<string, any> | undefined;
  const kind = detailOf(entry);

  // A written file: the change itself is what there is to see, and the host owns the diff view.
  if (entry.category === "TOOL_ACTIVITY" && (entry.toolCategory === "Edit" || entry.toolCategory === "Create")) {
    const path = details?.path as string | undefined;
    return (
      <p className={styles.rowDetail}>
        {path && onOpenFile ? (
          <button type="button" className={styles.groupItemLink} title={path} onClick={() => onOpenFile(path)}>
            {path}
          </button>
        ) : (
          entry.shortDescription
        )}
        {path && onRequestDiff ? (
          <button type="button" className={styles.detailAction} onClick={() => onRequestDiff(path)}>
            <Icon name="diff" size={11} />
            Show the diff
          </button>
        ) : null}
      </p>
    );
  }

  if (kind === "problems") {
    const path = details?.path as string | undefined;
    return (
      <ul className={styles.checkList}>
        {(details?.problems as Array<{ severity: string; message: string; line: number; column: number; source?: string; code?: string; introduced?: boolean }>).map(
          (problem, index) => (
            <li key={`${problem.line}-${problem.column}-${index}`} className={styles.checkItem}>
              <Icon
                name={problem.severity === "error" ? "error" : "warning"}
                size={11}
                className={problem.severity === "error" ? styles.statusError : styles.statusWarn}
              />
              {path && onOpenFile ? (
                <button type="button" className={styles.groupItemLink} title={`${path}:${problem.line}`} onClick={() => onOpenFile(path)}>
                  {problem.line}:{problem.column}
                </button>
              ) : (
                <span className={styles.checkStatus}>
                  {problem.line}:{problem.column}
                </span>
              )}
              <span className={styles.checkName} title={problem.message}>
                {problem.message}
              </span>
              <span className={styles.checkStatus}>{problem.introduced === false ? "already there" : problem.source ?? ""}</span>
            </li>
          )
        )}
      </ul>
    );
  }

  if (kind === "output") {
    return (
      <div className={styles.rowDetailBlock}>
        {typeof details?.exitCode === "number" ? <p className={styles.rowDetailMeta}>Exit code {details.exitCode}</p> : null}
        {details?.stdout ? <pre className={styles.outputPre}>{String(details.stdout)}</pre> : null}
        {details?.stderr ? <pre className={`${styles.outputPre} ${styles.statusError}`}>{String(details.stderr)}</pre> : null}
      </div>
    );
  }

  if (kind === "checks") {
    return (
      <ul className={styles.checkList}>
        {(details?.checks as Array<{ id?: string; name: string; status: string; details?: string }>).map((check, index) => (
          <li key={check.id ?? `${check.name}-${index}`} className={styles.checkItem}>
            <Icon
              name={check.status === "PASSED" ? "check" : check.status === "FAILED" ? "error" : "dot"}
              size={11}
              className={check.status === "PASSED" ? styles.statusOk : check.status === "FAILED" ? styles.statusError : styles.statusMuted}
            />
            <span className={styles.checkName}>{check.name}</span>
            <span className={styles.checkStatus}>{check.status.toLowerCase()}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (kind === "matches") {
    return (
      <ul className={styles.groupList}>
        {(details?.matches as Array<{ path?: string; file?: string; line?: number }>).slice(0, 20).map((match, index) => {
          const path = match.path || match.file;
          const label = `${path ?? "match"}${match.line ? `:${match.line}` : ""}`;
          return (
            <li key={`${label}-${index}`} className={styles.groupItem}>
              {path && onOpenFile ? (
                <button type="button" className={styles.groupItemLink} title={path} onClick={() => onOpenFile(path)}>
                  {label}
                </button>
              ) : (
                <span className={styles.groupItemText}>{label}</span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  const path = details?.path as string | undefined;
  if (path && onOpenFile) {
    return (
      <p className={styles.rowDetail}>
        <button type="button" className={styles.groupItemLink} title={path} onClick={() => onOpenFile(path)}>
          {path}
        </button>
      </p>
    );
  }
  return <p className={styles.rowDetail}>{entry.shortDescription}</p>;
}

/** The assistant's turn while it is still arriving. Appends without redrawing the list above. */
export function StreamingRow({ text }: { text: string }) {
  return (
    <div className={`${styles.row} ${styles.rowMessage}`} data-level="substance" data-status="active">
      <span className={`${styles.dot} ${styles.dotMessage}`} aria-hidden="true" />
      <div className={styles.messageBody}>
        <div className={styles.messageFull} aria-live="polite">
          {text}
          <span className={styles.caret} aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
