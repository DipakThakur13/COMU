import { KeyboardEvent, useEffect, useRef, useState } from "react";
import type { InteractionResponse } from "@comu/protocol";
import type { ApprovalView } from "@comu/ui-state";
import { Button, Icon } from "../primitives/index.js";
import { DiffView } from "../diff/DiffView.js";
import styles from "./approval.module.css";

/** Which grant is the obvious one, which is quieter, and which needs asking twice. */
type ScopeWeight = "primary" | "secondary" | "confirm";

function weighScope(key: string): ScopeWeight {
  if (key.startsWith("file:")) return "primary";
  if (key === "writes:*" || key === "dir:/") return "confirm";
  return "secondary";
}

function scopeShortLabel(key: string): string {
  if (key.startsWith("file:")) return "this file";
  if (key === "writes:*") return "all writes";
  if (key.startsWith("dir:")) return `everything in ${key.slice(4)}`;
  if (key.startsWith("cmd:")) return "this exact command";
  if (key.startsWith("cmd-outside:")) return "this exact command outside the sandbox";
  if (key.startsWith("tool:")) return "this tool";
  return key;
}

/** The option as it is read: "Yes, and don't ask again for this file". */
function scopeOptionLabel(key: string): string {
  if (key === "writes:*" || key === "dir:/") return "Yes, and allow every write";
  return `Yes, and don't ask again for ${scopeShortLabel(key)}`;
}

const baseName = (path: string) => path.split("/").pop() || path;

/** Breadth is visible weight: the narrowest grant reads plainly, a wider one quieter, the widest warns. */
const WEIGHT_CLASS: Record<ScopeWeight, string> = {
  primary: styles.optionNarrow,
  secondary: styles.optionWide,
  confirm: styles.optionBroad
};

function secondsLeft(expiresAt: string, now: number): number {
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline)) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.round((deadline - now) / 1000));
}

function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}m ${String(rest).padStart(2, "0")}s` : `${rest}s`;
}

export interface ApprovalCardProps {
  approval: ApprovalView;
  onRespond: (response: InteractionResponse) => void;
}

/**
 * A decision a person can actually make, as a question with numbered answers.
 *
 * Shows the change that will land, not the fact that a tool wants to run. Safety properties are
 * deliberate, not incidental:
 *  - focus lands on the card itself, never on Yes, so a stray Enter approves nothing; the arrow
 *    keys move between the answers and Esc answers No
 *  - No is always present and always reachable, and the card says what saying no does
 *  - the broadest grant ("every write") asks a second time; the narrowest is the next after Yes
 *  - every grant shows the exact session scope key it will create
 *  - expiry is stated in words, because a silent timeout that denies would be baffling
 *  - a push is marked as unconditional and offers no session grant at all
 */
export function ApprovalCard({ approval, onRespond }: ApprovalCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirming, setConfirming] = useState<string>();

  const payload = approval.payload;
  const isPush = payload?.kind === "git_push";
  const remaining = secondsLeft(approval.expiresAt, now);
  const expired = remaining === 0;
  const urgent = Number.isFinite(remaining) && remaining <= 60;

  // Focus the card, not a control inside it: the person is oriented without any key press being
  // one stray Enter away from approving a write.
  useEffect(() => {
    cardRef.current?.focus({ preventScroll: false });
  }, [approval.interactionId]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [approval.interactionId]);

  useEffect(() => setConfirming(undefined), [approval.interactionId]);

  const scopes = payload?.scopes ?? [];
  const deny = () => onRespond({ type: "DENY" });

  const kindLabel = isPush
    ? "Push approval required"
    : payload?.file
      ? payload.file.operation === "CREATE"
        ? "Create file"
        : "Edit file"
      : payload?.command
        ? payload.command.outsideSandbox
          ? "Run outside the sandbox"
          : "Run command"
        : payload?.kind === "tool"
          ? "Use a tool"
          : "Approval required";

  const question = isPush
    ? "Push these commits to the remote?"
    : payload?.file
      ? payload.file.operation === "CREATE"
        ? `Create ${baseName(payload.file.path)}?`
        : `Make this edit to ${baseName(payload.file.path)}?`
      : payload?.command
        ? payload.command.outsideSandbox
          ? "Run this command outside the sandbox?"
          : "Run this command?"
        : payload?.kind === "tool" && payload.summary
          ? `${payload.summary}?`
          : (payload?.summary ?? approval.title);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      // Answering no is always safe, so the key that dismisses things answers it.
      event.preventDefault();
      event.stopPropagation();
      if (confirming) setConfirming(undefined);
      else deny();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (options.length === 0) return;
    event.preventDefault();
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % options.length : at <= 0 ? options.length - 1 : at - 1;
    options[next].focus();
  };

  let number = 0;
  const num = () => <span className={styles.num} aria-hidden="true">{++number}</span>;

  return (
    <div
      ref={cardRef}
      className={`${styles.card} ${isPush ? styles.pushCard : ""}`}
      tabIndex={-1}
      role="group"
      aria-label={payload?.summary ?? approval.title}
      onKeyDown={onKeyDown}
    >
      <div className={styles.head}>
        <Icon name={isPush ? "git" : payload?.command ? "terminal" : "approval"} size={12} className={styles.headIcon} />
        <p className={styles.kind}>{kindLabel}</p>
        {Number.isFinite(remaining) ? (
          <span className={`${styles.countdown} ${urgent ? styles.countdownUrgent : ""}`} role="timer" aria-live="off">
            {expired ? "expired" : formatCountdown(remaining)}
          </span>
        ) : null}
      </div>

      <p className={styles.title} id={`approval-title-${approval.interactionId}`}>
        {question}
      </p>

      {isPush ? (
        <p className={styles.pushNote}>
          Pushing sends your commits to a remote. A person approves every push, in every autonomy
          level, and it can never be granted for the session.
        </p>
      ) : null}

      {payload?.file ? (
        <>
          <p className={styles.path}>
            <Icon name={payload.file.operation === "CREATE" ? "create" : "edit"} size={12} />
            <span className={styles.pathText}>{payload.file.path}</span>
            <span className={styles.counts}>
              <span className={styles.add}>+{payload.file.additions}</span>
              <span className={styles.del}>-{payload.file.deletions}</span>
            </span>
          </p>
          {payload.file.note ? <p className={styles.warn}>{payload.file.note}</p> : null}
          <DiffView
            path={payload.file.path}
            diff={payload.file.diff}
            content={payload.file.content}
            operation={payload.file.operation}
            truncated={payload.file.truncated}
          />
        </>
      ) : null}

      {payload?.command ? (
        <div className={styles.commandBlock}>
          <p className={styles.path}>
            <Icon name="folder" size={12} />
            <span className={styles.pathText}>{payload.command.cwd}</span>
          </p>
          <ol className={styles.argv} aria-label="Command and arguments">
            <li className={styles.executable}>{payload.command.executable}</li>
            {payload.command.args.map((arg, index) => (
              <li key={`${index}-${arg}`} className={styles.arg}>
                {arg}
              </li>
            ))}
          </ol>
          <p className={styles.hint}>
            Run directly with no shell, so this is the exact argument list. Nothing is expanded or
            re-parsed.
          </p>
          {payload.command.outsideSandbox ? (
            <p className={styles.warn}>
              Outside the sandbox: it can read and change anything your account can, and reach the
              network.
            </p>
          ) : payload.command.sandbox ? (
            <p className={styles.hint}>In the sandbox: only the workspace is writable, and your credentials are hidden.</p>
          ) : null}
        </div>
      ) : null}

      {!payload?.file && !payload?.command && payload?.details ? (
        <pre className={styles.details}>{JSON.stringify(payload.details, null, 2)}</pre>
      ) : null}

      <ol ref={listRef} className={styles.options} aria-label="Your answer">
        <li>
          <button type="button" className={`${styles.option} ${styles.optionYes}`} disabled={expired} onClick={() => onRespond({ type: "APPROVE" })}>
            {num()}
            <span className={styles.optionLabel}>Yes</span>
          </button>
        </li>

        {scopes.map(scope => {
          const weight = weighScope(scope.key);
          if (confirming === scope.key) {
            return (
              <li key={scope.key}>
                <div className={styles.confirmRow} role="group" aria-label={`Confirm ${scopeShortLabel(scope.key)}`}>
                  <span className={styles.confirmText}>Allow every write for the rest of this task, without asking?</span>
                  <Button variant="danger" small onClick={() => onRespond({ type: "APPROVE_SESSION", scopeKey: scope.key })} disabled={expired}>
                    Yes, allow all writes
                  </Button>
                  <Button variant="ghost" small onClick={() => setConfirming(undefined)}>
                    Cancel
                  </Button>
                </div>
              </li>
            );
          }
          return (
            <li key={scope.key}>
              <button
                type="button"
                className={`${styles.option} ${WEIGHT_CLASS[weight]}`}
                disabled={expired}
                onClick={() => (weight === "confirm" ? setConfirming(scope.key) : onRespond({ type: "APPROVE_SESSION", scopeKey: scope.key }))}
              >
                {num()}
                <span className={styles.optionLabel}>
                  {weight === "confirm" ? <Icon name="warning" size={11} /> : null}
                  <span>{scopeOptionLabel(scope.key)}</span>
                </span>
                <code className={styles.scopeKey} title="The session grant this creates">
                  {scope.key}
                </code>
              </button>
            </li>
          );
        })}

        <li>
          <button type="button" className={`${styles.option} ${styles.optionNo}`} onClick={deny}>
            {num()}
            <span className={styles.optionLabel}>No</span>
            <kbd className={styles.key} aria-hidden="true">
              Esc
            </kbd>
          </button>
        </li>
      </ol>

      <p className={styles.denyNote}>
        Denying is safe: the agent is told and can try another approach.{" "}
        {scopes.length > 0 ? "“Don't ask again” lasts for the rest of this task. " : null}
        {Number.isFinite(remaining)
          ? expired
            ? "This request expired, which counts as denied."
            : "If nothing is decided before the timer runs out, it counts as denied."
          : null}
      </p>
    </div>
  );
}
