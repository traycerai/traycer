import { useCallback, useMemo } from "react";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  sandboxSetupSubscribeServerFrameSchema,
  type SandboxSetupSubscribeOpenRequest,
  type SandboxSetupSubscribeServerFrame,
  type SandboxSetupTaskCard,
} from "@traycer/protocol/host/sandbox-setup";
import {
  useSharedStreamSubscription,
  type SharedStreamSubscription,
  type SharedStreamSubscriptionRegistry,
} from "@/hooks/pr/shared-stream-subscription";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";

export interface OriginatingVersionCard {
  readonly card: Extract<
    SandboxSetupTaskCard,
    { setupChat: object; versionId: string }
  >;
  readonly patch: string | undefined;
  readonly wasWaiting: boolean;
}

interface SetupStreamEvent {
  readonly frame: SandboxSetupSubscribeServerFrame;
  readonly originatingVersion: OriginatingVersionCard | null;
}

const subscriptions: SharedStreamSubscriptionRegistry<SetupStreamEvent> =
  new Map();
const joined = (): void => undefined;

export function useSandboxSetupSubscription(
  hostId: string,
  epicId: string,
  chatId: string | null,
  enabled: boolean,
) {
  const host = useHostDirectoryEntry(enabled ? hostId : null);
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(host, auth);
  const request = useMemo<SandboxSetupSubscribeOpenRequest>(
    () =>
      chatId === null
        ? { kind: "task", epicId }
        : { kind: "setup", epicId, chatId },
    [chatId, epicId],
  );
  const createSession = useCallback(() => {
    if (client === null) throw new Error("Setup needs a sandbox connection.");
    return openSandboxSetupSubscription(client, request);
  }, [client, request]);
  const subscription = useSharedStreamSubscription({
    registry: subscriptions,
    sessionKey:
      client === null
        ? null
        : JSON.stringify([client.instanceId, hostId, epicId, chatId]),
    enabled: enabled && client !== null,
    consumerLabel: "sandbox-setup",
    createSession,
    onConsumerJoined: joined,
  });
  return {
    ...subscription,
    lastEvent: subscription.lastEvent?.frame ?? null,
    originatingVersion: subscription.lastEvent?.originatingVersion ?? null,
  };
}

function openSandboxSetupSubscription(
  client: IHostStreamClient<HostStreamRpcRegistry>,
  request: SandboxSetupSubscribeOpenRequest,
): SharedStreamSubscription<SetupStreamEvent> {
  const session = client.subscribe("sandboxSetup.subscribe", request);
  const shared: SharedStreamSubscription<SetupStreamEvent> = {
    refCount: 0,
    unsubscribeFromStream: () => session.close(),
    sendRefresh: () => {
      session.sendClientFrame(
        { kind: "refresh", hasBinaryPayload: false },
        null,
      );
    },
    lastEvent: null,
    isTerminal: false,
    consumers: new Map(),
  };
  session.onServerFrame((envelope) => {
    const parsed = sandboxSetupSubscribeServerFrameSchema.safeParse(envelope);
    if (!parsed.success || parsed.data.kind !== request.kind) return;
    const frame = parsed.data;
    shared.lastEvent = {
      frame,
      originatingVersion: originatingSetupVersion(
        frame,
        shared.lastEvent?.originatingVersion ?? null,
      ),
    };
    for (const consumer of shared.consumers.values()) consumer();
  });
  return shared;
}

function originatingSetupVersion(
  frame: SandboxSetupSubscribeServerFrame,
  previous: OriginatingVersionCard | null,
): OriginatingVersionCard | null {
  if (frame.kind !== "setup") return null;
  const card = frame.state?.card;
  if (card === undefined || card === null) return previous;
  if (card.kind === "running") return null;

  const sameVersion =
    previous?.card.versionId === card.versionId ? previous : null;
  return {
    card,
    patch: frame.state?.scriptChange?.patch ?? sameVersion?.patch,
    wasWaiting: card.kind === "waiting" || sameVersion?.wasWaiting === true,
  };
}
