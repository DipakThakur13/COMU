import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import type { ProviderConfig } from "@comu/protocol";
import { Icon, IconName } from "../primitives/index.js";
import type { EditorContext, PermissionMode } from "../../store/store.js";
import { PERMISSION_MODES } from "../../store/store.js";
import styles from "./chat.module.css";

export interface SlashCommand {
  name: string;
  description?: string;
  argumentHint?: string;
  source?: "project" | "user";
}

/** The panel's own commands, run by the panel rather than sent to the model. */
export const PANEL_COMMANDS: SlashCommand[] = [
  { name: "clear", description: "Start a new conversation (the last one is kept)" },
  { name: "resume", description: "Go back to an earlier conversation" },
  { name: "undo", description: "Put back what the last turn changed" }
];

export const PERMISSION_LABEL: Record<PermissionMode, { label: string; hint: string; icon: IconName }> = {
  ask: { label: "Ask before edits", hint: "COMU asks before every file change and command", icon: "approval" },
  auto: { label: "Act without asking", hint: "Edits and commands run without asking; a push still asks", icon: "edit" },
  plan: { label: "Plan mode", hint: "COMU reads and proposes a plan, and changes nothing", icon: "plan" },
  readonly: { label: "Read only", hint: "Never writes a file or runs a command", icon: "shield" }
};

export interface PromptBoxProps {
  text: string;
  onText: (text: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  busy: boolean;
  /** The question the task is waiting on: Enter answers it instead of sending. */
  answering?: string;
  permission: PermissionMode;
  onPermission: (mode: PermissionMode) => void;
  modelId?: string;
  providers: ProviderConfig[];
  onModel: (modelId: string) => void;
  editor: EditorContext;
  attachEditor: boolean;
  onAttachEditor: (attach: boolean) => void;
  commands?: SlashCommand[];
  onRequestCommands?: () => void;
  fileMatches?: { query: string; files: string[] };
  onSearchFiles?: (query: string) => void;
  onOpenSettings?: () => void;
}

type Popup = { kind: "slash"; query: string } | { kind: "mention"; query: string; start: number };

/** What the caret is in the middle of: a command's name at the start, or an @ mention anywhere. */
function popupAt(text: string, caret: number): Popup | undefined {
  if (/^\/[\w:-]*$/.test(text) && caret === text.length) return { kind: "slash", query: text.slice(1).toLowerCase() };
  const before = text.slice(0, caret);
  const at = /(^|\s)@([^\s@]*)$/.exec(before);
  if (at) return { kind: "mention", query: at[2], start: before.length - at[2].length - 1 };
  return undefined;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/**
 * The prompt box: the input, and inside its own footer everything that governs what is sent.
 *
 * Above the input, the open file as a chip that goes with the message unless dismissed. Below it,
 * left to right: how much COMU may do (one control; Shift+Tab cycles it), @ for files and / for
 * commands, then the model and one button that sends, or stops while COMU works.
 */
export function PromptBox({
  text,
  onText,
  onSubmit,
  onCancel,
  busy,
  answering,
  permission,
  onPermission,
  modelId,
  providers,
  onModel,
  editor,
  attachEditor,
  onAttachEditor,
  commands = [],
  onRequestCommands,
  fileMatches,
  onSearchFiles,
  onOpenSettings
}: PromptBoxProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** Where the caret is; undefined means at the end, as it is after text arrives from elsewhere. */
  const [caretState, setCaret] = useState<number>();
  const caret = caretState === undefined ? text.length : Math.min(caretState, text.length);
  const [active, setActive] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string>();
  const [menu, setMenu] = useState<"permission" | "model">();

  const popup = answering === undefined && dismissedFor !== text ? popupAt(text, caret) : undefined;

  type Option = { key: string; label: string; hint?: string; detail?: string; section?: string; apply: () => void };
  let options: Option[] = [];
  if (popup?.kind === "slash") {
    const own = commands.filter(c => !PANEL_COMMANDS.some(p => p.name === c.name));
    const all: Array<SlashCommand & { section: string }> = [
      ...PANEL_COMMANDS.map(c => ({ ...c, section: "Conversation" })),
      ...own.filter(c => c.source === "project").map(c => ({ ...c, section: "This project" })),
      ...own.filter(c => c.source !== "project").map(c => ({ ...c, section: "Yours" }))
    ];
    options = all
      .filter(c => c.name.toLowerCase().startsWith(popup.query))
      .slice(0, 12)
      .map(c => ({
        key: `/${c.name}`,
        label: `/${c.name}`,
        hint: c.argumentHint,
        detail: c.description,
        section: c.section,
        apply: () => {
          onText(`/${c.name} `);
          setCaret(c.name.length + 2);
        }
      }));
  } else if (popup?.kind === "mention" && fileMatches && fileMatches.query === popup.query) {
    options = fileMatches.files.slice(0, 10).map(file => ({
      key: file,
      label: baseName(file),
      detail: file,
      apply: () => {
        const next = `${text.slice(0, popup.start)}@${file} ${text.slice(caret)}`;
        onText(next);
        setCaret(popup.start + file.length + 2);
      }
    }));
  }
  const choice = options[Math.min(active, Math.max(0, options.length - 1))];
  const exactCommand = popup?.kind === "slash" && options.some(o => o.key.toLowerCase() === `/${popup.query}`);

  const startingCommand = text === "/";
  useEffect(() => {
    if (startingCommand) onRequestCommands?.();
  }, [startingCommand, onRequestCommands]);

  const mentionQuery = popup?.kind === "mention" ? popup.query : undefined;
  useEffect(() => {
    if (mentionQuery === undefined || !onSearchFiles) return;
    const id = window.setTimeout(() => onSearchFiles(mentionQuery), 120);
    return () => window.clearTimeout(id);
  }, [mentionQuery, onSearchFiles]);

  useEffect(() => setActive(0), [popup?.kind, popup?.query]);

  // Text set from outside the box (a suggestion, a cleared send) leaves the caret at its end.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setCaret(undefined);
  }, [text]);

  // Keep the caret where an applied choice put it.
  useEffect(() => {
    const el = inputRef.current;
    if (el && document.activeElement === el && el.selectionStart !== caret) el.setSelectionRange(caret, caret);
  }, [text]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const usable = providers.filter(p => p.hasCredential || p.isLocal);
  const model = usable.flatMap(p => p.models).find(m => m.id === modelId);
  const panelCommand = /^\/(clear|new|resume|undo)$/i.test(text.trim());
  const canSend = answering !== undefined ? !!text.trim() : panelCommand ? !busy : !busy && !!text.trim() && !!model;

  const cyclePermission = () => onPermission(PERMISSION_MODES[(PERMISSION_MODES.indexOf(permission) + 1) % PERMISSION_MODES.length]);

  const insertAt = (trigger: "@" | "/") => {
    const el = inputRef.current;
    if (trigger === "/") {
      onText("/");
      setCaret(1);
    } else {
      const at = el?.selectionStart ?? text.length;
      const pad = at > 0 && !/\s/.test(text[at - 1]) ? " " : "";
      onText(`${text.slice(0, at)}${pad}@${text.slice(at)}`);
      setCaret(at + pad.length + 1);
    }
    setDismissedFor(undefined);
    el?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (options.length > 0 && choice) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive(i => (i + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        choice.apply();
        return;
      }
      // Enter completes a command name not yet whole, and sends one that is; a file it inserts.
      if (event.key === "Enter" && !event.shiftKey && !(exactCommand && choice.key.toLowerCase() === `/${popup?.query}`)) {
        event.preventDefault();
        choice.apply();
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
      if (canSend) onSubmit();
    } else if (event.key === "Tab" && event.shiftKey && !busy) {
      event.preventDefault();
      cyclePermission();
    }
  };

  const perm = PERMISSION_LABEL[permission];
  const selectionLines = editor.selection ? editor.selection.endLine - editor.selection.startLine + 1 : 0;

  return (
    <footer className={styles.promptArea}>
      <div className={styles.promptBox} data-busy={busy || undefined} data-permission={permission}>
        {options.length > 0 ? (
          <ul className={styles.popup} id="comu-prompt-popup" role="listbox" aria-label={popup?.kind === "slash" ? "Commands" : "Files"}>
            {options.map((o, i) => (
              <li key={o.key} role="presentation">
                {o.section && o.section !== options[i - 1]?.section ? <p className={styles.popupSection}>{o.section}</p> : null}
                <div
                  id={`comu-option-${i}`}
                  role="option"
                  aria-selected={o === choice}
                  className={styles.popupItem}
                  onMouseDown={event => {
                    event.preventDefault();
                    o.apply();
                    inputRef.current?.focus();
                  }}
                >
                  {popup?.kind === "mention" ? <Icon name="file" size={12} /> : null}
                  <span className={styles.popupName}>{o.label}</span>
                  {o.hint ? <span className={styles.popupHint}>{o.hint}</span> : null}
                  {o.detail ? <span className={styles.popupDetail}>{o.detail}</span> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        {editor.file ? (
          <div className={styles.contextRow}>
            <span className={styles.editorChip} data-off={!attachEditor || undefined} title={attachEditor ? `${editor.file.path} goes with your message` : `${editor.file.path} is left out`}>
              <button type="button" className={styles.editorChipLabel} onClick={() => onAttachEditor(!attachEditor)} aria-pressed={attachEditor}>
                <Icon name="file" size={11} />
                <span className={styles.editorChipName}>{editor.file.name}</span>
                {selectionLines > 0 ? <span className={styles.editorChipLines}>{selectionLines === 1 ? "1 line" : `${selectionLines} lines`}</span> : null}
              </button>
              {attachEditor ? (
                <button type="button" className={styles.editorChipClose} aria-label={`Don't send ${editor.file.name}`} onClick={() => onAttachEditor(false)}>
                  <Icon name="close" size={9} />
                </button>
              ) : null}
            </span>
          </div>
        ) : null}

        <textarea
          ref={inputRef}
          className={styles.promptInput}
          value={text}
          rows={1}
          placeholder={answering !== undefined ? "Type your answer" : busy ? "COMU is working… (Esc to stop)" : "Ask COMU to change or explain the code"}
          aria-label="Prompt"
          aria-autocomplete="list"
          aria-controls={options.length > 0 ? "comu-prompt-popup" : undefined}
          aria-activedescendant={options.length > 0 ? `comu-option-${options.indexOf(choice!)}` : undefined}
          onChange={event => {
            onText(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
          }}
          onSelect={event => setCaret((event.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKeyDown}
        />

        <div className={styles.promptFooter}>
          <div className={styles.menuAnchor}>
            <button
              type="button"
              className={styles.permission}
              data-permission={permission}
              disabled={busy}
              aria-haspopup="menu"
              aria-expanded={menu === "permission"}
              title={`${perm.hint}. Shift+Tab to change.`}
              onClick={() => setMenu(m => (m === "permission" ? undefined : "permission"))}
            >
              <Icon name={perm.icon} size={12} />
              <span>{perm.label}</span>
            </button>
            {menu === "permission" ? (
              <Menu onClose={() => setMenu(undefined)} label="How much COMU may do">
                {PERMISSION_MODES.map(mode => (
                  <MenuItem
                    key={mode}
                    icon={PERMISSION_LABEL[mode].icon}
                    label={PERMISSION_LABEL[mode].label}
                    detail={PERMISSION_LABEL[mode].hint}
                    checked={mode === permission}
                    onSelect={() => {
                      onPermission(mode);
                      setMenu(undefined);
                    }}
                  />
                ))}
              </Menu>
            ) : null}
          </div>

          <button type="button" className={styles.iconButton} title="Mention a file (@)" aria-label="Mention a file" disabled={answering !== undefined} onClick={() => insertAt("@")}>
            <Icon name="at" size={13} />
          </button>
          <button type="button" className={styles.iconButton} title="Commands (/)" aria-label="Commands" disabled={answering !== undefined || busy} onClick={() => insertAt("/")}>
            <Icon name="slash" size={13} />
          </button>

          <span className={styles.footerSpacer} />

          <div className={`${styles.menuAnchor} ${styles.modelAnchor}`}>
            <button
              type="button"
              className={styles.modelButton}
              disabled={busy}
              aria-haspopup="menu"
              aria-expanded={menu === "model"}
              title={model ? `Model: ${model.name}` : "Choose a model"}
              onClick={() => setMenu(m => (m === "model" ? undefined : "model"))}
            >
              <span className={styles.modelName}>{model ? model.name : usable.length === 0 ? "No model" : "Choose a model"}</span>
              <Icon name="chevronDown" size={10} />
            </button>
            {menu === "model" ? (
              <Menu onClose={() => setMenu(undefined)} label="Model" alignEnd>
                {usable.length === 0 ? (
                  <MenuItem
                    icon="settings"
                    label="Add a provider…"
                    detail="No model is usable yet"
                    onSelect={() => {
                      setMenu(undefined);
                      onOpenSettings?.();
                    }}
                  />
                ) : (
                  usable.map(provider => (
                    <div key={provider.providerId} role="group" aria-label={provider.displayName}>
                      <p className={styles.menuSection}>{provider.displayName}</p>
                      {provider.models.map(m => (
                        <MenuItem
                          key={m.id}
                          label={m.name}
                          checked={m.id === modelId}
                          onSelect={() => {
                            onModel(m.id);
                            setMenu(undefined);
                          }}
                        />
                      ))}
                    </div>
                  ))
                )}
              </Menu>
            ) : null}
          </div>

          {answering !== undefined ? (
            <button type="button" className={styles.send} aria-label="Answer (Enter)" title="Answer (Enter)" disabled={!canSend} onClick={onSubmit}>
              <Icon name="arrowUp" size={13} />
            </button>
          ) : busy && onCancel ? (
            <button type="button" className={`${styles.send} ${styles.stop}`} aria-label="Stop (Esc)" title="Stop (Esc)" onClick={onCancel}>
              <Icon name="stop" size={11} />
            </button>
          ) : (
            <button type="button" className={styles.send} aria-label="Send (Enter)" title="Send (Enter)" disabled={!canSend} onClick={onSubmit}>
              <Icon name="arrowUp" size={13} />
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}

/** A small menu that opens from a button: Esc or a click elsewhere closes it, arrows move in it. */
export function Menu({
  children,
  onClose,
  label,
  alignEnd,
  down
}: {
  children: ReactNode;
  onClose: () => void;
  label: string;
  /** Lines the menu up with the right edge of its button rather than the left. */
  alignEnd?: boolean;
  /** Opens below the button; by default a menu opens above, as the prompt box is at the bottom. */
  down?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLButtonElement>("[role=menuitemradio],[role=menuitem]");
    first?.focus();
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node) && !(event.target as HTMLElement).closest?.("[aria-haspopup=menu]")) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);
  return (
    <div
      ref={ref}
      className={[styles.menu, alignEnd ? styles.menuEnd : "", down ? styles.menuDown : ""].filter(Boolean).join(" ")}
      role="menu"
      aria-label={label}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio],[role=menuitem]") ?? []);
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault();
        items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  label,
  detail,
  checked,
  disabled,
  onSelect
}: {
  icon?: IconName;
  label: string;
  detail?: string;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      className={styles.menuItem}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className={styles.menuIcon}>{icon ? <Icon name={icon} size={12} /> : null}</span>
      <span className={styles.menuText}>
        <span className={styles.menuLabel}>{label}</span>
        {detail ? <span className={styles.menuDetail}>{detail}</span> : null}
      </span>
      {checked ? <Icon name="check" size={12} className={styles.menuCheck} /> : null}
    </button>
  );
}
