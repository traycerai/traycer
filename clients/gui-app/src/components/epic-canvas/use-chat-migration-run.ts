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

/**
 * When each finished run's result stops being said, by key: set the first
 * time the row says it, and kept for the app window's life, so the result is
 * said once, for its time in all, whether the row stays, unmounts or comes
 * back (another task brought in front, then this one again).
 */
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
 * The key of the last finished run whose result the row says for a while,
 * or `null`: a run this binding saw under way (not a result restated on a
 * later open), that ended `done`, not a quiet recheck, and updated a chat
 * itself: the task's count grew from what it was when the run was first
 * seen. The line says the task's count, as the running line does.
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
 * How many of the task's old chats are updated, for
 * {@link CHAT_MIGRATION_RESULT_SHOWN_MS} after a run this window saw ends
 * (`chatMigrationResultKey`), else `null`.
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
