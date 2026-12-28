import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { use, useEffect, useRef, useSyncExternalStore } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useEpicSurfaceActive } from "@/components/epic-tabs/epic-surface-route-context";
import {
  isWindowOnScreen,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { connectionChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  readHostMethodSupport,
  useHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import {
  useChatMigrationRetryPending,
  useRetryChatMigration,
} from "@/lib/epic-selectors";

const RETRY_CHAT_MIGRATION_METHOD = "epic.retryChatMigration";

/** The chat migration's Try again, as a control offers it. */
export interface ChatMigrationRetry {
  /** The status lane's host serves Try again. */
  readonly available: boolean;
  /** A Try again sent on this binding has not been answered yet. */
  readonly pending: boolean;
  readonly onRetry: () => void;
}

/** Try again for the surrounding task, offered where its host serves it. */
export function useChatMigrationRetry(): ChatMigrationRetry {
  const pending = useChatMigrationRetryPending();
  const onRetry = useRetryChatMigration();
  const available = useHostSupportsMethod(
    useEpicSessionHostId(),
    RETRY_CHAT_MIGRATION_METHOD,
  );
  return { available, pending, onRetry };
}

type RetryOpportunity = "initial" | "recovery";

/** One recheck on first display for missing evidence, then one per return or reconnect. */
export function useRetryChatMigrationOnReturn(epicId: string): void {
  const session = use(EpicSessionContext);
  const hostId = useEpicSessionHostId();
  const active = useEpicSurfaceActive();
  const onScreen = useSyncExternalStore(
    subscribeDocumentVisibility,
    isWindowOnScreen,
  );
  const shown = active && onScreen;
  const supported = useHostMethodSupport(hostId, RETRY_CHAT_MIGRATION_METHOD);
  const cycle = useMaybeEpicStore((s) => s.statusCycle, 0);
  const generation = useMaybeEpicStore((s) => s.chatMigration.generation, null);
  const result = useMaybeEpicStore(readyResult, null);
  const previous = useRef<{
    epicId: string;
    session: typeof session;
    hostId: string | null;
    shown: boolean;
    cycle: number;
    generation: string | null;
    supported: boolean | null;
    pending: RetryOpportunity | null;
  } | null>(null);

  const bindingReady = shown && supported === true && result !== null;
  useEffect(() => {
    const last = previous.current;
    let pending: RetryOpportunity | null;
    if (
      last === null ||
      last.session !== session ||
      last.epicId !== epicId ||
      last.hostId !== hostId
    ) {
      pending = "initial";
    } else if (
      !last.shown ||
      last.cycle !== cycle ||
      (last.generation !== null && last.generation !== generation) ||
      (last.supported === false && supported === true)
    ) {
      pending = "recovery";
    } else {
      pending = last.pending;
    }
    const recovery = {
      epicId,
      session,
      hostId,
      shown,
      cycle,
      generation,
      supported,
      pending,
    };
    previous.current = recovery;
    if (
      !bindingReady ||
      pending === null ||
      session === null ||
      hostId === null
    )
      return;
    // The native task lane reports counts without individual chat IDs.
    // Only the chat's current connection can tell us which refusal it has.
    if (allChatsChecked(result)) {
      recovery.pending = null;
      return;
    }
    return watchUnchecked(session, hostId, pending, () => {
      if (
        getEpicSessionHandleHostId(session) !== hostId ||
        readyResult(session.store.getState()) !== result ||
        !readHostMethodSupport(hostId, RETRY_CHAT_MIGRATION_METHOD)
      )
        return;
      recovery.pending = null;
      session.store.getState().retryChatMigration();
    });
  }, [
    epicId,
    session,
    hostId,
    shown,
    cycle,
    generation,
    supported,
    result,
    bindingReady,
  ]);
}

// A pass that failed before listing the chats can report zero while the
// chat stream still has the previous run's unchecked verdict.
function allChatsChecked(result: ChatMigrationResult): boolean {
  return (
    result.outcome === "done" &&
    !result.kindlessAreUpdating &&
    result.counts.unchecked === 0
  );
}

// On first display a task can finish before the chat stream replaces a
// previous unreachable verdict. Watch for missing evidence without retrying
// the unreachable verdict until a genuine return or reconnect.
function awaitingVerdict(
  verdict: ChatAccessVerdict,
  opportunity: RetryOpportunity,
) {
  return (
    verdict.kind === "pending" ||
    (verdict.kind === "refused" &&
      (verdict.code === "updating" ||
        (opportunity === "initial" &&
          verdict.code === "unchecked-unreachable")))
  );
}

function watchUnchecked(
  session: OpenEpicStoreHandle,
  hostId: string,
  opportunity: RetryOpportunity,
  retryOnce: () => void,
): () => void {
  const registry = getChatSessionRegistry();
  const subscriptions: (() => void)[] = [];
  function clear() {
    for (const stop of subscriptions.splice(0)) stop();
  }
  const check = () => {
    clear();
    const task = session.store.getState();
    const retry = registry.hasSessionWhere(
      session.epicId,
      (chatId, host, handle, demand) => {
        if (host !== hostId || demand === 0) return false;
        const chat = handle.store.getState();
        if (chat.fatalClose !== null) return false;
        const verdict = connectionChatAccessVerdict(chat);
        if (awaitingVerdict(verdict, opportunity)) {
          subscriptions.push(
            handle.store.subscribe((now) => {
              if (
                now.fatalClose !== null ||
                !awaitingVerdict(connectionChatAccessVerdict(now), opportunity)
              )
                check();
            }),
          );
        }
        // The task can retract this chat before its own stream closes.
        // A list without a row is not a retraction.
        return (
          verdict.kind === "refused" &&
          (verdict.code === "unchecked-no-evidence" ||
            (opportunity === "recovery" &&
              verdict.code === "unchecked-unreachable")) &&
          chatRetractionReason(task, {
            chatId,
            hostId,
            ownerUserId: chat.access?.ownerUserId ?? chat.chat?.userId ?? null,
          }) === null
        );
      },
    );
    // A resolved sibling does not spend the return. Demand for the
    // unchecked chat can arrive later than its task's status.
    if (!retry) return;
    stop();
    clear();
    retryOnce();
  };
  const stop = registry.subscribe(check);
  check();
  return () => {
    stop();
    clear();
  };
}

function readyResult(state: OpenEpicState) {
  const { generation, result } = state.chatMigration;
  return state.hostTransportStatus === "open" &&
    state.hasCurrentStatusSnapshot &&
    state.artifactRecordMode !== null &&
    generation !== null &&
    !state.chatMigrationRetryPending &&
    // A generation's initial done/0 precedes the first state lead's run.
    result !== null &&
    result.runId > 0 &&
    result.outcome !== "updating"
    ? result
    : null;
}
