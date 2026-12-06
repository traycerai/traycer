import { useEffect, useState } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatMigrationState } from "@/lib/epic-selectors";
import type { ChatMigrationSlice } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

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
