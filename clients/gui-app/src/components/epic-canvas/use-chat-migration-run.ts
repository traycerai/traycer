import { useEffect, useState } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatMigrationState, useOpenEpicId } from "@/lib/epic-selectors";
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
 * a quiet recheck of chats that could not be checked. Unique across tasks, host processes and runs.
 */
export function chatMigrationRunKey(
  epicId: string,
  laneHostId: string | null,
  slice: Pick<ChatMigrationSlice, "generation" | "running">,
): string | null {
  const running = slice.running ?? null;
  if (laneHostId === null || slice.generation === null || running === null) {
    return null;
  }
  if (running.quiet) return null;
  return `${epicId}\u0000${laneHostId}\u0000${slice.generation}\u0000${String(running.runId)}`;
}

/**
 * Return null until {@link CHAT_MIGRATION_RUN_SHOW_AFTER_MS} has elapsed.
 * Keep `onShown` stable. It runs before the hook exposes the key.
 */
export function useChatMigrationRun(
  onShown: ((key: string) => void) | null,
): string | null {
  const slice = useChatMigrationState();
  const laneHostId = useEpicSessionHostId();
  const key = chatMigrationRunKey(useOpenEpicId(), laneHostId, slice);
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

// Keep the first display deadline per run for this window's lifetime so
// remounting the row cannot restart the result timer.
const resultSaidUntil = new Map<string, number>();

/** Whether run `key`'s result is still being said; its time starts the first time this is asked. */
function resultStillSaid(key: string): boolean {
  const now = Date.now();
  const until =
    resultSaidUntil.get(key) ?? now + CHAT_MIGRATION_RESULT_SHOWN_MS;
  resultSaidUntil.set(key, until);
  return now < until;
}

const NO_RUNS_SEEN: ReadonlySet<number> = new Set();

/**
 * Show a nonquiet, completed run only if this binding saw it running and
 * the task's updated count grew since then. Display the total, not the delta.
 */
export function chatMigrationResultKey(
  epicId: string,
  laneHostId: string | null,
  slice: Pick<
    ChatMigrationSlice,
    "generation" | "lastFinished" | "seenRunning" | "doneWhenSeen"
  >,
): string | null {
  const finished = slice.lastFinished;
  if (laneHostId === null || slice.generation === null || finished === null) {
    return null;
  }
  if (finished.outcome !== "done" || finished.quiet) return null;
  if (!(slice.seenRunning ?? NO_RUNS_SEEN).has(finished.runId)) return null;
  const doneWhenSeen = slice.doneWhenSeen?.get(finished.runId) ?? 0;
  if ((finished.progress?.done ?? 0) <= doneWhenSeen) return null;
  return `${epicId}\u0000${laneHostId}\u0000${slice.generation}\u0000${String(finished.runId)}`;
}

/**
 * For a run this window saw advance, show its finished progress for
 * {@link CHAT_MIGRATION_RESULT_SHOWN_MS} from the first lookup of the
 * qualifying result. Return `null` otherwise.
 */
export function useChatMigrationResultShown(): ChatMigrationProgress | null {
  const slice = useChatMigrationState();
  const laneHostId = useEpicSessionHostId();
  const key = chatMigrationResultKey(useOpenEpicId(), laneHostId, slice);
  const [, setSaidOver] = useState(0);
  const said =
    key !== null && CHAT_MIGRATION_RESULT_SHOWN_MS > 0 && resultStillSaid(key);
  // Draws the row again when the result's time is up, from wherever it is
  // now: a remount inside the time does not start it again.
  useEffect(() => {
    if (key === null) return undefined;
    const until = resultSaidUntil.get(key);
    if (until === undefined) return undefined;
    const timer = setTimeout(
      () => {
        setSaidOver((count) => count + 1);
      },
      Math.max(0, until - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [key]);
  return said ? (slice.lastFinished?.progress ?? null) : null;
}
