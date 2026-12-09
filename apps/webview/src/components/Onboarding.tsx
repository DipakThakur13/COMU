import type { ProviderConfig } from "@comu/protocol";
import type { ConversationListItem } from "@comu/ui-state";
import { Button, Icon, IconName } from "./primitives/index.js";
import styles from "./onboarding.module.css";

/**
 * Four ways in, as a starting point rather than a menu.
 *
 * Each fills the prompt box and leaves the cursor there. None of them sends: the point is to show
 * the shape of a useful request, and a prompt that runs itself surprises on the first click.
 */
const STARTERS: Array<{ label: string; detail: string; prompt: string; icon: IconName }> = [
  { label: "Fix the failing tests", detail: "Run the suite, find the cause, repair it", prompt: "Fix the failing tests in this repository.", icon: "verification" },
  { label: "Explain this codebase", detail: "Architecture, entry points, how it fits", prompt: "Analyse this codebase and explain its architecture and entry points.", icon: "folder" },
  { label: "Review recent changes", detail: "What on this branch looks risky", prompt: "Review the changes on this branch and tell me what looks risky.", icon: "diff" },
  { label: "Add verification", detail: "Tests for the core services", prompt: "Add automated verification for the core services in this repository.", icon: "check" }
];

export interface OnboardingProps {
  providers: ProviderConfig[];
  onSuggest: (prompt: string) => void;
  onOpenSettings: () => void;
  /** The folder's earlier conversations, newest first; the latest few are offered to go back to. */
  conversations?: ConversationListItem[];
  onOpenConversation?: (sessionId: string) => void;
  onShowHistory?: () => void;
}

function ago(iso: string, now = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/**
 * The home screen: what anyone sees before the first message.
 *
 * In order of what matters: get a model connected (nothing works without one), then ways to start,
 * then the conversations to go back to, then the keys worth knowing. Once a model is usable the
 * setup card steps aside rather than staying as furniture.
 */
export function Onboarding({ providers, onSuggest, onOpenSettings, conversations, onOpenConversation, onShowHistory }: OnboardingProps) {
  // A local provider needs no key but does need to be running: an unreachable daemon is not ready.
  const usable = providers.filter(p => (p.isLocal ? p.status === "CONNECTED" : p.hasCredential));
  const local = providers.find(p => p.isLocal);
  const needsSetup = providers.length > 0 && usable.length === 0;
  const recent = (conversations ?? []).filter(c => c.turns > 0 && !c.current).slice(0, 3);

  return (
    <div className={styles.wrap}>
      <header className={styles.hero}>
        <span className={styles.mark} aria-hidden="true">
          <Icon name="agent" size={20} />
        </span>
        <h2 className={styles.title}>What should we work on?</h2>
        <p className={styles.subtitle}>COMU plans a change, makes it and checks it, and asks before it writes.</p>
      </header>

      {needsSetup ? (
        <section className={styles.setup} aria-labelledby="comu-setup-title">
          <span className={styles.setupIcon}>
            <Icon name="settings" size={14} />
          </span>
          <div className={styles.setupText}>
            <h3 className={styles.setupTitle} id="comu-setup-title">
              Connect a model first
            </h3>
            <p className={styles.setupBody}>
              COMU does not resell inference: bring a provider key, or run a model locally. Keys stay in the operating system keychain.
            </p>
            <div className={styles.setupActions}>
              <Button variant="primary" small icon="settings" onClick={onOpenSettings}>
                Connect a provider
              </Button>
              {local ? (
                <Button variant="secondary" small onClick={onOpenSettings}>
                  Use {local.displayName}
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <section className={styles.section} aria-labelledby="comu-start-title">
        <h3 className={styles.sectionTitle} id="comu-start-title">
          Start with
        </h3>
        <ul className={styles.starters}>
          {STARTERS.map(starter => (
            <li key={starter.label}>
              <button type="button" className={styles.starter} title={starter.prompt} onClick={() => onSuggest(starter.prompt)}>
                <span className={styles.starterIcon}>
                  <Icon name={starter.icon} size={13} />
                </span>
                <span className={styles.starterText}>
                  <span className={styles.starterLabel}>{starter.label}</span>
                  <span className={styles.starterDetail}>{starter.detail}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {recent.length > 0 && onOpenConversation ? (
        <section className={styles.section} aria-labelledby="comu-recent-title">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle} id="comu-recent-title">
              Recent
            </h3>
            {onShowHistory ? (
              <button type="button" className={styles.sectionLink} onClick={onShowHistory}>
                All conversations
              </button>
            ) : null}
          </div>
          <ul className={styles.recent}>
            {recent.map(c => (
              <li key={c.sessionId}>
                <button type="button" className={styles.recentItem} onClick={() => onOpenConversation(c.sessionId)}>
                  <Icon name="history" size={12} className={styles.recentIcon} />
                  <span className={styles.recentTitle}>{c.title || "Untitled conversation"}</span>
                  <span className={styles.recentMeta}>{ago(c.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ul className={styles.keys} aria-label="Keys">
        <li>
          <kbd>Shift</kbd>
          <kbd>Tab</kbd>
          <span>permission</span>
        </li>
        <li>
          <kbd>@</kbd>
          <span>file</span>
        </li>
        <li>
          <kbd>/</kbd>
          <span>command</span>
        </li>
        <li>
          <kbd>Esc</kbd>
          <span>stop</span>
        </li>
      </ul>
    </div>
  );
}
