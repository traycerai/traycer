/**
 * Client remote transport (Ticket T12) — a persistent, E2E-encrypted, multiplexed
 * session behind the same `IHostMessenger` / `IStreamClient` interfaces the local
 * transports implement, selected by `HostDirectoryEntry.kind === "remote"` -
 * and, for the server pool (`kind === "pool"`), the same session over a direct
 * `wss:` leg instead of the relay.
 *
 * The client↔host mux wire contract this transport speaks is documented for the
 * T11 host responder in `../host-client/REMOTE-TRANSPORT.md` and codified in
 * `@traycer/protocol/host-transport/mux`.
 */

export {
  createPoolHostTransport,
  createRemoteHostTransport,
  type CreatePoolTransportOptions,
  type CreateRemoteTransportOptions,
  type RemoteHostTransport,
} from "./create-remote-transport";
export {
  RemoteSession,
  HOST_STATUS_LIVENESS_PROBE,
  type RemoteSessionOptions,
  type IRemoteSession,
  type SessionLivenessProbe,
} from "./remote-session";
export { RemoteHostMessenger } from "./remote-host-messenger";
export { RemoteStreamClient } from "./remote-stream-client";
export {
  acquireRemoteSession,
  hasReadyRemoteSession,
  hasBorrowableRemoteSession,
  tryAcquireReadyRemoteSession,
  type BorrowedRemoteSession,
  // Part of the public surface since the borrower hands it back on
  // `BorrowedRemoteSession.identity` - a consumer that stamps an observation
  // with which connection answered needs to be able to name the type.
  type RemoteSessionIdentity,
  // `acquireRemoteSession` is exported above and requires a policy, so the
  // policy type is part of the same public surface.
  type RemoteSessionAcquirePolicy,
  remoteSessionCacheKey,
  retireAllRemoteSessions,
  wakeHeldRemoteSessions,
  subscribeRemoteSessionReadiness,
  resetRemoteSessionReadinessListenersForTest,
} from "./active-remote-sessions";
export {
  RELAY_WAKE_PROBE_TIMEOUT_BACKGROUNDED_MS,
  WAKE_FORCE_RECONNECT_AFTER_BACKGROUND_MS,
} from "./config";
export {
  mintAttachGrantViaHttp,
  createAttachGrantProvider,
  createSandboxAttachGrantProvider,
  type SandboxAttachGrantSource,
  type AttachGrant,
  type AttachGrantResult,
  type AttachGrantProvider,
  type AttachGrantProvision,
} from "./grant-client";
export {
  decodeHostPublicKey,
  InvalidHostPublicKeyError,
} from "./noise-channel";
export {
  MuxFrameType,
  QosClass,
  MuxFlags,
  CURRENT_MUX_VERSION,
  NOISE_PROLOGUE,
  type MuxFrame,
  type SessionOpenPayload,
  type SessionOpenAckPayload,
} from "@traycer/protocol/host-transport/mux";
export {
  poolSessionPresence,
  type PoolSessionPresence,
} from "./pool-session-presence";
export {
  HostTunnelUnsupportedStreamError,
  openEgressTunnel,
  openHostTunnel,
  openLoopbackSessionTunnel,
  type HostTunnel,
  type HostTunnelHandlers,
  type HostTunnelResetReason,
  type TunnelStreamClient,
} from "./tunnel-client";
