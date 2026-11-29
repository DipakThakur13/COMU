import { ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ActivityEntry } from "@comu/ui-state";
import { Icon } from "../primitives/index.js";
import { Row, StreamingMessage } from "./Rows.js";
import styles from "./chat.module.css";

export interface ConversationProps {
  entries: ActivityEntry[];
  elidedCount: number;
  streamingText?: string;
  expandedIds: string[];
  onToggle: (id: string) => void;
  busy: boolean;
  /** Shown when there is nothing yet: the first-run surface. */
  emptyContent?: ReactNode;
  onSaveCode?: (content: string, suggestedPath: string) => void;
  onOpenFile?: (path: string) => void;
  onRequestDiff?: (path: string) => void;
  onRewind?: (taskId: string) => void;
  onCopy?: (text: string) => void;
  /** What the latest turn took, shown at the end of its closing line. */
  turnFacts?: string;
}

/** A row's height as laid out, fractions included (see the note on the activity stream's twin). */
function measureRow(element: Element, entry: ResizeObserverEntry | undefined): number {
  return entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
}

/**
 * The conversation: one column, read top to bottom, every turn of it.
 *
 * Virtualised, because a long task is thousands of rows; each row measured, because an opened tool
 * call is much taller than a closed one. Follows the newest row while you are at the bottom and
 * stops the moment you scroll up, with a button to come back.
 */
export function Conversation({
  entries,
  elidedCount,
  streamingText,
  expandedIds,
  onToggle,
  busy,
  emptyContent,
  onSaveCode,
  onOpenFile,
  onRequestDiff,
  onRewind,
  onCopy,
  turnFacts
}: ConversationProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 28,
    overscan: 12,
    initialRect: { width: 320, height: 600 },
    getItemKey: index => entries[index]?.id ?? index,
    measureElement: measureRow
  });

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  }, []);

  const totalSize = virtualizer.getTotalSize();
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !following) return;
    el.scrollTop = el.scrollHeight;
  }, [entries.length, streamingText, following, totalSize]);

  if (entries.length === 0 && !streamingText) {
    return <div className={styles.conversation}>{emptyContent ? <div className={styles.empty}>{emptyContent}</div> : null}</div>;
  }

  const items = virtualizer.getVirtualItems();
  // The closing line of the latest turn, which the facts belong to.
  let lastEnd = -1;
  for (let i = entries.length - 1; i >= 0 && lastEnd < 0; i--) {
    if (entries[i].level === "outcome" && entries[i].category === "SYSTEM_EVENT") lastEnd = i;
    else if (entries[i].category === "USER_MESSAGE") break;
  }

  return (
    <div className={styles.conversation}>
      {elidedCount > 0 ? (
        <p className={styles.elided}>
          <Icon name="history" size={11} />
          {elidedCount.toLocaleString()} earlier {elidedCount === 1 ? "row" : "rows"} not shown
        </p>
      ) : null}
      <div ref={scrollRef} className={styles.scroller} onScroll={onScroll} role="log" aria-label="Conversation" aria-busy={busy}>
        <div className={styles.canvas} style={{ height: totalSize }}>
          <div className={styles.window} style={{ transform: `translateY(${items[0]?.start ?? 0}px)` }}>
            {items.map(item => {
              const entry = entries[item.index];
              if (!entry) return null;
              return (
                <div key={item.key} className={styles.item} data-index={item.index} ref={virtualizer.measureElement}>
                  <Row
                    entry={entry}
                    expanded={expandedIds.includes(entry.id)}
                    onToggle={onToggle}
                    onSaveCode={onSaveCode}
                    onOpenFile={onOpenFile}
                    onRequestDiff={onRequestDiff}
                    onRewind={onRewind}
                    onCopy={onCopy}
                    facts={item.index === lastEnd ? turnFacts : undefined}
                  />
                </div>
              );
            })}
          </div>
        </div>
        {streamingText ? <StreamingMessage text={streamingText} /> : null}
      </div>

      {!following ? (
        <button
          type="button"
          className={styles.jump}
          onClick={() => {
            setFollowing(true);
            const el = scrollRef.current;
            if (el) el.scrollTop = el.scrollHeight;
          }}
        >
          <Icon name="chevronDown" size={12} />
          Jump to latest
        </button>
      ) : null}
    </div>
  );
}
