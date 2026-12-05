import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { AuthService } from "@/lib/auth/auth-service";
import { buildDefaultRemoteFetcher } from "../auth-bound-host-directory";

const S_HEX = "ab".repeat(32);

function listItem(pqPublicKey: string | null): HostListItem {
  return {
    hostId: "host-renderer-admission",
    displayName: "Remote",
    platform: "linux",
    kind: "personal",
    publicKey: S_HEX,
    ...(pqPublicKey === null ? {} : { pqPublicKey }),
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
  };
}

interface ClosableSession {
  readonly closeCalls: () => number;
  readonly session: IRemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >;
}

function heldKeylessSession(): ClosableSession {
  let closes = 0;
  const identity: RemoteSessionIdentity = {
    hostId: "host-renderer-admission",
    userId: "user-1",
    hostPublicKey: S_HEX,
    hostPqPublicKey: null,
    relayAttachUrl: "wss://relay.test/attach",
    authRecovery: "revalidate",
    authEpoch: "lease-1",
    openAuth: "session-grant-or-sign-in",
  };
  const view = acquireRemoteSession(
    identity,
    { proactiveWakeEligible: true },
    () => ({
      start: () => undefined,
      isClosed: () => closes > 0,
      isReady: () => true,
      isSilentFor: () => false,
      sendUnary: () => Promise.resolve({} as never),
      subscribe: () => {
        throw new Error("not exercised");
      },
      subscribeAtVersion: () => {
        throw new Error("not exercised");
      },
      subscribeWithParamsProvider: () => {
        throw new Error("not exercised");
      },
      subscribeWithParamsProviderAtVersion: () => {
        throw new Error("not exercised");
      },
      notifyBearerRotated: () => undefined,
      notifyCloudVerdictChanged: () => undefined,
      wake: () => undefined,
      forceReconnect: () => undefined,
      redialIfWaiting: () => undefined,
      onClosed: () => () => undefined,
      subscribeAvailabilityRecovered: () => () => undefined,
      subscribeReadinessLost: () => () => undefined,
      getMethodSupport: () => "unknown",
      getMethodSchemaVersion: () => null,
      subscribeMethodSupport: () => () => undefined,
      noiseSuite: () => 1,
      terminalFatal: () => null,
      close: () => {
        closes += 1;
      },
    }),
  );
  return { closeCalls: () => closes, session: view };
}

function fetcherFor(
  item: HostListItem,
  liveEra: () => { identity: string | null; credentialGeneration: number },
) {
  // Only the members the fetcher reads are given.
  const auth: Pick<
    AuthService,
    "isProjectingVerdictFor" | "fetchRegisteredHosts" | "currentAuthEra"
  > = {
    currentAuthEra: liveEra,
    isProjectingVerdictFor: () => false,
    fetchRegisteredHosts: () => Promise.resolve({ hosts: [item] }),
  };
  const runnerHost: Pick<IRunnerHost, "relayBaseUrl" | "fleetHoldsListing"> = {
    relayBaseUrl: "wss://relay.test/attach",
    fleetHoldsListing: () => false,
  };
  return buildDefaultRemoteFetcher(auth as never, runnerHost as never);
}

describe("the renderer's directory fetch admits host keys", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.restoreAllMocks();
  });

  it("closes an existing keyless session for a host and S the moment a fetched row first carries its K, and publishes that K", async () => {
    const held = heldKeylessSession();
    const key = pqKeyWire("renderer-admission");

    const outcome = await fetcherFor(listItem(key), () => ({
      identity: "user-1",
      credentialGeneration: 1,
    }))({
      identity: "user-1",
      credentialGeneration: 1,
    });

    expect(held.closeCalls()).toBe(1);
    if (outcome.kind !== "hosts" && outcome.kind !== "hosts-in-fleet") {
      throw new Error(`expected hosts, got ${outcome.kind}`);
    }
    expect(outcome.entries.map((entry) => entry.hostId)).toEqual([
      "host-renderer-admission",
    ]);
    expect(outcome.entries[0]).toMatchObject({ pqPublicKey: key });
  });

  it("holds no K, retires nothing and answers not-asked for a list whose era is no longer the live one", async () => {
    const held = heldKeylessSession();
    const key = pqKeyWire("renderer-admission-superseded");
    const fetcher = fetcherFor(listItem(key), () => ({
      identity: "user-1",
      credentialGeneration: 2,
    }));

    const outcome = await fetcher({
      identity: "user-1",
      credentialGeneration: 1,
    });

    expect(outcome.kind).toBe("not-asked");
    expect(held.closeCalls()).toBe(0);
    expect(acceptHostPqKeyForDial("host-renderer-admission", S_HEX, null)).toBe(
      true,
    );
  });
});
