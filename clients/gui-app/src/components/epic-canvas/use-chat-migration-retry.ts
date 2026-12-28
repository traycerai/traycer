import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { use, useEffect, useRef, useSyncExternalStore } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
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

/** One request per warm return or recovery of the same task on this host. */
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
    pending: boolean;
  } | null>(null);

  const bindingReady = shown && supported === true && result !== null;
  useEffect(() => {
    const last = previous.current;
    const same =
      last !== null &&
      last.session === session &&
      last.epicId === epicId &&
      last.hostId === hostId;
    const recovery = {
      epicId,
      session,
      hostId,
      shown,
      cycle,
      generation,
      supported,
      pending:
        same &&
        (last.pending ||
          !last.shown ||
          last.cycle !== cycle ||
          (last.generation !== null && last.generation !== generation) ||
          (last.supported === false && supported === true)),
    };
    previous.current = recovery;
    if (
      !bindingReady ||
      !recovery.pending ||
      session === null ||
      hostId === null
    )
      return;
    const unreachable = new Set(
      result.uncheckedChatIds
        .filter((chat) => chat.reason === "unreachable")
        .map((chat) => chat.chatId),
    );
    if (unreachable.size === 0) {
      recovery.pending = false;
      return;
    }
    // Demand and the connection's verdict arrive independently. Listen only
    // while this return needs an answer, and only to the named open chats.
    return watchUnreachable(epicId, hostId, unreachable, (retry) => {
      if (
        getEpicSessionHandleHostId(session) !== hostId ||
        readyResult(session.store.getState()) !== result ||
        !readHostMethodSupport(hostId, RETRY_CHAT_MIGRATION_METHOD)
      )
        return;
      recovery.pending = false;
      if (retry) session.store.getState().retryChatMigration();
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

function awaitingVerdict(verdict: ChatAccessVerdict) {
  return (
    verdict.kind === "pending" ||
    (verdict.kind === "refused" && verdict.code === "updating")
  );
}

function watchUnreachable(
  epicId: string,
  hostId: string,
  unreachable: ReadonlySet<string>,
  settle: (retry: boolean) => void,
): () => void {
  const registry = getChatSessionRegistry();
  const subscriptions: (() => void)[] = [];
  function clear() {
    for (const stop of subscriptions.splice(0)) stop();
  }
  const check = () => {
    clear();
    let demanded = 0;
    const retry = registry.hasSessionWhere(
      epicId,
      (id, host, handle, demand) => {
        if (host !== hostId || !unreachable.has(id) || demand === 0)
          return false;
        demanded += 1;
        const chat = handle.store.getState();
        if (chat.fatalClose !== null) return false;
        const verdict = connectionChatAccessVerdict(chat);
        if (awaitingVerdict(verdict)) {
          subscriptions.push(
            handle.store.subscribe((now) => {
              if (
                now.fatalClose !== null ||
                !awaitingVerdict(connectionChatAccessVerdict(now))
              )
                check();
            }),
          );
        }
        return (
          verdict.kind === "refused" && verdict.code === "unchecked-unreachable"
        );
      },
    );
    if (!retry && (demanded === 0 || subscriptions.length > 0)) return;
    stop();
    clear();
    settle(retry);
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
