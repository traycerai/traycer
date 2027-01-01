import { ConfirmTurnStop } from "@/components/chat/confirm-turn-stop";
import {
  useExistingChatSessionHandle,
  useFollowedChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useInitialChatLanded } from "@/lib/epics/landed-initial-chats";
import type {
  OpeningStop,
  OpeningStopEntry,
} from "@/stores/chats/opening-stop";
import {
  readDraftOwnerLifetimeSnapshot,
  subscribeDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { UseNavigateResult } from "@tanstack/react-router";
import {
  EPIC_CREATE_INTENT_STREAM_METHOD,
  epicCreateIntentServerFrameSchema,
} from "@traycer/protocol/host/epic/create-intent-subscribe";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useInitialChatHandoffStore,
  confirmDraftStop,
  noteOpeningAnswer,
  type InitialChatHandoff,
  matchesOpeningSeed,
  selectInitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import { settleOpeningAnswer } from "@/components/home/hooks/use-landing-composer-actions";

/** A pre-chat intent has no tile to own its stream. Stay subscribed across placement. */
export function OpeningIntentStreams({
  navigate,
}: {
  readonly navigate: UseNavigateResult<string>;
}): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const rows = useInitialChatHandoffStore((state) => state.handoffs);
  const held = useInitialChatHandoffStore((state) => state.openingStops);
  if (userId === null) return null;
  return (
    <>
      {held.map(
        ({ stop }) =>
          stop.confirming &&
          stop.target.userId === userId && (
            <ConfirmTurnStop
              key={stop.id}
              open
              onOpenChange={(open) => {
                if (!open && stop.confirming) stop.finish(false);
              }}
              onConfirm={() => confirmDraftStop(stop)}
            />
          ),
      )}
      {held.map((entry) =>
        !entry.stop.confirming &&
        !entry.stop.queueCancelled &&
        !entry.stop.reserved &&
        entry.stop.target.userId === userId ? (
          <OpeningStopWatch
            key={entry.stop.id}
            entry={entry}
            navigate={navigate}
          />
        ) : null,
      )}
      {Object.values(rows).map((row) => {
        const { hostId, epicId, clientActionId, opening } = row;
        const intent = opening?.intent;
        if (
          row.userId !== userId ||
          hostId === null ||
          clientActionId === null ||
          row.status === "failed" ||
          intent === null ||
          intent === undefined ||
          (opening?.committed &&
            intent.kind !== "chat-committed" &&
            intent.kind !== "awaiting-sign-in")
        )
          return null;
        return (
          <OpeningIntentStream
            key={row.key}
            hostId={hostId}
            userId={userId}
            epicId={epicId}
            actionId={clientActionId}
            intentId={intent.intentId}
            navigate={navigate}
          />
        );
      })}
    </>
  );
}

function servesOpening(
  handle: ChatSessionStoreHandle | null,
  stop: OpeningStop,
): handle is ChatSessionStoreHandle {
  return (
    handle?.servingHostId === stop.target.hostId &&
    handle.userId === stop.target.userId
  );
}

function followsIntent(
  seed: InitialChatHandoff | null,
  intentId: string,
): boolean {
  return seed?.opening?.intent?.intentId === intentId;
}

function OpeningStopWatch({
  entry,
  navigate,
}: {
  readonly entry: OpeningStopEntry;
  readonly navigate: UseNavigateResult<string>;
}): ReactNode {
  const { stop, committed, intent } = entry;
  const { hostId, epicId, chatId, userId, clientActionId } = stop.target;
  const existing = useExistingChatSessionHandle(epicId, chatId, hostId);
  const landed = useInitialChatLanded(hostId, epicId, chatId);
  const seed = useInitialChatHandoffStore((state) => {
    const row = selectInitialChatHandoff(state, stop.target);
    return matchesOpeningSeed(stop.target, row) ? row : null;
  });
  const failed = seed?.status === "failed";
  useEffect(() => {
    if (failed) stop.finish(false);
  }, [failed, stop]);
  const parked = stop.parked;
  useEffect(() => {
    if (parked && servesOpening(existing, stop))
      stop.follow(existing.store.getState(), true);
  }, [existing, parked, stop]);
  if (failed || parked) return null;
  const confirmed = committed || landed || seed?.opening?.committed;
  if (stop.confirmed || confirmed || servesOpening(existing, stop))
    return (
      <FollowOpeningStop stop={stop} ready={confirmed || stop.readyForIdle()} />
    );
  if (intent && !followsIntent(seed, intent.intentId))
    return (
      <OpeningIntentStream
        hostId={hostId}
        userId={userId}
        epicId={epicId}
        actionId={clientActionId}
        intentId={intent.intentId}
        navigate={navigate}
      />
    );
  return null;
}

function FollowOpeningStop({
  stop,
  ready,
}: {
  readonly stop: OpeningStop;
  readonly ready: boolean;
}): ReactNode {
  const { epicId, chatId, hostId } = stop.target;
  const handle = useFollowedChatSessionHandle(epicId, chatId, hostId);
  useEffect(() => {
    if (!servesOpening(handle, stop)) return;
    const follow = () => stop.follow(handle.store.getState(), ready);
    follow();
    // A previous Stop may still own the only slot, including offscreen.
    return handle.store.subscribe((next, before) => {
      if (
        before.heldStop &&
        before.heldStop.opening !== stop &&
        !next.heldStop &&
        !stop.finished
      )
        follow();
    });
  }, [handle, stop, ready]);
  return null;
}

function OpeningIntentStream({
  hostId,
  userId,
  epicId,
  actionId,
  intentId,
  navigate,
}: {
  readonly hostId: string;
  readonly userId: string;
  readonly epicId: string;
  readonly actionId: string;
  readonly intentId: string;
  readonly navigate: UseNavigateResult<string>;
}): ReactNode {
  const lifetime = useSyncExternalStore(
    subscribeDraftOwnerLifetime,
    readDraftOwnerLifetimeSnapshot,
    readDraftOwnerLifetimeSnapshot,
  );
  const target = useHostDirectoryEntry(hostId);
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(target, auth);
  useEffect(() => {
    if (client === null || lifetime?.owner !== userId) return;
    const scope = { hostId, userId, epicId };
    const session = client.subscribe(EPIC_CREATE_INTENT_STREAM_METHOD, {
      intentId,
    });
    let active = true;
    session.onServerFrame((frame, binary) => {
      if (
        !active ||
        !draftOwnerLifetimeCurrent(lifetime) ||
        binary !== null ||
        useAuthStore.getState().profile?.userId !== userId
      )
        return;
      const parsed = epicCreateIntentServerFrameSchema.safeParse(frame);
      if (!parsed.success || parsed.data.kind === "pong") return;
      const { intent } = parsed.data;
      if (intent.intentId === intentId)
        noteOpeningAnswer(scope, actionId, { roomInfo: null, intent });
      const store = useInitialChatHandoffStore.getState();
      const row = selectInitialChatHandoff(store, scope);
      if (
        row?.opening?.intent?.intentId !== intentId ||
        intent.intentId !== intentId ||
        row.clientActionId !== actionId
      )
        return;
      void settleOpeningAnswer(
        row,
        { roomInfo: null, intent },
        () =>
          active &&
          draftOwnerLifetimeCurrent(lifetime) &&
          useAuthStore.getState().profile?.userId === userId,
        navigate,
      ).catch(() => {
        // Storage refused the answer. The saved intent remains subscribed.
      });
    });
    return () => {
      active = false;
      session.close();
    };
  }, [actionId, client, epicId, hostId, intentId, lifetime, navigate, userId]);
  return null;
}
