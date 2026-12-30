import { useEffect, useEffectEvent, useReducer, useState } from "react";
import { processReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildHostStreamClient,
  hostStreamTransportKeyFor,
} from "@/hooks/host/use-host-stream-client-for";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostBinding } from "@/lib/host/runtime";
import { useStreamAuthRevalidatorOrNull } from "@/lib/host/stream-auth-revalidator";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useHostDoorState } from "@/stores/host/host-door-state-store";

/**
 * While `hostId`'s door state is nobody-signed-in, holds a started session to
 * that computer, so the surface drawing the state keeps it dialing on its
 * ladder: a sign-in there is seen at the next rung, and Try again has a wait to
 * bring to now. It is the session every other builder of this computer shares,
 * so the hold opens no second socket. Every surface that draws the state calls
 * it for exactly the computer it draws: the window, a tile, a Settings page.
 */
export function useHoldNobodySignedInSession(hostId: string | null): void {
  const entry = useHostDirectoryEntry(hostId);
  const nobodySignedIn = useHostDoorState(hostId)?.kind === "nobody-signed-in";
  useHoldStartedRemoteSession(
    nobodySignedIn ? entry : null,
    "nobody-signed-in",
  );
}

/**
 * Built like `useHostStreamClientBindingFor`'s client, except that it starts
 * the session: a surface can show this state after the session it was raised
 * on has closed, and nothing else may be dialing that computer. It dials only
 * a route that builder would dial, by the same transport key: a row confirmed
 * offline with no ready session lets the session go, and the hold takes it
 * again once the row is dialable. With no host runtime or runner host above
 * it, as in the window narrator's tree, it holds nothing.
 */
export function useHoldStartedRemoteSession(
  target: HostDirectoryEntry | null,
  holder: "nobody-signed-in" | "chat-copy-owner",
): void {
  const globalClient = useHostBinding()?.hostClient ?? null;
  const auth = useStreamAuthRevalidatorOrNull();
  const runnerHost = useRunnerHostOrNull();
  const userId = useRequestContextUserId(globalClient);
  const transportKey = hostStreamTransportKeyFor(target, userId);

  const ownerKey = remoteAwareOwnerIdentityKey(target, userId);
  const latestEntry = useEffectEvent(() => target);
  const [attempt, rebuild] = useReducer((n: number) => n + 1, 0);
  const [pacer] = useState(() => processReconnectEngine().createRebuildPacer());

  useEffect(() => {
    const entry = latestEntry();
    if (
      transportKey === null ||
      globalClient === null ||
      auth === null ||
      runnerHost === null ||
      userId === null ||
      entry === null ||
      !isRemoteHostDirectoryEntry(entry) ||
      entry.websocketUrl === null ||
      (holder === "chat-copy-owner" && entry.owner?.id !== userId)
    )
      return;
    const endpoint = { hostId: entry.hostId, websocketUrl: entry.websocketUrl };
    const client = buildHostStreamClient({
      target: entry,
      endpoint: () => endpoint,
      bearer: () => globalClient.getRequestContext()?.credentials ?? null,
      cloudAuthorized: () =>
        authorizesCloudCapability(useAuthStore.getState().status),
      authnBaseUrl: runnerHost.authnBaseUrl,
      auth,
      hostTokens: runnerHost.hostTokens,
      userId,
      proactiveWakeEligible: true,
      autoStart: true,
      watchHostTokens: true,
    });
    if (client === null) return;
    const release = () => client.close(`${holder}-hold-released`);
    // Door refusals already have their own retry ladder.
    if (holder === "nobody-signed-in") return release;
    pacer.markBuilt(Date.now(), ownerKey);
    let timer: number | undefined;
    const retry = () => {
      timer = window.setTimeout(rebuild, pacer.nextRebuildDelayMs(Date.now()));
    };
    const unsubscribe = client.onClosed(retry);
    if (client.isClosed()) retry();
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      release();
    };
  }, [
    attempt,
    auth,
    ownerKey,
    globalClient,
    holder,
    pacer,
    runnerHost,
    transportKey,
    userId,
  ]);
}
