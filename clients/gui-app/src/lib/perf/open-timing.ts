import { observeOpenStreams } from "@traycer-clients/shared/host-transport/open-timing";
import { appLogger } from "@/lib/logger";

type VisibleOutcome = "painted" | "empty";
type Outcome =
  | VisibleOutcome
  | "failed"
  | "timeout"
  | "superseded"
  | "pagehide";

interface ActiveOpen {
  epicId: string;
  chatId: string | null;
  finish: (outcome: Outcome, chatId: string | null) => void;
}

let active: ActiveOpen | null = null;

export function selectOpen(epicId: string | null, chatId: string | null): void {
  const start = performance.now();
  active?.finish("superseded", active.chatId);
  if (epicId === null) return;

  const openId = crypto.randomUUID();
  const elapsed = (): number => Math.round(performance.now() - start);
  let issueMs: number | null = null;
  let enqueueMs: number | null = null;
  let grantMs: number | null = null;
  let taskStateMs: number | null = null;
  // A task can mount several chats. Only the one that becomes visible
  // supplies the snapshot offset; a hidden chat must not win the race.
  const snapshots = new Map<string, number>();
  const hide = (): void => finish("pagehide", chatId);
  const timeout = window.setTimeout(() => finish("timeout", chatId), 90_000);
  window.addEventListener("pagehide", hide);
  const open = { epicId, chatId, finish };
  active = open;

  function finish(outcome: Outcome, visibleId: string | null): void {
    if (active !== open) return;
    active = null;
    observeOpenStreams(null);
    window.clearTimeout(timeout);
    window.removeEventListener("pagehide", hide);
    const shown = outcome === "painted" || outcome === "empty";
    const chatSnapshotMs =
      visibleId === null ? null : (snapshots.get(visibleId) ?? null);
    appLogger.info("[open-timing]", {
      openId,
      epicId,
      chatId: visibleId,
      kind: chatId === null ? "task" : "chat",
      outcome,
      taskReused: shown ? taskStateMs === null : null,
      chatReused: shown ? chatSnapshotMs === null : null,
      selectMs: 0,
      issueMs,
      enqueueMs,
      grantMs,
      taskStateMs,
      chatSnapshotMs,
      rowsPaintedMs: outcome === "painted" ? elapsed() : null,
    });
  }

  observeOpenStreams((task, chat) => {
    if (task !== epicId || (chatId !== null && chat !== chatId)) return;
    issueMs ??= elapsed();
    let ownsDial = false;
    return (event) => {
      if (active !== open) return;
      switch (event) {
        case "enqueue":
          if (enqueueMs !== null) return;
          ownsDial = true;
          enqueueMs = elapsed();
          break;
        case "grant":
          if (ownsDial) grantMs ??= elapsed();
          break;
        case "state":
          taskStateMs ??= elapsed();
          break;
        case "snapshot":
          if (chat !== null && !snapshots.has(chat))
            snapshots.set(chat, elapsed());
          break;
        case "failed":
          if (chat === chatId) finish("failed", chat);
          break;
      }
    };
  });
}

export function visibleChatOpen(
  epicId: string,
  chatId: string,
): ((outcome: VisibleOutcome) => void) | undefined {
  const open = active;
  if (
    open?.epicId !== epicId ||
    (open.chatId !== null && open.chatId !== chatId)
  )
    return;
  return (outcome) => open.finish(outcome, chatId);
}
