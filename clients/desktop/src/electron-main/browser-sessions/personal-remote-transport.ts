import { randomUUID } from "node:crypto";
import type { FirstPartyClientIdentity } from "@traycer/protocol/framework/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import type { BrowserSessionsTransportDeps } from "./browser-sessions-transport";

const streamWebSocketFactory = createWhatwgStreamWebSocketFactory();

/**
 * A view onto main's one relay session to a personal remote computer for one
 * account. The session itself is shared per `(host, account)` by the remote
 * session cache, so every main-process consumer of that computer - the jar
 * stream and the real tabs' tunnels - rides the same connection; `close()`
 * releases only the caller's view.
 */
export function acquirePersonalRemoteTransport(
  target: RemoteHostDirectoryEntry,
  userId: string,
  deps: BrowserSessionsTransportDeps,
  clientIdentity: FirstPartyClientIdentity,
): RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry> | null {
  if (target.websocketUrl === null) return null;
  return createRemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>({
    hostId: target.hostId,
    userId,
    relayAttachUrl: target.websocketUrl,
    authnBaseUrl: deps.authnBaseUrl(),
    hostPublicKey: target.publicKey,
    hostPqPublicKey: target.pqPublicKey,
    bearer: deps.bearer,
    hostTokens: deps.hostTokens,
    opensReleasedWay: () => {
      const row = deps.liveRow();
      return row !== null && opensReleasedWay(row, userId);
    },
    // A read that committed has moved the row `liveRow` reads; a failed
    // read, or none by the ceiling, leaves the row last read.
    confirmRowBeforeSignIn: (attach) =>
      confirmRowWithin(deps.confirmRow, attach),
    door: null,
    showsNobodySignedIn: false,
    onState: ignoreHostTokenState,
    cloudAuthorized: deps.cloudAuthorized,
    auth: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: streamWebSocketFactory,
    requestId: () => randomUUID(),
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity,
    // The jar stream re-snapshots on replay, and a tunnel closes itself on a
    // reconnect, so the wake sweep may probe it.
    proactiveWakeEligible: true,
  });
}

/** Main draws no state of a host; the renderer's own connections raise it. */
function ignoreHostTokenState(): void {}
