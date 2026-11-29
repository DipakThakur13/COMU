import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import type { InteractionRequest, InteractionResponse } from "@comu/protocol";
import { Icon } from "../primitives/index.js";
import styles from "./approval.module.css";

export interface QuestionCardProps {
  question: InteractionRequest;
  onRespond: (response: InteractionResponse) => void;
}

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

/**
 * Something COMU asked that is not a permission: which kind of task a request is, or a question
 * the agent put to the person. The task waits on it, so it is drawn where an approval would be,
 * with the same numbered answers, and an answer of one's own can be typed here or in the prompt
 * box. Without it the task waited on a question nobody could see.
 */
export function QuestionCard({ question, onRespond }: QuestionCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [own, setOwn] = useState("");
  const options = question.options ?? [];
  const remaining = secondsLeft(question.expiresAt, now);
  const expired = remaining === 0;

  useEffect(() => {
    cardRef.current?.focus({ preventScroll: false });
    setOwn("");
  }, [question.interactionId]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [question.interactionId]);

  const answer = (value: string) => onRespond({ type: "INPUT", value });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (buttons.length === 0) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % buttons.length : at <= 0 ? buttons.length - 1 : at - 1;
    buttons[next].focus();
  };

  const submitOwn = (event: FormEvent) => {
    event.preventDefault();
    if (own.trim() && !expired) answer(own.trim());
  };

  return (
    <div ref={cardRef} className={styles.card} tabIndex={-1} role="group" aria-label={question.message || question.title} onKeyDown={onKeyDown}>
      <div className={styles.head}>
        <Icon name="info" size={12} className={styles.headIcon} />
        <p className={styles.kind}>{question.title || "COMU asks"}</p>
        {Number.isFinite(remaining) ? (
          <span className={`${styles.countdown} ${remaining <= 60 ? styles.countdownUrgent : ""}`} role="timer" aria-live="off">
            {expired ? "expired" : formatCountdown(remaining)}
          </span>
        ) : null}
      </div>

      <p className={styles.title}>{question.message || question.title}</p>

      {options.length > 0 ? (
        <ol ref={listRef} className={styles.options} aria-label="Your answer">
          {options.map((option, index) => (
            <li key={option}>
              <button type="button" className={`${styles.option} ${index === 0 ? styles.optionYes : ""}`} disabled={expired} onClick={() => answer(option)}>
                <span className={styles.num} aria-hidden="true">
                  {index + 1}
                </span>
                <span className={styles.optionLabel}>{option}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}

      <form className={styles.ownAnswer} onSubmit={submitOwn}>
        <input
          className={styles.ownInput}
          value={own}
          disabled={expired}
          placeholder={options.length > 0 ? "Or say it in your own words" : "Your answer"}
          aria-label="Your own answer"
          onChange={event => setOwn(event.target.value)}
        />
        <button type="submit" className={styles.ownSend} disabled={expired || !own.trim()}>
          Answer
        </button>
      </form>

      <p className={styles.denyNote}>
        The task waits for this. You can also answer from the prompt box below.{" "}
        {Number.isFinite(remaining)
          ? expired
            ? "This question expired."
            : "If nothing is answered before the timer runs out, the task stops."
          : null}
      </p>
    </div>
  );
}
