import { useState } from "react";
import type { PanelHostCommand } from "@comu/ui-state";
import { BrandLockup, Icon } from "../primitives/index.js";
import { Menu, MenuItem } from "./PromptBox.js";
import styles from "./chat.module.css";

export interface TopBarProps {
  title: string;
  /** Whether a task is running, waiting for you, or neither: a small light beside the title. */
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
 * The bar across the top: history on the left, the conversation's name, and on the right a new
 * conversation and a menu for everything else. Nothing here reports progress: that is the
 * conversation's job, and two places saying the same thing was half the old header.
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
        <Icon name="history" size={14} />
      </button>
      <h1 className={styles.title} title={title}>
        {title === "" ? <BrandLockup height={16} /> : title}
      </h1>
      {activity ? <span className={styles.activityLight} data-activity={activity} role="status" aria-label={activity === "running" ? "Working" : "Waiting for you"} /> : null}
      {changeCount > 0 ? (
        <button type="button" className={styles.changesChip} title="Files changed in this conversation" onClick={onChanges}>
          <Icon name="diff" size={11} />
          {changeCount}
        </button>
      ) : null}
      <button type="button" className={styles.iconButton} title="New conversation" aria-label="New conversation" onClick={onNewConversation}>
        <Icon name="plus" size={14} />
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
          <Icon name="more" size={14} />
        </button>
        {open ? (
          <Menu label="More" onClose={() => setOpen(false)} alignEnd down>
            <MenuItem icon="diff" label={changeCount > 0 ? `Changed files (${changeCount})` : "Changed files"} onSelect={pick(onChanges)} />
            <MenuItem icon="info" label="Task details" detail={hasDetails ? undefined : "Nothing to show yet"} disabled={!hasDetails} onSelect={pick(onDetails)} />
            <MenuItem icon="history" label="Undo last turn" onSelect={pick(() => onHostCommand("comu.undoLastTurn"))} />
            <MenuItem icon="agent" label="MCP servers" onSelect={pick(() => onHostCommand("comu.mcp.showServers"))} />
            <MenuItem icon="settings" label="Models and providers" onSelect={pick(onSettings)} />
            <MenuItem icon="plus" label="Open in new tab" onSelect={pick(() => onHostCommand("comu.openInNewTab"))} />
          </Menu>
        ) : null}
      </div>
    </header>
  );
}
