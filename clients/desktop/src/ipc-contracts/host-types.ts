/**
 * Mirror the shared runner-host `LocalHostSnapshot` as plain data for
 * serialization through Electron's `contextBridge`.
 */
import type { LiveHostAvailability } from "@traycer-clients/shared/host-client/host-directory";
import type { HostListResponse } from "@traycer/protocol/host/host-status";

export interface DesktopLocalHostSnapshot {
  readonly hostId: string;
  readonly websocketUrl: string;
  readonly version: string;
  readonly pid: number;
  readonly systemHostName: string;
  readonly displayName: string;
}

/**
 * What `HostLifecycle` actually PUBLISHES - the identity above plus how well
 * that host is currently answering.
 *
 * Kept distinct from {@link DesktopLocalHostSnapshot}, which is the pid.json
 * identity shape and is produced by a parser that knows nothing about
 * reachability. Only the lifecycle - the one component that owns both the
 * probe and the liveness check - is entitled to stamp `availability`, so the
 * field is added exactly at that boundary rather than being defaulted by every
 * upstream reader.
 *
 * There is no `"unavailable"` member: absence of a host is carried by the
 * snapshot being `null`. `busy` exists so that a live-but-unresponsive host is
 * distinguishable from an absent one even when a probe times out.
 */
export interface DesktopPublishedHostSnapshot extends DesktopLocalHostSnapshot {
  readonly availability: LiveHostAvailability;
}

/**
 * The OS wake pulse (`RunnerHostEvent.systemResumed`). `screenLocked` is true
 * when the machine woke behind its lock screen: the person is not back until
 * the unlock, which sends a pulse of its own.
 */
export interface DesktopSystemWake {
  readonly screenLocked: boolean;
}

export interface DesktopTrayEpic {
  readonly epicId: string;
  readonly title: string;
  readonly subtitle: string;
}

export type DesktopTrayIndicatorState = "idle" | "active" | "attention";

/**
 * Desktop IPC re-export of the shared host-list / version-policy and
 * Devices & Sessions result contracts consumed by `auth-bridge.ts`. The
 * canonical definitions live in `@traycer-clients/shared/host-client/*` and
 * `@traycer-clients/shared/auth/devices-sessions-fetcher`; this file lets the
 * Electron preload bridge import them from `src/ipc-contracts/` (per the
 * preload boundary rule) rather than reaching into the shared package.
 */
export type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";

/**
 * Desktop IPC return shape for `RunnerHostInvoke.listRegisteredHosts`.
 * Extends `HostListFetchResult` with an internal `adoptedInFleetRevision`
 * stamped only when main reuses a verification-triggered read that its
 * selection fleet already adopted at that monotonic registry revision, so
 * `DesktopRunnerHost.fleetHoldsListing` can acknowledge that exact response
 * without issuing a duplicate `refreshHostFleet` and reject it as soon as a
 * newer fleet adoption publishes.
 */
type HostLookup =
  import("@traycer-clients/shared/host-client/ordered-directory").HostLookup;
export interface DesktopDirectory {
  readonly membership: import("@traycer-clients/shared/host-client/ordered-directory").DirectoryMembership;
  readonly coverageRevision?: number;
  readonly coversOmissions?: boolean;
  readonly complete: boolean;
  readonly decisions: readonly [
    string,
    (
      | Pick<Extract<HostLookup, { kind: "present" }>, "kind" | "observedAt">
      | Exclude<HostLookup, { kind: "present" }>
    ),
  ][];
}

export type DesktopHostListFetchResult = { readonly joined?: true } & (
  | {
      readonly kind: "ok";
      readonly response: HostListResponse;
      readonly directory?: DesktopDirectory;
      readonly identityKey?: string;
      readonly adoptedInFleetRevision?: number;
    }
  | { readonly kind: "unauthorized"; readonly status?: 401 | 403 }
  | { readonly kind: "network-error"; readonly discarded?: true }
);

/**
 * Main shares a registry poll across windows. The fleet port projects host IDs,
 * kind, team ownership and route. Leases still require transport evidence.
 *
 * `identityKey` is the signed-in user id captured when the FETCH STARTED, and
 * it is the whole fence. A renderer compares it against its own auth context
 * and drops a push belonging to another account. The main-process identity
 * GENERATION cannot serve here - it is a per-process counter with no meaning
 * in a renderer - so the account is named by the one key both sides can
 * compare, which is exactly the key `HostDirectoryService`'s injected
 * `authContextId()` already answers with. `null` means the fetch ran
 * signed-out.
 */
export type RegisteredHostsPush =
  | RegisteredHostsListing
  | {
      readonly identityKey: string | null;
      /** No rows and no account refresh. */
      readonly coverageLost: number;
      readonly fleetRevision?: never;
    };

export interface RegisteredHostsListing {
  readonly identityKey: string | null;
  readonly response: HostListResponse;
  readonly directory?: DesktopDirectory;
  readonly fleetRevision?: number;
}
export type {
  ListUserSessionsFetchResult,
  MintHostCredentialFetchResult,
  RetainedStepUpVerifyFetchResult,
  RevokeAllSessionsFetchResult,
  WhatsNewClaimFetchResult,
  WhatsNewRelease,
  RevokeUserSessionFetchResult,
  StepUpChallengeFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
export type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
export type {
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
export type { DeregisterHostFetchResult } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
export type {
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
} from "@traycer-clients/shared/platform/runner-host";
export type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
  SandboxDestroyGuard,
  SandboxListFetchResult,
  SandboxCostFetchResult,
  SandboxFetchResult,
  SandboxCostsFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxCancelWakeFetchResult,
  SandboxVerbFetchResult,
  SandboxVersionPolicyFetchResult,
  TraycerModelsFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
export type {
  VoiceAnswerFetchResult,
  VoiceAnswerRequest,
  VoiceAvailabilityFetchResult,
  VoiceSessionEndFetchResult,
  VoiceSessionMintFetchResult,
  VoiceSessionIndicator,
  VoiceSessionMintRequest,
  VoiceTrayAction,
} from "@traycer-clients/shared/host-client/voice-sessions";
export type {
  EnvironmentApiKeyReplaceRequest,
  EnvironmentApiKeyReplaceResult,
  EnvironmentProvidersFetchResult,
  SandboxGrantsFetchResult,
  TeamEnvironmentFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
export type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
