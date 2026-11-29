import { useEffect, useRef, useState } from "react";
import type { ProviderConfig, TaskAutonomy, TaskMode } from "@comu/protocol";
import { Button, Icon } from "./primitives/index.js";
import styles from "./composer.module.css";

const MODES: Array<{ value: TaskMode; label: string; hint: string }> = [
  { value: "AUTO", label: "Auto", hint: "Classify the request" },
  { value: "AGENT", label: "Agent", hint: "Make the changes" },
  { value: "PLAN", label: "Plan", hint: "Design without changing anything" },
  { value: "ASK", label: "Ask", hint: "Investigate, read only" },
  { value: "CHAT", label: "Chat", hint: "Conversation, no tools" }
];

const AUTONOMY: Array<{ value: TaskAutonomy; label: string; hint: string }> = [
  { value: "ask", label: "Ask before edits", hint: "Approve every write and command" },
  { value: "auto", label: "Edit automatically", hint: "No approvals, except pushing" },
  { value: "readonly", label: "Read only", hint: "Never write or run anything" }
];

export interface SlashCommand {
  name: string;
  description?: string;
  argumentHint?: string;
}

/** The panel's own commands, run by the panel rather than sent to the model. */
export const PANEL_COMMANDS: SlashCommand[] = [
  { name: "clear", description: "Start a new conversation (the last one is kept)" },
  { name: "resume", description: "Go back to an earlier conversation" },
  { name: "undo", description: "Put back what the last turn changed" }
];

export interface ComposerProps {
  text: string;
  mode: TaskMode;
  autonomy: TaskAutonomy;
  modelId?: string;
  providers: ProviderConfig[];
  busy: boolean;
  onText: (text: string) => void;
  onMode: (mode: TaskMode) => void;
  onAutonomy: (autonomy: TaskAutonomy) => void;
  onModel: (modelId: string) => void;
  onSubmit: () => void;
  /** The question the task is waiting on, when there is one: Enter answers it instead of sending. */
  answering?: string;
  /** Stops the running task. The send button becomes the stop button while COMU works. */
  onCancel?: () => void;
  /** The project's and the person's slash commands, suggested as "/" is typed. */
  commands?: SlashCommand[];
  /** Asks for a fresh list of commands, as the person starts typing one. */
  onRequestCommands?: () => void;
}

/**
 * The prompt box: one rounded box holding the input, with its controls inside its own footer.
 *
 * The permission level (autonomy) leads the footer and is always readable, because it governs
 * whether COMU writes without asking; Shift+Tab cycles it from the keyboard. One button sends, and
 * becomes the stop button while a task runs, so stopping is where the person's hand already is.
 */
export function Composer({
  text,
  mode,
  autonomy,
  modelId,
  providers,
  busy,
  onText,
  onMode,
  onAutonomy,
  onModel,
  onSubmit,
  onCancel,
  answering,
  commands = [],
  onRequestCommands
}: ComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [active, setActive] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string>();

  // A command is being named: "/" and the start of a name, nothing after it yet.
  const naming = answering === undefined && /^\/[\w:-]*$/.test(text) ? text.slice(1).toLowerCase() : undefined;
  const suggestions =
    naming !== undefined && dismissedFor !== text
      ? [...PANEL_COMMANDS, ...commands.filter(c => !PANEL_COMMANDS.some(p => p.name === c.name))].filter(c => c.name.toLowerCase().startsWith(naming)).slice(0, 8)
      : [];
  const exact = suggestions.some(c => c.name.toLowerCase() === naming);

  const startingCommand = text === "/";
  useEffect(() => {
    if (startingCommand) onRequestCommands?.();
  }, [startingCommand, onRequestCommands]);
  useEffect(() => setActive(0), [naming]);

  const complete = (command: SlashCommand) => {
    onText(`/${command.name} `);
    inputRef.current?.focus();
  };

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const usable = providers.filter(p => p.hasCredential || p.isLocal);
  // Only a model one of the usable providers offers can be sent; anything else would be refused.
  const modelKnown = !!modelId && usable.some(p => p.models.some(m => m.id === modelId));
  const autonomyHint = AUTONOMY.find(a => a.value === autonomy)?.hint ?? "";
  // Answering needs no model: it goes to the task already running. Nor do the panel's own commands.
  const panelCommand = /^\/(clear|new|resume|undo)$/i.test(text.trim());
  const canSend = answering !== undefined ? !!text.trim() : panelCommand ? !busy : !busy && !!text.trim() && modelKnown;

  const cycleAutonomy = () => {
    const index = AUTONOMY.findIndex(a => a.value === autonomy);
    onAutonomy(AUTONOMY[(index + 1) % AUTONOMY.length].value);
  };

  return (
    <footer className={styles.composer}>
      <div className={styles.box} data-busy={busy || undefined}>
        {suggestions.length > 0 ? (
          <ul className={styles.suggestions} id="comu-slash-commands" role="listbox" aria-label="Commands">
            {suggestions.map((c, i) => (
              <li
                key={c.name}
                id={`comu-slash-${c.name}`}
                role="option"
                aria-selected={i === Math.min(active, suggestions.length - 1)}
                className={styles.suggestion}
                onMouseDown={event => {
                  // Before the textarea loses focus, so the choice lands in it.
                  event.preventDefault();
                  complete(c);
                }}
              >
                <span className={styles.suggestionName}>/{c.name}</span>
                {c.argumentHint ? <span className={styles.suggestionHint}>{c.argumentHint}</span> : null}
                {c.description ? <span className={styles.suggestionText}>{c.description}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        <textarea
          ref={inputRef}
          className={styles.input}
          value={text}
          rows={2}
          placeholder={
            answering !== undefined ? "Type your answer to COMU's question" : busy ? "COMU is working. Esc to interrupt" : "Describe a change, or ask about the code"
          }
          aria-label="Prompt"
          onChange={event => onText(event.target.value)}
          aria-autocomplete="list"
          aria-controls={suggestions.length > 0 ? "comu-slash-commands" : undefined}
          aria-activedescendant={suggestions.length > 0 ? `comu-slash-${suggestions[Math.min(active, suggestions.length - 1)].name}` : undefined}
          onKeyDown={event => {
            if (suggestions.length > 0) {
              const choice = suggestions[Math.min(active, suggestions.length - 1)];
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setActive(i => (i + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
                return;
              }
              // Tab completes; Enter completes a name not yet whole, and sends one that is.
              if (event.key === "Tab" && !event.shiftKey) {
                event.preventDefault();
                complete(choice);
                return;
              }
              if (event.key === "Enter" && !event.shiftKey && !(exact && choice.name.toLowerCase() === naming)) {
                event.preventDefault();
                complete(choice);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDismissedFor(text);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              // The same condition as the send button: Enter must not submit what the button refuses.
              if (canSend) onSubmit();
            } else if (event.key === "Tab" && event.shiftKey && !busy) {
              event.preventDefault();
              cycleAutonomy();
            }
          }}
        />

        <div className={styles.footer}>
          <label className={`${styles.control} ${styles.autonomy}`} data-level={autonomy} title={`${autonomyHint}. Shift+Tab to cycle.`}>
            <Icon name={autonomy === "readonly" ? "file" : autonomy === "auto" ? "edit" : "approval"} size={12} />
            <span className="comu-visually-hidden">Autonomy</span>
            <select value={autonomy} disabled={busy} onChange={event => onAutonomy(event.target.value as TaskAutonomy)}>
              {AUTONOMY.map(a => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.control} title="How COMU should treat this request">
            <span className="comu-visually-hidden">Mode</span>
            <select value={mode} disabled={busy} onChange={event => onMode(event.target.value as TaskMode)}>
              {MODES.map(m => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>

          <label className={`${styles.control} ${styles.model}`} title="Model">
            <span className="comu-visually-hidden">Model</span>
            {/*
              The select only ever shows the model that will be sent. An unset or unrecognised model
              (an old settings value, say) shows as a choice to make, not as the first option in the
              list, which a browser displays while the value underneath is something else.
            */}
            <select value={modelKnown ? modelId : ""} disabled={busy} onChange={event => onModel(event.target.value)}>
              {usable.length === 0 ? <option value="">No model configured</option> : null}
              {usable.length > 0 && !modelKnown ? (
                <option value="" disabled>
                  Choose a model
                </option>
              ) : null}
              {usable.map(provider => (
                <optgroup key={provider.providerId} label={provider.displayName}>
                  {provider.models.map(model => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>

          {answering !== undefined ? (
            <Button className={styles.send} icon="arrowUp" label="Answer (Enter)" disabled={!canSend} onClick={onSubmit} />
          ) : busy && onCancel ? (
            <Button className={`${styles.send} ${styles.stop}`} icon="stop" label="Stop the task (Esc)" onClick={onCancel} />
          ) : (
            <Button className={styles.send} icon="arrowUp" label="Send (Enter)" disabled={!canSend} onClick={onSubmit} />
          )}
        </div>
      </div>
    </footer>
  );
}
