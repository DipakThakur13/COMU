import { useState } from "react";
import type { PanelHostCommand } from "@comu/ui-state";
import { BrandLockup, Caret, Icon } from "../primitives/index.js";
import { Menu, MenuItem } from "./PromptBox.js";
import styles from "./chat.module.css";

export interface TopBarProps {
  title: string;
  /** Whether a task is running, waiting for you, or neither: a chip beside the title. */
  activity?: "running" | "waiting";
  changeCount: number;
  hasDetails: boolean;
  onHistory: () => void;
  onNewConversation: () => void;
  onChanges: () => void;
  onDetails: () => void;
  onSettings: () => void;
  onHostCommand: (command: PanelHostCommand) => void;
}

/**
 * The bar across the top. Left: the conversations (history) and this one's name. Right: whether
 * COMU is working or waiting for you, the files it changed, a new conversation, settings, and a
 * menu for the rest. Progress itself is the conversation's job; the bar only says that there is.
 */
export function TopBar({ title, activity, changeCount, hasDetails, onHistory, onNewConversation, onChanges, onDetails, onSettings, onHostCommand }: TopBarProps) {
  const [open, setOpen] = useState(false);
  const pick = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <header className={styles.topBar}>
      <button type="button" className={styles.iconButton} title="Conversation history" aria-label="Conversation history" onClick={onHistory}>
        <Icon name="history" size={15} />
      </button>
      <h1 className={styles.title} title={title}>
        {title === "" ? <BrandLockup height={14} /> : title}
      </h1>
      {activity ? (
        <span className={styles.activityChip} data-activity={activity} role="status" aria-label={activity === "running" ? "Working" : "Waiting for you"}>
          {activity === "running" ? <Caret className={styles.activityCaret} /> : <span className={styles.activityDot} />}
          <span className={styles.activityText}>{activity === "running" ? "Working" : "Your turn"}</span>
        </span>
      ) : null}
      {changeCount > 0 ? (
        <button type="button" className={styles.changesChip} title="Files changed in this conversation" onClick={onChanges}>
          <Icon name="diff" size={11} />
          {changeCount}
        </button>
      ) : null}
      <span className={styles.barDivider} aria-hidden="true" />
      <button type="button" className={styles.iconButton} title="New conversation" aria-label="New conversation" onClick={onNewConversation}>
        <Icon name="plus" size={15} />
      </button>
      <button type="button" className={styles.iconButton} title="Settings" aria-label="Settings" onClick={onSettings}>
        <Icon name="settings" size={15} />
      </button>
      <div className={styles.menuAnchor}>
        <button
          type="button"
          className={styles.iconButton}
          title="More"
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          <Icon name="more" size={15} />
        </button>
        {open ? (
          <Menu label="More" onClose={() => setOpen(false)} alignEnd down>
            <MenuItem icon="diff" label={changeCount > 0 ? `Changed files (${changeCount})` : "Changed files"} onSelect={pick(onChanges)} />
            <MenuItem icon="info" label="Task details" detail={hasDetails ? undefined : "Nothing to show yet"} disabled={!hasDetails} onSelect={pick(onDetails)} />
            <MenuItem icon="history" label="Undo last turn" onSelect={pick(() => onHostCommand("comu.undoLastTurn"))} />
            <MenuItem icon="agent" label="MCP servers" onSelect={pick(() => onHostCommand("comu.mcp.showServers"))} />
            <MenuItem icon="plus" label="Open in new tab" onSelect={pick(() => onHostCommand("comu.openInNewTab"))} />
          </Menu>
        ) : null}
      </div>
    </header>
  );
}
