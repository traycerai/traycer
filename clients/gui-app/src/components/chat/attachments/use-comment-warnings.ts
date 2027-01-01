import { useCallback, useSyncExternalStore } from "react";
import {
  ANNOTATION_STALENESS_COPY,
  annotationStalenessHint,
} from "@traycer/protocol/host/agent/gui/annotation-card-text";

import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  browserSessionAcrossCoordinators,
  subscribeToBrowserSessionsCoordinators,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";

/** What someone reading attached comments has to know about them. */
export interface CommentWarnings {
  /** That a page has changed since; `null` while none is known to have. */
  readonly stale: string | null;
  /** How many marked elements were left out; `null` for none. */
  readonly dropped: string | null;
}

/**
 * Resolved across every open coordinator, not the surrounding sessions
 * context: an annotation taken on one host is attached to a chat that may be
 * pinned to another (see `browserSessionAcrossCoordinators`).
 */
export function useCommentWarnings(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): CommentWarnings {
  const readStale = useCallback(() => staleText(records), [records]);
  const stale = useSyncExternalStore(
    subscribeToBrowserSessionsCoordinators,
    readStale,
    () => null,
  );
  const dropped = records.reduce(
    (sum, record) => sum + record.droppedElementCount,
    0,
  );
  return { stale, dropped: dropped > 0 ? `${dropped} over budget` : null };
}

function staleText(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): string | null {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (record.source.kind !== "browser") continue;
    const session = browserSessionAcrossCoordinators(record.source.sessionId);
    const hint = annotationStalenessHint(
      record,
      session === null ? null : [session],
    );
    if (hint === null) continue;
    const copy = ANNOTATION_STALENESS_COPY[hint];
    counts.set(copy, (counts.get(copy) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts]
    .map(([copy, count]) =>
      records.length === 1 ? copy : `${copy} (${String(count)})`,
    )
    .join(" · ");
}
