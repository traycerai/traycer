import { useEffect, useState } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatMigrationState } from "@/lib/epic-selectors";
import type { ChatMigrationSlice } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatMigrationProgress } from "@/components/epic-canvas/chat-migration-row-state";

/**
 * How long a run must still be going before anything says so: a run that
 * ends sooner, as most do, shows no window and leaves the row as it was.
 */
export const CHAT_MIGRATION_RUN_SHOW_AFTER_MS = 1000;

/**
 * When this app window first saw each run, by key, so the row and the
 * progress window count the same second whenever either mounts.
 */
const runFirstSeenAt = new Map<string, number>();

/**
 * The key of the run under way on the status lane's host, or `null`: none,
 * a quiet recheck of chats that could not be checked, or a host that never
 * sorts its chats. Unique across host processes and runs.
 */
export function chatMigrationRunKey(
  laneHostId: string | null,
  slice: Pick<ChatMigrationSlice, "generation" | "running">,
): string | null {
  const running = slice.running ?? null;
  if (laneHostId === null || slice.generation === null || running === null) {
    return null;
  }
  if (running.quiet || running.sortsChats === false) return null;
  return `${laneHostId}\u0000${slice.generation}\u0000${String(running.runId)}`;
}

/**
 * The key of the run under way once it has been going for
 * {@link CHAT_MIGRATION_RUN_SHOW_AFTER_MS}, or `null`. `onShown`, when given,
 * hears that moment for each key before this hook returns it; it must be
 * stable.
 */
export function useChatMigrationRun(
  onShown: ((key: string) => void) | null,
): string | null {
  const slice = useChatMigrationState();
  const laneHostId = useEpicSessionHostId();
  const key = chatMigrationRunKey(laneHostId, slice);
  const [shownKey, setShownKey] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return undefined;
    const now = Date.now();
    const firstSeen = runFirstSeenAt.get(key) ?? now;
    runFirstSeenAt.set(key, firstSeen);
    const timer = setTimeout(
      () => {
        onShown?.(key);
        setShownKey(key);
      },
      Math.max(0, firstSeen + CHAT_MIGRATION_RUN_SHOW_AFTER_MS - now),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [key, onShown]);
  return key !== null && shownKey === key ? key : null;
}

/**
 * How long the row says what a run just updated, once it ended with nothing
 * left over: a run that ends before it could show still says its result.
 * `0` shows nothing after a run (the row stays as it was).
 */
export const CHAT_MIGRATION_RESULT_SHOWN_MS: number = 5000;

/** The finished runs whose result this app window has shown for its time. */
const resultShownOver = new Set<string>();

const NO_RUNS_SEEN: ReadonlySet<number> = new Set();

/**
 * The key of the last finished run whose result the row says for a while,
 * or `null`: a run this binding saw under way (not a result restated on a
 * later open), that ended `done`, not a quiet recheck, and updated a chat.
 */
export function chatMigrationResultKey(
  laneHostId: string | null,
  slice: Pick<
    ChatMigrationSlice,
    "generation" | "lastFinished" | "seenRunning"
  >,
): string | null {
  const finished = slice.lastFinished;
  if (laneHostId === null || slice.generation === null || finished === null) {
    return null;
  }
  if (finished.outcome !== "done" || finished.quiet) return null;
  if ((finished.progress?.done ?? 0) === 0) return null;
  if (!(slice.seenRunning ?? NO_RUNS_SEEN).has(finished.runId)) return null;
  return `${laneHostId}\u0000${slice.generation}\u0000${String(finished.runId)}`;
}

/**
 * How many of the task's old chats are updated, for
 * {@link CHAT_MIGRATION_RESULT_SHOWN_MS} after a run this window saw ends
 * (`chatMigrationResultKey`), else `null`.
 */
export function useChatMigrationResultShown(): ChatMigrationProgress | null {
  const slice = useChatMigrationState();
  const laneHostId = useEpicSessionHostId();
  const key = chatMigrationResultKey(laneHostId, slice);
  const [, setShownOver] = useState(0);
  useEffect(() => {
    if (key === null || resultShownOver.has(key)) return undefined;
    const timer = setTimeout(() => {
      resultShownOver.add(key);
      setShownOver((count) => count + 1);
    }, CHAT_MIGRATION_RESULT_SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [key]);
  if (
    key === null ||
    resultShownOver.has(key) ||
    CHAT_MIGRATION_RESULT_SHOWN_MS <= 0
  ) {
    return null;
  }
  return slice.lastFinished?.progress ?? null;
}
