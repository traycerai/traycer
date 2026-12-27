import { useCallback, useEffect, useRef, useState } from "react";
import { useHostBinding } from "@/lib/host";
import {
  connectionChatAccessVerdict,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";

interface DeferredStop {
  readonly session: ChatSessionStoreHandle["store"];
  readonly turnId: string;
  readonly current: () => boolean;
}

/** A press during an outage is about the turn on screen, never a later one.
 * Hold the outbox until that turn leaves, including the gap before Stop's ack. */
export function useReconnectStop(input: {
  readonly session: ChatSessionStoreHandle["store"];
  readonly turnId: string | null;
  readonly capturing: boolean;
  readonly allowed: boolean;
  readonly refused: boolean;
  readonly stop: () => string | null;
}) {
  const { session, turnId, capturing, allowed, refused, stop } = input;
  const auth = useHostBinding()?.auth;
  const [request, setRequest] = useState<DeferredStop | null>(null);
  const canDefer = capturing && turnId !== null && auth !== undefined;
  const press = useCallback((): string | null => {
    if (!canDefer) return stop();
    const origin = auth.environmentCloud();
    if (session.getState().activeTurn?.turnId === turnId)
      setRequest({
        session,
        turnId,
        current: () => origin.onOriginSignIn(),
      });
    return null;
  }, [auth, canDefer, session, stop, turnId]);

  const attempted = useRef<DeferredStop | null>(null);
  const obsolete =
    request !== null &&
    (refused ||
      request.session !== session ||
      request.turnId !== turnId ||
      !request.current());
  if (obsolete) setRequest(null);
  useEffect(() => {
    if (!allowed || request === null || attempted.current === request) return;
    const live = session.getState();
    if (
      !request.current() ||
      live.activeTurn?.turnId !== request.turnId ||
      live.connectionStatus !== "open" ||
      connectionChatAccessVerdict(live).kind !== "allowed"
    )
      return;
    attempted.current = request;
    stop();
  }, [allowed, request, session, stop]);
  return { press, canDefer, waiting: request !== null };
}
