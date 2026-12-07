/**
 * probe/rt-p1 only (never merged). One relay session to a host, signed in as
 * the staging CLI's stored user, exposing exactly what the phone's
 * `HostPageConnection` needs: `loopbackGrant.create` / `.release` on the
 * session's messenger and `loopbackTunnel.open` on the same session's stream
 * client, so a grant and its streams share one RequestContext at the host.
 *
 * The transport options are `openTaskPlacement`'s (`internal/task-placement.ts`)
 * minus the placement methods. No token is printed or logged.
 */
import { randomUUID } from "node:crypto";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type {
  LoopbackGrantCreateResponse,
  LoopbackGrantReleaseResponse,
  LoopbackTunnelOpenRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import { readLeaseBearer } from "@traycer-clients/shared/auth/bearer-source";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  createRemoteHostTransport,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { RelayPassMintOutcome } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { config } from "../config";
import { resolveHostAuth } from "../internal/host-auth";
import { acquireCliSignIn } from "../internal/cli-host-tokens";
import { createCliStreamWebSocketFactory } from "../internal/cli-websocket";
import {
  readTaskCloud,
  readTaskHosts,
  type TaskCloud,
} from "../internal/task-placement";

const REQUEST_TIMEOUT_MS = 45_000;

export interface ProbeRelay {
  readonly hostRow: HostListItem;
  createGrant(epicId: string): Promise<LoopbackGrantCreateResponse>;
  releaseGrant(grantId: string): Promise<LoopbackGrantReleaseResponse>;
  openStream(request: LoopbackTunnelOpenRequest): IStreamSession;
  /** Row 9's in-harness cut: drops the relay socket; the session redials. */
  cutLink(reason: string): void;
  isReady(): boolean;
  close(): void;
}

export function assertStagingProbeTarget(): void {
  if (
    process.env.RT_PROBE_TARGET !== "staging" ||
    config.environment !== "staging" ||
    !config.authnBaseUrl.endsWith(".dev.traycer.ai") ||
    !config.relayBaseUrl.startsWith("wss://relay.dev.traycer.ai/")
  ) {
    throw new Error("rt probe: refusing to run against anything but staging");
  }
}

export async function openProbeRelay(hostId: string): Promise<ProbeRelay> {
  assertStagingProbeTarget();
  const auth = await resolveHostAuth("required");
  if (auth === null) throw new Error("rt probe: the staging CLI is signed out");
  const cloud: TaskCloud = await readTaskCloud(auth);
  const hosts = await readTaskHosts(cloud);
  const row = hosts.find((host) => host.hostId === hostId);
  if (row === undefined) {
    throw new Error("rt probe: that host is not in the signed-in user's list");
  }
  const userId = cloud.user.user.id;
  const entry = hostListItemToDirectoryEntry(row, config.relayBaseUrl);
  const lifetime = new AbortController();
  const signIn = await acquireCliSignIn(
    { authnBaseUrl: cloud.authnBaseUrl, userId, token: cloud.bearer() },
    lifetime.signal,
  );
  cloud.bindLease(signIn.lease);
  const hasSignIn = (): boolean =>
    !lifetime.signal.aborted && readLeaseBearer(signIn.lease) !== null;
  const transport = createRemoteHostTransport({
    hostId: row.hostId,
    userId,
    relayAttachUrl: config.relayBaseUrl,
    authnBaseUrl: cloud.authnBaseUrl,
    hostPublicKey: entry.publicKey,
    mintSignal: lifetime.signal,
    sendGrant: async (token, send, sequence, stillAsked) => {
      try {
        return await cloud.sendTask<RelayPassMintOutcome>({
          signal: lifetime.signal,
          bearer: token,
          send,
          isUnauthorized: (outcome) => outcome.kind === "sign-in-rejected",
          stillCurrent: stillAsked,
          recovery: async (run) => {
            const result = await sequence.spend(async (stillWanted) => {
              const outcome = await run(stillWanted);
              if (outcome === "refreshed") return "rotated";
              if (outcome === "adopted") return "adopted";
              if (outcome === "rejected") return "rejected";
              return "network-error";
            }, stillAsked);
            if (result === "rotated") return "refreshed";
            if (result === "adopted") return "adopted";
            if (result === "rejected") return "rejected";
            if (result === "spent") return "spent";
            return "unreachable";
          },
        });
      } catch {
        return {
          kind: "unreachable",
          provision: {
            kind: "unavailable",
            detail: "the relay grant could not be obtained",
            context: "",
          },
        };
      }
    },
    bearer: () => (hasSignIn() ? signIn.lease : null),
    cloudAuthorized: hasSignIn,
    beforeGrant: async (stillAsked) => {
      if (!stillAsked() || lifetime.signal.aborted) return false;
      const state = await cloud.synchronize();
      if (!stillAsked() || lifetime.signal.aborted) return false;
      return state === "valid" && hasSignIn();
    },
    hostTokens: signIn.tokens.remoteSource,
    // The probe never carries the desktop's jar sign-in to the host.
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: () => Promise.resolve(),
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
    auth: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: createCliStreamWebSocketFactory(),
    requestId: randomUUID,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: CLI_CLIENT_IDENTITY,
    proactiveWakeEligible: false,
  });
  if (transport === null) {
    lifetime.abort();
    signIn.dispose();
    throw new Error("rt probe: no remote transport for that host");
  }
  transport.session.start();
  const options = () => ({
    authority: {
      endpoint: entry,
      bearer: signIn.lease,
      abortSignal: AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]),
    },
    idempotencyKey: null,
    replayMustBeKeyed: false,
    requiredHostMethodVersion: null,
  });
  return {
    hostRow: row,
    createGrant: (epicId) =>
      transport.messenger.request("loopbackGrant.create", { epicId }, options()),
    releaseGrant: (grantId) =>
      transport.messenger.request(
        "loopbackGrant.release",
        { grantId },
        options(),
      ),
    openStream: (request) =>
      transport.streamClient.subscribe("loopbackTunnel.open", request),
    cutLink: (reason) => transport.session.forceReconnect(reason),
    isReady: () => transport.session.isReady(),
    close: () => {
      lifetime.abort();
      transport.session.close();
      retireAllRemoteSessions();
      signIn.dispose();
    },
  };
}
