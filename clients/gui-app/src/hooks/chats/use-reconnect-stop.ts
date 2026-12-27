import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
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

interface StopAttempt {
  readonly request: DeferredStop;
  readonly snapshot: number | undefined;
  readonly clientActionId: string | null;
}

/** A press during an outage is about the turn on screen, never a later one. */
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
  const attempted = useRef<StopAttempt | null>(null);
  const snapshot = useStore(session, (state) =>
    request === null ? null : state.lastSendSnapshotRevision,
  );
  const send = useCallback(
    (target: DeferredStop) => {
      const live = session.getState();
      if (
        !target.current() ||
        live.activeTurn?.turnId !== target.turnId ||
        (live.activeTurn.status !== "running" &&
          live.activeTurn.status !== "starting") ||
        live.connectionStatus !== "open" ||
        connectionChatAccessVerdict(live).kind !== "allowed" ||
        Object.values(live.pendingActions).some(
          (action) => action.action === "stop",
        )
      )
        return null;
      const clientActionId = stop();
      attempted.current = {
        request: target,
        snapshot: live.lastSendSnapshotRevision,
        clientActionId,
      };
      return clientActionId;
    },
    [session, stop],
  );
  const canDefer = capturing && turnId !== null && auth !== undefined;
  const press = useCallback((): string | null => {
    if (!canDefer) return request === null ? stop() : send(request);
    const origin = auth.environmentCloud();
    if (session.getState().activeTurn?.turnId === turnId)
      setRequest({
        session,
        turnId,
        current: () => origin.onOriginSignIn(),
      });
    return null;
  }, [auth, canDefer, request, send, session, stop, turnId]);

  const obsolete =
    request !== null &&
    (refused ||
      request.session !== session ||
      request.turnId !== turnId ||
      !request.current());
  if (obsolete) setRequest(null);
  useEffect(() => {
    if (request === null) return;
    return session.subscribe((live) => {
      const attempt = attempted.current;
      if (attempt?.request !== request || attempt.clientActionId === null)
        return;
      if (Object.hasOwn(live.acceptedActions, attempt.clientActionId)) {
        setRequest(null);
        return;
      }
      // A snapshot that still carries this pending action predates a rejection.
      if (
        attempt.snapshot !== live.lastSendSnapshotRevision &&
        Object.hasOwn(live.pendingActions, attempt.clientActionId)
      )
        attempted.current = {
          ...attempt,
          snapshot: live.lastSendSnapshotRevision,
        };
    });
  }, [request, session]);
  useEffect(() => {
    if (!allowed || request === null) return;
    const previous = attempted.current;
    if (previous?.request === request && previous.snapshot === snapshot) return;
    send(request);
  }, [allowed, request, send, snapshot]);
  // Once connected, the tile's pending Stop gates both the control and outbox.
  return { press, canDefer, waiting: request !== null && !allowed };
}
