import { use, useEffect, useRef, useSyncExternalStore } from "react";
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

/**
 * A warm tab keeps its lane through a hide. A new or unparked lane already
 * runs a check on open. Only a return on the same lane needs a request here.
 */
export function useRetryChatMigrationOnReturn(epicId: string): void {
  const session = use(EpicSessionContext);
  const active = useEpicSurfaceActive();
  const onScreen = useSyncExternalStore(
    subscribeDocumentVisibility,
    isWindowOnScreen,
  );
  const shown = active && onScreen;
  const hidden = useRef<typeof session>(null);
  useEffect(() => {
    if (!shown) {
      hidden.current = session;
      return;
    }
    const returning = session !== null && hidden.current === session;
    hidden.current = null;
    if (!returning) return;
    const hostId = getEpicSessionHandleHostId(session);
    if (
      hostId === null ||
      !readHostMethodSupport(hostId, RETRY_CHAT_MIGRATION_METHOD)
    )
      return;
    const state = session.store.getState();
    if (state.chatMigrationRetryPending) return;
    if (
      getChatSessionRegistry().hasSessionWhere(
        epicId,
        (_id, host, handle, demand) => {
          if (host !== hostId || demand === 0) return false;
          const chat = handle.store.getState();
          const verdict = connectionChatAccessVerdict(chat);
          return (
            chat.fatalClose === null &&
            verdict.kind === "refused" &&
            verdict.code === "unchecked-unreachable"
          );
        },
      )
    )
      state.retryChatMigration();
  }, [epicId, session, shown]);
}
