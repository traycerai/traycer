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
  if (userId === null) return null;
  return Object.values(rows).map((row) => {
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
  });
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
