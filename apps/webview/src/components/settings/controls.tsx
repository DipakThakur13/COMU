import { KeyboardEvent, ReactNode, useEffect, useId, useState } from "react";
import type { ProviderConfig } from "@comu/protocol";
import { SETTING_SPECS, SettingKey, SettingScope, SettingState, SettingValue, settingValueProblem } from "@comu/ui-state";
import { Icon } from "../primitives/index.js";
import { SETTING_COPY, formatSetting as formatValue, modelName } from "./catalog.js";
import styles from "./settings.module.css";

export interface SettingRowProps {
  setting: SettingState;
  scope: SettingScope;
  providers: ProviderConfig[];
  onUpdate: (key: SettingKey, scope: SettingScope, value?: SettingValue) => void;
  /** Opens VS Code's settings file, for a setting the panel only shows. */
  onOpenFile?: (scope: SettingScope) => void;
  /** Search words to pick out in the label. */
  highlight?: string;
}

/**
 * What a scope shows for a setting: its own value if it has one, otherwise what it would inherit.
 * The user scope inherits the default; the workspace scope inherits the user's value, then the
 * default, which is what applies in the workspace.
 */
export function valueAt(setting: SettingState, scope: SettingScope): SettingValue {
  if (scope === "workspace") return setting.workspace ?? setting.user ?? setting.defaultValue;
  return setting.user ?? setting.defaultValue;
}

function Highlighted({ text, words }: { text: string; words?: string }) {
  const q = words?.trim().toLowerCase();
  if (!q) return <>{text}</>;
  const at = text.toLowerCase().indexOf(q);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className={styles.mark}>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/**
 * One setting: its name and what it does, a control for the selected scope, and what else bears on
 * it: whether this scope sets it (and a way to reset that), and whether the other scope decides what
 * actually applies.
 */
export function SettingRow({ setting, scope, providers, onUpdate, onOpenFile, highlight }: SettingRowProps) {
  const copy = SETTING_COPY[setting.key];
  const spec = SETTING_SPECS[setting.key];
  const labelId = useId();
  const descriptionId = useId();
  const own = scope === "user" ? setting.user : setting.workspace;
  const modified = own !== undefined;
  const shown = valueAt(setting, scope);
  const set = (value?: SettingValue) => onUpdate(setting.key, scope, value);
  // A model is named as the prompt box names it, not by its id.
  const formatSetting = (key: SettingKey, value: SettingValue | undefined) =>
    key === "defaultModel" && typeof value === "string" && value ? modelName(providers, value) ?? value : formatValue(key, value);

  let control: ReactNode;
  if (!spec.panelEditable) {
    control = <ReadOnlyValue setting={setting} onOpenFile={onOpenFile} scope={scope} />;
  } else if (spec.type === "boolean") {
    control = <Toggle checked={shown === true} labelledBy={labelId} describedBy={descriptionId} onChange={value => set(value)} />;
  } else if (spec.type === "enum") {
    control = <Choices settingKey={setting.key} value={String(shown)} labelledBy={labelId} onChange={value => set(value)} />;
  } else if (spec.type === "integer") {
    control = <NumberField settingKey={setting.key} value={Number(shown)} labelledBy={labelId} describedBy={descriptionId} onCommit={value => set(value)} />;
  } else if (setting.key === "defaultModel") {
    control = <ModelSelect value={String(shown)} providers={providers} labelledBy={labelId} describedBy={descriptionId} onChange={value => set(value)} />;
  } else {
    control = <TextField settingKey={setting.key} value={String(shown)} labelledBy={labelId} describedBy={descriptionId} onCommit={value => set(value)} />;
  }

  const overriddenBelow = scope === "user" && setting.workspace !== undefined;
  const inherits = scope === "workspace" && !modified;

  return (
    <div className={styles.row} data-modified={modified || undefined} data-wide={spec.type === "enum" || undefined} id={`setting-${setting.key}`}>
      <div className={styles.rowText}>
        <div className={styles.rowLabelLine}>
          <span className={styles.rowLabel} id={labelId}>
            <Highlighted text={copy.label} words={highlight} />
          </span>
          {modified && spec.panelEditable ? <span className={styles.modified}>{scope === "user" ? "Set by you" : "Set for workspace"}</span> : null}
        </div>
        <p className={styles.rowDescription} id={descriptionId}>
          {copy.description}
        </p>
      </div>
      <div className={styles.rowControl}>{control}</div>
      {overriddenBelow || inherits || (modified && spec.panelEditable) ? (
        <div className={styles.rowNotes}>
          {overriddenBelow ? (
            <p className={styles.note} data-tone="warn">
              <Icon name="info" size={11} />
              This workspace sets {formatSetting(setting.key, setting.workspace)}, which applies here.
            </p>
          ) : null}
          {inherits ? (
            <p className={styles.note}>
              {setting.user !== undefined ? `From your user settings: ${formatSetting(setting.key, setting.user)}.` : `Default: ${formatSetting(setting.key, setting.defaultValue)}.`}
            </p>
          ) : null}
          {modified && spec.panelEditable ? (
            <button type="button" className={styles.reset} onClick={() => set(undefined)}>
              <Icon name="history" size={11} />
              {scope === "user" ? `Reset to default (${formatSetting(setting.key, setting.defaultValue)})` : "Stop setting it for this workspace"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function Toggle({ checked, labelledBy, describedBy, onChange, disabled }: { checked: boolean; labelledBy?: string; describedBy?: string; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={styles.toggle}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.toggleKnob} />
      <span className={styles.toggleText}>{checked ? "On" : "Off"}</span>
    </button>
  );
}

function Choices({ settingKey, value, labelledBy, onChange }: { settingKey: SettingKey; value: string; labelledBy: string; onChange: (value: string) => void }) {
  const spec = SETTING_SPECS[settingKey];
  const choices = SETTING_COPY[settingKey].choices ?? {};
  const values: readonly string[] = spec.type === "enum" ? spec.values : [];
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
    event.preventDefault();
    const group = event.currentTarget;
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : values.length - 1;
    const next = values[(values.indexOf(value) + step) % values.length];
    onChange(next);
    window.setTimeout(() => group.querySelector<HTMLButtonElement>(`[data-value="${next}"]`)?.focus(), 0);
  };
  return (
    <div className={styles.choices} role="radiogroup" aria-labelledby={labelledBy} onKeyDown={move}>
      {values.map(v => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          tabIndex={v === value ? 0 : -1}
          data-value={v}
          className={styles.choice}
          onClick={() => onChange(v)}
        >
          <span className={styles.choiceRadio} aria-hidden="true" />
          <span className={styles.choiceText}>
            <span className={styles.choiceLabel}>{choices[v]?.label ?? v}</span>
            {choices[v]?.description ? <span className={styles.choiceDescription}>{choices[v].description}</span> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A text box that saves on Enter or on leaving it, and only a value the setting accepts. */
function useCommitted<T>(value: T, parse: (text: string) => T | undefined, settingKey: SettingKey, onCommit: (value: T) => void) {
  const [text, setText] = useState(String(value));
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    setText(String(value));
    setProblem(undefined);
  }, [value]);
  const commit = () => {
    const parsed = parse(text);
    const issue = parsed === undefined ? "Not a valid value." : settingValueProblem(settingKey, parsed);
    if (issue) {
      setProblem(issue);
      return;
    }
    setProblem(undefined);
    if (parsed !== value) onCommit(parsed as T);
  };
  return { text, setText, problem, commit, revert: () => (setText(String(value)), setProblem(undefined)) };
}

function NumberField({ settingKey, value, labelledBy, describedBy, onCommit }: { settingKey: SettingKey; value: number; labelledBy: string; describedBy: string; onCommit: (value: number) => void }) {
  const spec = SETTING_SPECS[settingKey];
  const field = useCommitted<number>(value, t => (/^\s*-?\d+\s*$/.test(t) ? Number(t) : undefined), settingKey, onCommit);
  const copy = SETTING_COPY[settingKey];
  return (
    <div className={styles.fieldWrap}>
      <div className={styles.numberField} data-invalid={field.problem ? true : undefined}>
        <input
          type="text"
          inputMode="numeric"
          className={styles.input}
          value={field.text}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          aria-invalid={field.problem ? true : undefined}
          onChange={event => field.setText(event.target.value)}
          onBlur={field.commit}
          onKeyDown={event => {
            if (event.key === "Enter") field.commit();
            if (event.key === "Escape") {
              event.stopPropagation();
              field.revert();
            }
          }}
        />
        {copy.unit ? <span className={styles.unit}>{copy.unit}</span> : null}
      </div>
      {field.problem ? (
        <p className={styles.fieldProblem} role="alert">
          {field.problem}
        </p>
      ) : spec.type === "integer" ? (
        <p className={styles.fieldHint}>
          {spec.min.toLocaleString("en-US")} to {spec.max.toLocaleString("en-US")}
          {copy.zero ? ` · 0 is ${copy.zero.toLowerCase()}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function TextField({ settingKey, value, labelledBy, describedBy, onCommit }: { settingKey: SettingKey; value: string; labelledBy: string; describedBy: string; onCommit: (value: string) => void }) {
  const field = useCommitted<string>(value, t => t.trim(), settingKey, onCommit);
  return (
    <div className={styles.fieldWrap}>
      <input
        type="text"
        className={styles.input}
        value={field.text}
        spellCheck={false}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={field.problem ? true : undefined}
        onChange={event => field.setText(event.target.value)}
        onBlur={field.commit}
        onKeyDown={event => {
          if (event.key === "Enter") field.commit();
          if (event.key === "Escape") {
            event.stopPropagation();
            field.revert();
          }
        }}
      />
      {field.problem ? (
        <p className={styles.fieldProblem} role="alert">
          {field.problem}
        </p>
      ) : null}
    </div>
  );
}

function ModelSelect({ value, providers, labelledBy, describedBy, onChange }: { value: string; providers: ProviderConfig[]; labelledBy: string; describedBy: string; onChange: (value: string) => void }) {
  const usable = providers.filter(p => p.hasCredential || p.isLocal);
  const known = usable.some(p => p.models.some(m => m.id === value));
  return (
    <div className={styles.selectWrap}>
      <select className={styles.select} value={value} aria-labelledby={labelledBy} aria-describedby={describedBy} onChange={event => onChange(event.target.value)}>
        <option value="">None: choose in the prompt box</option>
        {value && !known ? <option value={value}>{value} (no connected provider offers it)</option> : null}
        {usable.map(p => (
          <optgroup key={p.providerId} label={p.displayName}>
            {p.models.map(m => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <Icon name="chevronDown" size={11} className={styles.selectChevron} />
    </div>
  );
}

function ReadOnlyValue({ setting, scope, onOpenFile }: { setting: SettingState; scope: SettingScope; onOpenFile?: (scope: SettingScope) => void }) {
  const shown = valueAt(setting, scope);
  return (
    <div className={styles.readOnly}>
      {typeof shown === "object" ? null : <code className={styles.readOnlyValue}>{formatValue(setting.key, shown)}</code>}
      {onOpenFile ? (
        <button type="button" className={styles.linkButton} onClick={() => onOpenFile(scope)}>
          <Icon name="file" size={11} />
          Edit in {scope === "user" ? "user" : "workspace"} settings file
        </button>
      ) : null}
    </div>
  );
}
