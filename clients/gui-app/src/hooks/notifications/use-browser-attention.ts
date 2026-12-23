import { weakMapMemoize } from "reselect";
import { useShallow } from "zustand/react/shallow";
import { useEffect, useRef } from "react";
import {
  useMergedNotificationSelector,
  useNotificationReadActions,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";

export interface BrowserAttentionTarget {
  readonly epicId: string;
  readonly hostId: string;
  readonly sessionId: string | null;
  readonly tabId: string | null;
}

const NO_ATTENTION: readonly MergedNotificationRow[] = [];

function browserKey(target: BrowserAttentionTarget): string {
  return JSON.stringify([
    target.hostId,
    target.epicId,
    target.sessionId,
    target.tabId,
  ]);
}

const byBrowser = weakMapMemoize((rows: readonly MergedNotificationRow[]) => {
  const index = new Map<string, MergedNotificationRow[]>();
  for (const row of rows) {
    if (
      row.hostKind !== "browser.human.needed" ||
      row.readAt !== null ||
      row.resolvedAt !== null ||
      row.originHostId === null ||
      row.payload?.kind !== "browserSession"
    )
      continue;
    const key = browserKey({ ...row.payload, hostId: row.originHostId });
    const group = index.get(key);
    if (group === undefined) index.set(key, [row]);
    else group.push(row);
  }
  return index;
});

export function useBrowserAttention(target: BrowserAttentionTarget): boolean {
  const key = browserKey(target);
  return useMergedNotificationSelector((rows) => byBrowser(rows).has(key));
}

/** Read the notice when its browser becomes the foreground surface. This
 * acknowledges attention only; it never resumes the parked automation. */
export function useConsumeBrowserAttention(
  target: BrowserAttentionTarget,
  active: boolean,
): void {
  const key = active ? browserKey(target) : null;
  const matchingRows = useShallow((rows: readonly MergedNotificationRow[]) =>
    key === null ? NO_ATTENTION : (byBrowser(rows).get(key) ?? NO_ATTENTION),
  );
  const rows = useMergedNotificationSelector(matchingRows);
  const { markAsRead } = useNotificationReadActions();
  const { epicId, hostId, sessionId, tabId } = target;
  const consumed = useRef(new Set<string>());
  const foreground = useRef(false);
  useEffect(() => {
    if (!active) {
      consumed.current.clear();
      foreground.current = false;
      return;
    }
    const consume = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus())
        return;
      for (const row of rows) {
        const occurrence = `${row.feedId}:${row.createdAt}`;
        if (consumed.current.has(occurrence)) continue;
        consumed.current.add(occurrence);
        markAsRead(row);
      }
    };
    const consumeOnForeground = () => {
      const nextForeground =
        document.visibilityState === "visible" && document.hasFocus();
      // Retry unread rows on a new foreground transition after a failed read.
      // Focus and visibility events can describe the same transition, so only
      // the first one clears attempted reads; ordinary rerenders also dedupe.
      if (nextForeground && !foreground.current) consumed.current.clear();
      foreground.current = nextForeground;
      consume();
    };
    const leaveForeground = () => {
      foreground.current = false;
    };
    consumeOnForeground();
    window.addEventListener("focus", consumeOnForeground);
    window.addEventListener("blur", leaveForeground);
    document.addEventListener("visibilitychange", consumeOnForeground);
    return () => {
      window.removeEventListener("focus", consumeOnForeground);
      window.removeEventListener("blur", leaveForeground);
      document.removeEventListener("visibilitychange", consumeOnForeground);
    };
  }, [active, rows, markAsRead, epicId, hostId, sessionId, tabId]);
}
