import { useEffect, useRef, useState } from "react";
import type { ProviderConfig, ProviderTestResult } from "@comu/protocol";
import { Button, Icon, StatusPill, StatusTone } from "../primitives/index.js";
import styles from "./settings.module.css";

/**
 * The badge states what the last probe found, and nothing else. Green means a probe succeeded; red
 * means one failed, labelled with why; grey means there is nothing to show, either no credential or
 * a credential nothing has probed yet. A stored key alone never turns it green.
 */
export function toneFor(status: ProviderConfig["status"]): { tone: StatusTone; label: string } {
  switch (status) {
    case "CONNECTED":
      return { tone: "ok", label: "Connected" };
    case "CONNECTING":
      return { tone: "running", label: "Checking" };
    case "INVALID_CREDENTIAL":
      return { tone: "error", label: "Key rejected" };
    case "CONNECTION_ERROR":
      return { tone: "error", label: "Unreachable" };
    case "TIMEOUT":
      return { tone: "error", label: "Timed out" };
    case "UNCHECKED":
      return { tone: "idle", label: "Not checked" };
    case "DISABLED":
      return { tone: "idle", label: "Disabled" };
    default:
      return { tone: "idle", label: "No key yet" };
  }
}

/** The time of day for a check made today, and the date as well for anything older. */
export function formatCheckedAt(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === now.toDateString()
    ? `Checked ${time}`
    : `Checked ${at.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/**
 * The result to show under the card. The host's record of the last probe and the reply to the test
 * just run are usually the same probe arriving by two messages; whichever finished later wins, and
 * a reply that probed nothing (no test exists) has no time and is shown as is.
 */
function latestResult(reply?: ProviderTestResult, recorded?: ProviderTestResult): ProviderTestResult | undefined {
  if (!reply) return recorded;
  if (!recorded || !reply.checkedAt || !recorded.checkedAt) return reply;
  return reply.checkedAt >= recorded.checkedAt ? reply : recorded;
}

const MODELS_SHOWN = 4;

export interface ProviderCardProps {
  provider: ProviderConfig;
  testResult?: ProviderTestResult;
  testing: boolean;
  /** Set when the host deep-linked to this provider, so it can be scrolled to and pointed out. */
  highlighted?: boolean;
  onSave: (key: string, endpoint?: string) => void;
  onRemove: () => void;
  onTest: (key?: string, endpoint?: string) => void;
}

/**
 * One provider.
 *
 * The old cards broke "OpenAI-Compatible" across two lines mid-word, wrapped the status tag inside
 * itself, and split "GPT-6 Astra (Experiential Labs)" awkwardly, because the layout was never
 * tested at the width it actually runs at. Names wrap only on word boundaries, tags never wrap,
 * and the endpoint, which is the one genuinely unbreakable string, is the only thing allowed to
 * break anywhere.
 */
export function ProviderCard({ provider, testResult, testing, highlighted, onSave, onRemove, onTest }: ProviderCardProps) {
  const [key, setKey] = useState("");
  const [endpoint, setEndpoint] = useState(provider.endpoint ?? "");
  const [revealed, setRevealed] = useState(false);
  const [allModels, setAllModels] = useState(false);
  const cardRef = useRef<HTMLElement>(null);

  useEffect(() => setEndpoint(provider.endpoint ?? ""), [provider.endpoint]);

  // A deep link from the host lands on a page of cards; without this the user arrives at the top
  // and has to find the one they asked for.
  useEffect(() => {
    const card = cardRef.current;
    // Guarded: not every host implements it, and failing to scroll must never break the view.
    if (highlighted && typeof card?.scrollIntoView === "function") {
      card.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [highlighted]);

  const { tone, label } = toneFor(provider.status);
  const checkedAt = provider.lastCheck?.checkedAt;
  const result = latestResult(testResult, provider.lastCheck);
  const local = provider.isLocal === true;
  const keyId = `provider-key-${provider.providerId}`;
  const endpointId = `provider-endpoint-${provider.providerId}`;
  const modelsId = `provider-models-${provider.providerId}`;
  const hiddenModels = provider.models.length - MODELS_SHOWN;
  const models = allModels ? provider.models : provider.models.slice(0, MODELS_SHOWN);

  return (
    <section
      ref={cardRef}
      id={`provider-card-${provider.providerId}`}
      className={`${styles.card} ${highlighted ? styles.highlighted : ""}`}
      aria-labelledby={`provider-name-${provider.providerId}`}
    >
      <div className={styles.cardHead}>
        <h3 className={styles.name} id={`provider-name-${provider.providerId}`}>
          {provider.displayName}
        </h3>
        <StatusPill tone={tone}>{label}</StatusPill>
        {/* A status without a time is a claim about now that was last verified at an unknown moment. */}
        {checkedAt ? (
          <time className={styles.checkedAt} dateTime={checkedAt} title={new Date(checkedAt).toLocaleString()}>
            {formatCheckedAt(checkedAt)}
          </time>
        ) : null}
      </div>

      <p className={styles.tags}>
        <span className={styles.tag}>{local ? "Local" : "Cloud"}</span>
        {local ? <span className={styles.tag}>No key needed</span> : null}
        {provider.environmentDetected ? <span className={styles.tag}>From environment</span> : null}
      </p>

      {provider.description ? <p className={styles.description}>{provider.description}</p> : null}

      {provider.models.length > 0 ? (
        <>
          <ul className={styles.models} id={modelsId}>
            {models.map(model => (
              <li key={model.id} className={styles.model}>
                <span className={styles.modelName}>{model.name}</span>
                {model.contextTokens ? (
                  <span className={styles.modelMeta}>{Math.round(model.contextTokens / 1000)}k context</span>
                ) : null}
              </li>
            ))}
          </ul>
          {hiddenModels > 0 ? (
            <button
              type="button"
              className={styles.modelMore}
              aria-expanded={allModels}
              aria-controls={modelsId}
              onClick={() => setAllModels(v => !v)}
            >
              {allModels ? "Show fewer" : `Show ${hiddenModels} more`}
            </button>
          ) : null}
        </>
      ) : null}

      {local ? (
        <div className={styles.field}>
          <label htmlFor={endpointId}>Daemon address</label>
          <input id={endpointId} type="text" value={endpoint} readOnly className={styles.readOnlyInput} />
          <p className={styles.fieldHint}>Change this with the comu.ollama.endpoint setting.</p>
        </div>
      ) : (
        <>
          <div className={styles.field}>
            <label htmlFor={keyId}>API key</label>
            <div className={styles.keyRow}>
              <input
                id={keyId}
                type={revealed ? "text" : "password"}
                value={key}
                autoComplete="off"
                spellCheck={false}
                placeholder={provider.hasCredential ? "A key is saved. Enter a new one to replace it." : "Paste your key"}
                onChange={event => setKey(event.target.value)}
              />
              {/*
                Reveal only ever shows what the user just typed. A stored key is never sent to the
                panel, so there is nothing here to reveal until they type something.
              */}
              <Button
                variant="ghost"
                small
                icon={revealed ? "close" : "search"}
                label={revealed ? "Hide the key" : "Show the key you typed"}
                aria-pressed={revealed}
                disabled={key.length === 0}
                onClick={() => setRevealed(v => !v)}
              />
            </div>
            <p className={styles.fieldHint}>
              Stored in the operating system keychain through VS Code, never in this panel and never in the repository.
            </p>
            {/*
              Destructive, so it sits with the key it deletes rather than at equal weight beside Save,
              where it used to be one misplaced click away.
            */}
            {provider.hasCredential ? (
              <div className={styles.removeRow}>
                <Button variant="ghost" small icon="close" className={styles.removeKey} onClick={onRemove}>
                  Remove key
                </Button>
              </div>
            ) : null}
          </div>

          <div className={styles.field}>
            <label htmlFor={endpointId}>Endpoint</label>
            <input
              id={endpointId}
              type="text"
              value={endpoint}
              spellCheck={false}
              onChange={event => setEndpoint(event.target.value)}
            />
          </div>
        </>
      )}

      {result ? (
        <p className={result.status === "CONNECTED" ? styles.testOk : result.status === "UNCHECKED" ? styles.testNote : styles.testFail} role="status">
          <Icon name={result.status === "CONNECTED" ? "check" : result.status === "UNCHECKED" ? "info" : "error"} size={12} />
          {result.status === "CONNECTED"
            ? `Reachable${result.latencyMs ? ` in ${result.latencyMs}ms` : ""}${result.model ? ` · ${result.model}` : ""}`
            : result.message || "Could not connect."}
        </p>
      ) : null}

      <div className={styles.actions}>
        {!local ? (
          <Button variant="primary" small icon="check" disabled={!key.trim()} onClick={() => onSave(key.trim(), endpoint.trim() || undefined)}>
            Save
          </Button>
        ) : null}
        <Button variant="secondary" small icon="sync" disabled={testing} onClick={() => onTest(key.trim() || undefined, endpoint.trim() || undefined)}>
          {testing ? "Testing…" : "Test connection"}
        </Button>
      </div>
    </section>
  );
}
