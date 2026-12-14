import { createAccountReads } from "./ui/settings/accountReads";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/client-identity";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  fetchRegisteredHostsViaHttpWithSignal,
  hostListItemToDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  createRemoteHostTransport,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import type { Account } from "./client";
import { createComputer } from "./live/computer";

export function accountFor({
  authnBaseUrl,
  relayBaseUrl,
  userId,
  token,
  forget,
}: {
  authnBaseUrl: string;
  relayBaseUrl: string;
  userId: string;
  token: string;
  forget: () => Promise<void>;
}): Account {
  const lifetime = new AbortController();
  const active = () => !lifetime.signal.aborted;
  const source = {
    identity: { userId },
    getBearerToken: () => {
      if (!active()) throw new Error("Sign in again.");
      return token;
    },
  };
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    signIn: (id) => (active() && id === userId ? token : null),
    mint: (hostId, signIn, signal) =>
      mintHostTokenViaHttp(authnBaseUrl, hostId, signIn, signal),
    now: Date.now,
  });

  async function directory() {
    if (!active()) throw new Error("Sign in again.");
    const result = await fetchRegisteredHostsViaHttpWithSignal(
      authnBaseUrl,
      token,
      lifetime.signal,
    );
    if (result.kind === "unauthorized" || !active())
      throw new Error("Sign out and sign in again.");
    if (result.kind !== "ok")
      throw new Error("Couldn’t load computers. Try again.");
    return result.response.hosts
      .filter(
        (row) =>
          row.kind !== "sandbox" &&
          row.owner?.kind === "user" &&
          row.owner.id === userId &&
          row.status.connectivity === "connectable",
      )
      .map((row) => hostListItemToDirectoryEntry(row, relayBaseUrl));
  }

  return {
    userId,
    async computers() {
      return (await directory()).map((row) => ({
        hostId: row.hostId,
        name: row.label,
      }));
    },
    async connect(hostId) {
      const entry = (await directory()).find((row) => row.hostId === hostId);
      if (!entry || !active())
        throw new Error("That computer is no longer available.");
      let confirmed = opensReleasedWay(entry, userId);
      const transport = createRemoteHostTransport({
        userId,
        hostId,
        authnBaseUrl,
        relayAttachUrl: relayBaseUrl,
        hostPublicKey: entry.publicKey,
        hostPqPublicKey: entry.pqPublicKey,
        bearer: () => (active() ? source : null),
        cloudAuthorized: active,
        hostTokens,
        mintSignal: lifetime.signal,
        opensReleasedWay: () => active() && confirmed,
        confirmRowBeforeSignIn: (attach) =>
          confirmRowWithin(async (stillWaiting) => {
            confirmed = false;
            const row = (await directory()).find(
              (item) => item.hostId === hostId,
            );
            if (
              stillWaiting() &&
              row &&
              row.publicKey === entry.publicKey &&
              row.pqPublicKey === entry.pqPublicKey
            ) {
              confirmed = opensReleasedWay(row, userId);
            }
          }, attach),
        door: null,
        showsNobodySignedIn: false,
        onState: () => undefined,
        auth: null,
        clock: null,
        rpcRegistry: hostRpcRegistry,
        streamRegistry: hostStreamRpcRegistry,
        webSocketFactory: createWhatwgStreamWebSocketFactory(),
        requestId: () => globalThis.crypto.randomUUID(),
        evidence: NO_TRANSPORT_EVIDENCE,
        clientIdentity: {
          kind: "mobile",
          compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
          appVersion: "0.1.0-local",
        },
        proactiveWakeEligible: true,
      });
      if (transport === null) throw new Error("Couldn’t verify this computer.");
      return {
        ...createComputer(transport, hostId, userId, entry.label),
        accountReads: createAccountReads(authnBaseUrl, token, lifetime.signal),
      };
    },
    async signOut() {
      lifetime.abort();
      retireAllRemoteSessions();
      await Promise.all([hostTokens.forgetUser(userId), forget()]);
    },
  };
}
