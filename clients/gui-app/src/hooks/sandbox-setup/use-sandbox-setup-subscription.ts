import { useCallback, useMemo } from "react";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  sandboxSetupSubscribeServerFrameSchema,
  type SandboxSetupSubscribeServerFrame,
} from "@traycer/protocol/host/sandbox-setup";
import {
  useSharedStreamSubscription,
  type SharedStreamSubscription,
  type SharedStreamSubscriptionRegistry,
} from "@/hooks/pr/shared-stream-subscription";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";

const subscriptions: SharedStreamSubscriptionRegistry<SandboxSetupSubscribeServerFrame> =
  new Map();
const joined = (): void => undefined;

export function useSandboxSetupSubscription(
  hostId: string,
  epicId: string,
  enabled: boolean,
) {
  const host = useHostDirectoryEntry(enabled ? hostId : null);
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(host, auth);
  const support = useStreamMethodSupportFor(client, "sandboxSetup.subscribe");
  const key = useMemo(
    () =>
      client === null
        ? null
        : JSON.stringify([client.instanceId, hostId, epicId]),
    [client, epicId, hostId],
  );
  const createSession = useCallback(() => {
    if (client === null) throw new Error("Could not load setup.");
    return openSetupTaskStream(client, epicId);
  }, [client, epicId]);
  return useSharedStreamSubscription({
    registry: subscriptions,
    sessionKey: key,
    hostId,
    enabled: enabled && support !== "unsupported" && client !== null,
    consumerLabel: "sandbox-setup",
    createSession,
    onConsumerJoined: joined,
  });
}

function openSetupTaskStream(
  client: IHostStreamClient<HostStreamRpcRegistry>,
  epicId: string,
): SharedStreamSubscription<SandboxSetupSubscribeServerFrame> {
  const session = client.subscribe("sandboxSetup.subscribe", {
    kind: "task",
    epicId,
  });
  const shared: SharedStreamSubscription<SandboxSetupSubscribeServerFrame> = {
    refCount: 0,
    unsubscribeFromStream: () => session.close(),
    sendRefresh: () =>
      session.sendClientFrame(
        { kind: "refresh", hasBinaryPayload: false },
        null,
      ),
    lastEvent: null,
    isTerminal: false,
    consumers: new Map(),
  };
  session.onServerFrame((envelope) => {
    const parsed = sandboxSetupSubscribeServerFrameSchema.safeParse(envelope);
    if (!parsed.success) return;
    shared.lastEvent = parsed.data;
    for (const consumer of shared.consumers.values()) consumer();
  });
  session.onStatusChange((status) => {
    if (status === "closed") shared.isTerminal = true;
  });
  return shared;
}
