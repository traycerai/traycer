import {
  NO_TRANSPORT_EVIDENCE,
  type TransportEvidenceReporter,
} from "@traycer-clients/shared/host-selection/transport-evidence";
import type {
  SelectionIncompatibility,
  SelectionTransportKind,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { z } from "zod";
import { cursorStreamRegistry } from "./cursor-stream-registry";
import { staticKeyHex } from "../../../test-fixtures/pq-public-keys";
import { deflateSync } from "fflate";
import {
  checkCompatibility,
  defineFallbackMethodDegrade,
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  defineUpgradePath,
  defineVersionedRpcRegistry,
  HOST_RESTARTING_FATAL_CODE,
  HOST_STOPPING_FATAL_CODE,
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  UNARY_CAPABILITY_HOST_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type FatalErrorDetails,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  CLIENT_CAPABILITY_FINAL_STOP,
  CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1,
  CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1,
  CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
  CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1,
} from "@traycer/protocol/framework/ws-protocol";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { draftsSubscribeV10 } from "@traycer/protocol/host/drafts/index";
import {
  SESSION_CLOSED_FATAL_CODE,
  SESSION_NOT_READY_FATAL_CODE,
  STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
  STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP,
  STREAM_CAPABILITY_HOST_CREDENTIAL_STATE_UPDATES,
  STREAM_CAPABILITY_CREDENTIAL_UPDATE,
  STREAM_CAPABILITY_MUX_V1,
} from "@traycer/protocol/framework/stream-ws-protocol";
import {
  RemoteTrafficAccounting,
  type RemoteTrafficSnapshot,
} from "@traycer/protocol/host-transport/remote/traffic-accounting";
import {
  PACED_INBOUND_CREDIT_GRANT_BATCH,
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
  decodeMuxFrame,
  encodeMuxFrame,
  encodedSubscribeStreamId,
  SESSION_CAPABILITY_BODY_COMPRESSION,
  FINE_INITIAL_BULK_SEND_CREDITS,
  SESSION_CAPABILITY_PACED_CREDITS,
  FINE_INBOUND_CREDIT_GRANT_BATCH,
  SESSION_CAPABILITY_FINE_CREDITS,
  SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CAPABILITY_TUNNEL_STREAMS,
  OPEN_AUTHZ_SESSION_GRANT_VERSION,
  type EncodeMuxFrameInput,
  type MuxFrame,
  type MuxFrameTypeValue,
  type QosClassValue,
} from "@traycer/protocol/host-transport/mux";
import {
  STATUS_ONLY_FLOOR_MANIFEST,
  STATUS_ONLY_METHOD,
} from "@traycer/protocol/host/status-only-floor";
import { loopbackTunnelOpenForSessionV10 } from "@traycer/protocol/host/loopback-tunnel";
import {
  isTargetAnswer,
  IdempotencyKeyUnsupportedError,
  wasRequestNotSent,
  wasUpdateRestartRefusedBeforeEntry,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import {
  createReleasedHostMemory,
  processReleasedHosts,
  type ReleasedHostMemory,
} from "../../released-sign-on";
import {
  clockCanMakeValidBearersLookExpired,
  type ServerClockSkewSignal,
  type ServerClockState,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import {
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
  type HostRequestOptions,
} from "../../host-messenger";
import { createRetryingMessenger } from "../../retrying-messenger";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "../../negotiated-manifest-registry";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { HostTokenSessionRevalidator } from "@traycer-clients/shared/auth/host-token-lease";
import type { DialPriority } from "../../dial-priority";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
} from "../../ws-stream-factory";
import {
  BULK_CHUNK_SIZE_BYTES,
  ChunkReassembler,
  encodeMuxMessageBody,
  nextSeqValue,
  OutboundChunkSource,
  type OutboundMessage,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  acquireRemoteSession,
  type RemoteSessionIdentity,
} from "../active-remote-sessions";
import { RemoteDialDemand } from "../remote-dial-demand";
import {
  HOST_STATUS_LIVENESS_PROBE,
  readRemoteTrafficDebugClosedSessions,
  readRemoteTrafficDebugSnapshots,
  REMOTE_TRAFFIC_DEBUG_STORAGE_KEY,
  RemoteSession,
  type RemoteSessionOptions,
} from "../remote-session";
import { LocalStreamAdmission } from "../local-stream-admission";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import {
  RemoteSession as ProtocolRemoteSession,
  type LocalCarrierExit,
  type LocalPreparedStreamOpen,
  type LocalSessionOptions,
  type RemoteSessionEvidence as ProtocolRemoteSessionEvidence,
} from "@traycer/protocol/host-transport/remote/session";
import type { RemoteSessionAuth } from "@traycer/protocol/host-transport/remote/auth";
import { RemoteStreamClient } from "../remote-stream-client";
import { EpicStateStreamClient } from "../../epic-state-stream-client";
import { RemoteHostMessenger } from "../remote-host-messenger";
import {
  hostDoorStateOfRefusal,
  type HostDoorObserver,
  type HostDoorStateKind,
} from "../../host-door-state";
import {
  getNegotiatedStreamMethodVersion,
  resetNegotiatedStreamVersions,
} from "../../negotiated-stream-version-registry";
import { LogicalStream } from "../logical-stream";
import { jitteredBackoffFor } from "@traycer/protocol/host-transport/backoff";
import {
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RECONNECT_FIRST_SPREAD_MS,
  RECONNECT_INITIAL_BACKOFF_MS,
  RECONNECT_MAX_BACKOFF_MS,
  RECONNECT_STABLE_RESET_MS,
  RESTORE_STALL_LOG_AFTER_MS,
  RELAY_WAKE_PROBE_TIMEOUT_MS,
  REASSEMBLY_PROGRESS_TIMEOUT_MS,
  SESSION_LIVENESS_PROBE_TIMEOUT_MS,
  SESSION_SILENCE_TIMEOUT_MS,
  UNARY_RESPONSE_TIMEOUT_MS,
} from "../config";
import {
  signalsBackoff,
  type StreamCloseReason,
  type StreamFrameEnvelope,
} from "../../i-stream-session";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  liveLegacyDraftFrame,
  releasedDraftWireCases,
  releasedLegacyDraftFrame,
} from "@traycer-clients/shared/test-fixtures/released-draft-wire";
import type { BrowserSessionsClientFrame } from "@traycer/protocol/host/browser/contracts";
import { BrowserSessionsStreamClient } from "../../browser-sessions-stream-client";
import { WorktreeDeleteBatchStreamClient } from "../../worktree-delete-batch-stream-client";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import {
  emptyStreamRegistry,
  FakeRelayHost,
  FakeSocket,
  credentialUpdateOf,
  subscribeOf,
} from "./fake-relay-host";
import { SessionImportRunClient } from "../../session-import-run-client";
import { NoiseChannel } from "@traycer/protocol/host-transport/remote/noise-channel";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  createHostRpcTierPlan,
  decideHostRpcDispatch,
  HOST_UNARY_RPC_ROUTES,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { accountWideManifestFixtures } from "@traycer-clients/shared/test-fixtures/account-wide-manifest";
import {
  admitTaggedRemoteOpen,
  CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
  TAGGED_HOST_ADMISSION_FIXTURES,
} from "@traycer-clients/shared/test-fixtures/tagged-host-admission";

// Integration-style tests for the session lifecycle edges a cold audit found
// unrecoverable: an UNAUTHORIZED session fatal (the wake-time expired-bearer
// case) must revalidate + redial rather than brick the session; a genuinely
// terminal fatal must FIRE `onClosed` so owners can rebuild; and a ready
// boundary re-reached after a drop must surface availability-recovered
// evidence. The fake below implements the REAL wire: relay attach_ack, a real
// responder-side Noise-NK handshake, and mux frame encode/decode - so the
// session under test runs its full production connect path (only the network
// and the grant/authn HTTP are faked).
//
// Timing: the session's reconnect backoff starts at 1s (config.ts), so every
// recovery assertion waits with an explicit generous budget rather than
// vitest's 1s `waitFor` / 5s per-test defaults.

const WAIT = { timeout: 10_000, interval: 50 } as const;
const TEST_BUDGET_MS = 15_000;

function beginFakeNoiseClock(): () => Promise<void> {
  vi.useFakeTimers();
  countWebCrypto();
  return async () => {
    await settleNoise();
    vi.useRealTimers();
    vi.restoreAllMocks();
  };
}

async function advanceNoiseClock(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settleNoise();
}

async function advanceNoiseUntil(
  condition: () => boolean,
  maxMs: number,
  intervalMs: number,
): Promise<void> {
  for (let elapsed = 0; elapsed < maxMs; elapsed += intervalMs) {
    if (condition()) return;
    await advanceNoiseClock(intervalMs);
  }
  if (!condition()) {
    throw new Error("wake condition was not reached within its deadline");
  }
}

// Zero-method registries: the session's connect/open/fatal lifecycle under
// test never dispatches a method, and an empty manifest is trivially
// compatible with the fake host echoing an empty manifest back.
const emptyRpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const dualMajorCursorStreamRegistry = defineVersionedStreamRpcRegistry({
  "cursor.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineStreamRpcContract({
            method: "cursor.subscribe",
            schemaVersion: { major: 1, minor: 0 },
            openRequestSchema: z.object({ cursor: z.number().nullable() }),
            serverFrameSchema: z.object({
              kind: z.literal("snapshot"),
              hasBinaryPayload: z.literal(false),
            }),
            clientFrameSchema: z.object({
              kind: z.literal("noop"),
              hasBinaryPayload: z.literal(false),
            }),
          }),
        },
      },
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: defineStreamRpcContract({
            method: "cursor.subscribe",
            schemaVersion: { major: 2, minor: 1 },
            openRequestSchema: z.object({ cursor: z.number().nullable() }),
            serverFrameSchema: z.object({
              kind: z.literal("state"),
              hasBinaryPayload: z.literal(false),
            }),
            clientFrameSchema: z.object({
              kind: z.literal("noop"),
              hasBinaryPayload: z.literal(false),
            }),
          }),
        },
      },
    },
  },
});

type OpenDecision =
  | { readonly kind: "ack" }
  | { readonly kind: "fatal"; readonly details: FatalErrorDetails };

function unauthorizedDetails(): FatalErrorDetails {
  return {
    code: "UNAUTHORIZED",
    reason: "OPEN bearer rejected",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

/**
 * A retryable session-fatal, reused across the wake/forceReconnect suites to
 * arm/escalate the reconnect backoff without ever reaching the ready
 * boundary - the schedule resets ONLY there (`maybeReachReadyBoundary`), so a
 * script that lets the session go ready between failures would never build up
 * an escalation to wake against.
 */
function retryableDropDetails(): FatalErrorDetails {
  return { ...unauthorizedDetails(), retryable: true };
}

type RecordedEvidenceCall =
  | {
      readonly method: "sessionEstablished";
      readonly hostId: string;
      readonly sessionId: string;
      readonly transportKind: SelectionTransportKind;
      readonly hostInstanceId?: string | null;
    }
  | {
      readonly method: "sessionLost";
      readonly hostId: string;
      readonly sessionId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialSuccess";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
      readonly hostInstanceId?: string;
    }
  | {
      readonly method: "reportDialRefusal";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialHostAbsent";
      readonly hostId: string;
      readonly attemptId: string;
      readonly parkId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportHostAbsenceEnded";
      readonly hostId: string;
      readonly parkId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialTimeout";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportDialIndeterminate";
      readonly hostId: string;
      readonly attemptId: string;
      readonly transportKind: SelectionTransportKind;
    }
  | {
      readonly method: "reportCompatVerdict";
      readonly input: {
        readonly hostId: string;
        readonly probedOnSessionId: string | null;
        readonly hostVersion: string | null;
        readonly incompatibility: SelectionIncompatibility | null;
      };
    }
  | {
      readonly method: "reportRestartIntent";
      readonly hostId: string;
      readonly tombstoneId: string;
      readonly expiresAt: number | null;
    }
  | {
      readonly method: "reportFinalStop";
      readonly hostId: string;
      readonly hostInstanceId: string;
    };

/**
 * Records every call a transport makes into a `TransportEvidenceReporter`, in
 * arrival order, so a test can assert on sequences and per-method counts
 * rather than only on the latest call (the shape a plain `vi.fn` gives).
 */
class RecordingEvidence implements TransportEvidenceReporter {
  readonly calls: RecordedEvidenceCall[] = [];
  onRestartIntent: (() => void) | null = null;
  private readonly finalStopReported = Promise.withResolvers<void>();

  waitForFinalStop(): Promise<void> {
    return this.finalStopReported.promise;
  }

  sessionEstablished(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | null | undefined,
  ): void {
    this.calls.push({
      method: "sessionEstablished",
      hostId,
      sessionId,
      transportKind,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
    });
  }

  sessionLost(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "sessionLost",
      hostId,
      sessionId,
      transportKind,
    });
  }

  reportDialSuccess(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | undefined,
  ): void {
    this.calls.push({
      method: "reportDialSuccess",
      hostId,
      attemptId,
      transportKind,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
    });
  }

  reportDialRefusal(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialRefusal",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportDialHostAbsent(
    hostId: string,
    attemptId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialHostAbsent",
      hostId,
      attemptId,
      parkId,
      transportKind,
    });
  }

  reportHostAbsenceEnded(
    hostId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportHostAbsenceEnded",
      hostId,
      parkId,
      transportKind,
    });
  }

  reportDialTimeout(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialTimeout",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportDialIndeterminate(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.calls.push({
      method: "reportDialIndeterminate",
      hostId,
      attemptId,
      transportKind,
    });
  }

  reportCompatVerdict(input: {
    readonly hostId: string;
    readonly probedOnSessionId: string | null;
    readonly hostVersion: string | null;
    readonly incompatibility: SelectionIncompatibility | null;
  }): void {
    this.calls.push({ method: "reportCompatVerdict", input });
  }

  /** Every recorded call for one method name, narrowed to its own shape. */
  callsNamed<Method extends RecordedEvidenceCall["method"]>(
    method: Method,
  ): (RecordedEvidenceCall & { readonly method: Method })[] {
    return this.calls.filter(
      (call): call is RecordedEvidenceCall & { readonly method: Method } =>
        call.method === method,
    );
  }

  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void {
    this.calls.push({
      method: "reportRestartIntent",
      hostId,
      tombstoneId,
      expiresAt,
    });
    this.onRestartIntent?.();
  }

  reportFinalStop(hostId: string, hostInstanceId: string): void {
    this.calls.push({ method: "reportFinalStop", hostId, hostInstanceId });
    this.finalStopReported.resolve();
  }
}

/**
 * The host-token session's revalidator over a fake that answers a refusal as
 * it answers a revalidation, unless it has an answer of its own for one. A
 * session with no revalidator stays without one.
 */
function sessionAuth(
  auth: StreamAuthRevalidator | null,
): HostTokenSessionRevalidator | null {
  if (auth === null) return null;
  return {
    revalidateForReconnect: () => auth.revalidateForReconnect(),
    revalidateRefused: (refusal) =>
      auth.revalidateRefused !== undefined
        ? auth.revalidateRefused(refusal)
        : auth.revalidateForReconnect(),
    admitted: () => undefined,
  };
}

/**
 * Every "redialing now" line the session logs as it brings an armed wait to
 * zero, with the delay of the timer it arms in that same step: the session's
 * own record of when its next dial runs. Read instead of a wall clock, which
 * a loaded runner stretches.
 */
function watchRedialsNow(): {
  readonly pulls: () => ReadonlyArray<{
    readonly reason: string;
    readonly armedMs: number | undefined;
  }>;
  /** The delays of every timer armed after the last pull's own. */
  readonly armedAfterPull: () => ReadonlyArray<number | undefined>;
  readonly restore: () => void;
} {
  const marks: { readonly reason: string; readonly at: number }[] = [];
  const timers = vi.spyOn(globalThis, "setTimeout");
  const info = vi
    .spyOn(console, "info")
    .mockImplementation((...args: unknown[]) => {
      const match = /redialing now \((.*)\)$/.exec(String(args[0]));
      if (match !== null) {
        marks.push({ reason: match[1], at: timers.mock.calls.length });
      }
    });
  const delays = (): (number | undefined)[] =>
    timers.mock.calls.map((call) => call[1]);
  return {
    pulls: () =>
      marks.map(({ reason, at }) => ({ reason, armedMs: delays()[at] })),
    armedAfterPull: () => {
      const last = marks.at(-1);
      return last === undefined ? [] : delays().slice(last.at + 1);
    },
    restore: () => {
      info.mockRestore();
      timers.mockRestore();
    },
  };
}

function buildSession(
  relay: FakeRelayHost,
  lease: MutableBearerLease,
  auth: StreamAuthRevalidator | null,
): RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry> {
  return new RemoteSession(buildSessionOptions(relay, lease, auth));
}

/** The options `buildSession` uses, exposed so a test can drop a field. */
function buildSessionOptions(
  relay: FakeRelayHost,
  lease: MutableBearerLease,
  auth: StreamAuthRevalidator | null,
): RemoteSessionOptions<VersionedRpcRegistry, VersionedStreamRpcRegistry> {
  let nextRequestId = 0;
  return {
    hostId: "host-1",
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    hostStaticPqPublicKey: null,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok" as const,
        grant: { grant: "grant-jws", expiresInSeconds: 300 },
      }),
    releasedSignOn: null,
    hostToken: () => {
      try {
        return lease.getBearerToken();
      } catch {
        return null;
      }
    },
    auth: sessionAuth(auth),
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry: emptyRpcRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    // INERT BY DEFAULT, and that is the point: `null` disables the silence
    // machinery end to end, so every construction in this suite that predates
    // it keeps exactly its old behaviour and no stray probe can appear in a
    // fake-timer test's wire log. The D4 pins opt in explicitly with
    // `HOST_STATUS_LIVENESS_PROBE`, a `host.status` registry and a matching
    // `relay.floorRpcManifest`.
    livenessProbe: null,
  };
}

const BINDING_PARAMS = {
  epicId: "epic-1",
  ownerId: "user-1",
  ownerKind: "chat" as const,
};

const HOST_STATUS_CONTRACT = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ ready: z.boolean() }),
});

const WORKTREE_GET_BINDING_CONTRACT = defineRpcContract({
  method: "worktree.getBinding",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({
    epicId: z.string(),
    ownerId: z.string(),
    ownerKind: z.enum(["chat", "terminal-agent"]),
  }),
  responseSchema: z.object({
    binding: z.null(),
    missingWorktreePaths: z.array(z.string()),
  }),
});

/**
 * Both registries are written out longhand, and a `versionedMethod(contract)`
 * helper is deliberately NOT factored out of them:
 * `defineFloorAwareVersionedRpcRegistry` validates each line against the
 * literal method name through a conditional type, so a helper returning the
 * widened `VersionedRpcRegistry[string]` collapses `contract` to `never` at
 * the validator and fails to compile. Same longhand shape as the existing
 * `host.status` templates elsewhere in this file.
 */
function silenceProbeRegistry(): VersionedRpcRegistry {
  return defineFloorAwareVersionedRpcRegistry(
    ["host.status", "worktree.getBinding"] as const,
    {
      "host.status": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: HOST_STATUS_CONTRACT,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
      "worktree.getBinding": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: WORKTREE_GET_BINDING_CONTRACT,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    },
  );
}

/** Pin 12's registry: the probe's method is not in it, so it cannot be sent. */
function bindingOnlyRegistry(): VersionedRpcRegistry {
  return defineFloorAwareVersionedRpcRegistry(
    ["worktree.getBinding"] as const,
    {
      "worktree.getBinding": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: WORKTREE_GET_BINDING_CONTRACT,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    },
  );
}

/** Every method the silence pins negotiate; callers name the subset they want. */
const SILENCE_FLOOR_METHODS: ReadonlyArray<
  "host.status" | "worktree.getBinding"
> = ["host.status", "worktree.getBinding"];

function applySilenceFloor(
  relay: FakeRelayHost,
  methods: ReadonlyArray<"host.status" | "worktree.getBinding">,
): void {
  const floor: Record<string, { major: number; minor: number }> = {};
  const optional: Record<string, { major: number; minor: number }> = {};
  for (const method of methods) {
    // The session derives its floor from the released floor, which is
    // `host.status` alone; every other method rides the optional channel.
    (method === "host.status" ? floor : optional)[method] = {
      major: 1,
      minor: 0,
    };
  }
  relay.floorRpcManifest = floor;
  relay.optionalRpcManifest = optional;
}

function hostStatusRequests(relay: FakeRelayHost): typeof relay.unaryRequests {
  return relay.unaryRequests.filter(
    (request) => request.method === "host.status",
  );
}

async function sendBindingUnary(
  session: RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>,
): Promise<unknown> {
  return session
    .sendUnary(
      "worktree.getBinding",
      BINDING_PARAMS,
      null,
      null,
      null,
      undefined,
      false,
      null,
    )
    .then(
      () => null,
      (reason: unknown) => reason,
    );
}

const SILENCE_PIN_BUDGET_MS = 25_000;

function currentHostRpcManifests(): {
  readonly floor: Record<
    string,
    { readonly major: number; readonly minor: number }
  >;
  readonly optional: Record<
    string,
    { readonly major: number; readonly minor: number }
  >;
} {
  const registered = buildConnectionManifest(
    hostRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  const floorNames = new Set(RELEASED_FLOOR_METHOD_NAMES);
  const floor: Record<
    string,
    { readonly major: number; readonly minor: number }
  > = {};
  const optional: Record<
    string,
    { readonly major: number; readonly minor: number }
  > = {};
  for (const [method, version] of Object.entries(registered)) {
    (floorNames.has(method) ? floor : optional)[method] = version;
  }
  return { floor, optional };
}

describe("the methods a computer's session records from its handshake", () => {
  afterEach(() => {
    resetNegotiatedManifests();
  });

  it("are every method the ack lists, the ones the pool never serves included", async () => {
    const relay = new FakeRelayHost();
    const manifests = currentHostRpcManifests();
    relay.floorRpcManifest = manifests.floor;
    relay.optionalRpcManifest = manifests.optional;
    const session = new RemoteSession({
      ...buildSessionOptions(
        relay,
        new MutableBearerLease("fake-host-token", "user-1"),
        null,
      ),
      rpcRegistry: hostRpcRegistry,
    });
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

      const recorded = getNegotiatedHostMethods("host-1");
      if (recorded === null) throw new Error("the handshake recorded nothing");
      for (const method of [
        "terminal.create",
        "epic.renameChat",
        "agent.sendMessage",
        "epic.listTasks",
        "host.status",
      ]) {
        expect(recorded.has(method), method).toBe(true);
      }
    } finally {
      session.close();
    }
  });
});

describe("RemoteSession client identity", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  it.each(
    TAGGED_HOST_ADMISSION_FIXTURES.flatMap((hostLine) =>
      (["desktop", "mobile"] as const).flatMap((clientKind) =>
        ([true, false] as const).map((poolConfigured) => ({
          hostLine,
          clientKind,
          poolConfigured,
        })),
      ),
    ),
  )(
    "$clientKind OPEN against $hostLine produces its admission and app-wide route with pool=$poolConfigured",
    async ({ hostLine, clientKind, poolConfigured }) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("fake-host-token", "user-1");
      const identity = {
        kind: clientKind,
        compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
        appVersion: "1.6.0",
      };
      const target = { ...mockRemoteHostEntry, hostId: "host-1" };
      const current = accountWideManifestFixtures().current;
      if (current.size !== 18) {
        throw new Error(
          "the current account-wide host manifest must have 18 methods",
        );
      }
      if (hostLine.minimumEpoch === 3) {
        const manifests = currentHostRpcManifests();
        relay.floorRpcManifest = manifests.floor;
        relay.optionalRpcManifest = manifests.optional;
      }
      relay.admitOpen = (open) => admitTaggedRemoteOpen(hostLine, open);
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: hostRpcRegistry,
        clientIdentity: identity,
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(relay.openDecisions).toHaveLength(1),
          WAIT,
        );

        expect(relay.openIdentities).toEqual([identity]);
        expect(relay.openBearers).toEqual([""]);
        expect(relay.openGrants).toEqual(["fake-host-token"]);
        expect(relay.openAuthz).toEqual([{ v: 2, grant: "fake-host-token" }]);
        const accepted = hostLine.minimumEpoch === 3;
        expect(relay.openDecisions[0]?.kind).toBe(accepted ? "ack" : "fatal");
        if (accepted) {
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        } else {
          await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        }

        const targetMethods = getNegotiatedHostMethods("host-1");
        if (accepted) {
          if (targetMethods === null) {
            throw new Error(
              "OPEN_ACK did not publish the current method manifest",
            );
          }
          const expectedMethods = [
            ...Object.keys(relay.floorRpcManifest),
            ...Object.keys(relay.optionalRpcManifest),
          ].sort();
          expect([...targetMethods].sort()).toEqual(expectedMethods);
        } else {
          expect(targetMethods).toBeNull();
        }

        const pool = poolConfigured ? poolEntry : null;
        const plan = createHostRpcTierPlan(pool);
        const servingPeer = accepted
          ? target
          : poolConfigured
            ? poolEntry
            : null;
        const servingPeerMethods = accepted ? new Set(current) : null;
        const serving: HostServingDecision = {
          servingPeer,
          servingPeerMethods,
          servingPeerEnvironmentId: null,
        };
        const accountWideMethods = Object.entries(HOST_UNARY_RPC_ROUTES).filter(
          ([, route]) => route === "account-wide",
        );
        expect(HOST_UNARY_RPC_ROUTES).toMatchObject({
          "host.notifications.cloudFeed.clear": "addressed-peer",
          "host.notifications.cloudFeed.clearAll": "addressed-peer",
          "host.notifications.cloudFeed.markAllRead": "addressed-peer",
          "host.notifications.cloudFeed.markRead": "addressed-peer",
          "host.notifications.cloudFeed.resolve": "addressed-peer",
          "organization.command": "account-wide-stream",
          "organization.read": "account-wide-stream",
          "organization.refresh": "account-wide-stream",
        });
        const currentMethods = new Set(
          [...current].filter((method) => method in HOST_UNARY_RPC_ROUTES),
        );
        for (const [method, route] of accountWideMethods) {
          const result = decideHostRpcDispatch(
            method,
            route,
            target,
            targetMethods,
            plan,
            null,
            serving,
            null,
          );
          expect(result.kind).toBe("dispatch");
          if (result.kind !== "dispatch") continue;
          const expectedHostId = poolConfigured
            ? accepted && currentMethods.has(method)
              ? target.hostId
              : poolEntry.hostId
            : target.hostId;
          expect(result.entry.hostId).toBe(expectedHostId);
        }
        expect(relay.unaryRequests).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each(
    (["desktop", "mobile"] as const).flatMap((clientKind) =>
      ([true, false] as const).map((poolConfigured) => ({
        clientKind,
        poolConfigured,
      })),
    ),
  )(
    "current packaged floor 3 refuses epoch-2 $clientKind OPEN with pool=$poolConfigured",
    async ({ clientKind, poolConfigured }) => {
      const relay = new FakeRelayHost();
      const currentHost = CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE;
      relay.admitOpen = (open) => admitTaggedRemoteOpen(currentHost, open);
      const session = new RemoteSession({
        ...buildSessionOptions(
          relay,
          new MutableBearerLease("fake-host-token", "user-1"),
          null,
        ),
        clientIdentity: {
          kind: clientKind,
          compatibilityEpoch: 2,
          appVersion: clientKind === "desktop" ? "1.5.4" : "1.5.5",
        },
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(relay.openDecisions).toHaveLength(1),
          WAIT,
        );
        expect(relay.openDecisions[0]).toMatchObject({
          kind: "fatal",
          details: {
            code: "INCOMPATIBLE",
            clientCompatibilityRequirement: {
              minimumCompatibilityEpoch: 3,
              observedCompatibilityEpoch: 2,
              failure: "below-minimum",
              observedClientKind: clientKind,
            },
          },
        });
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(relay.openAuthz).toEqual([{ v: 2, grant: "fake-host-token" }]);
        expect(relay.openBearers).toEqual([""]);
        expect(relay.unaryRequests).toEqual([]);
        expect(getNegotiatedHostMethods("host-1")).toBeNull();
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "sends the configured identity on the session open frame, and again on every redial",
    async () => {
      // The redial half is the part worth driving rather than reasoning
      // about: each attach re-authenticates and is therefore re-admitted from
      // scratch, so an identity sent only on the first `open` would leave
      // every reconnect looking like a legacy client to a floored host.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? {
              kind: "fatal",
              details: { ...unauthorizedDetails(), retryable: true },
            }
          : { kind: "ack" };
      const session = new RemoteSession(
        buildSessionOptions(relay, lease, {
          revalidateForReconnect: () => Promise.resolve("rotated" as const),
        }),
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openIdentities.length).toBeGreaterThanOrEqual(2);
        for (const identity of relay.openIdentities) {
          expect(identity).toEqual({
            kind: TEST_CLIENT_IDENTITY.kind,
            compatibilityEpoch: TEST_CLIENT_IDENTITY.compatibilityEpoch,
            appVersion: TEST_CLIENT_IDENTITY.appVersion,
          });
        }
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "asks for a new window lineage for every OPEN: a reconnect, and a second session of the same page",
    async () => {
      const windowId = "11111111-1111-4111-8111-111111111111";
      let number = 7;
      const windowLineageId = (): string => `${windowId}.${(number += 1)}`;
      const firstRelay = new FakeRelayHost();
      const firstLease = new MutableBearerLease("valid-token", "user-1");
      const firstSession = new RemoteSession({
        ...buildSessionOptions(firstRelay, firstLease, null),
        windowLineageId,
      });
      const secondRelay = new FakeRelayHost();
      const secondLease = new MutableBearerLease("valid-token", "user-1");
      const secondSession = new RemoteSession({
        ...buildSessionOptions(secondRelay, secondLease, null),
        windowLineageId,
      });
      try {
        firstSession.start();
        await vi.waitFor(() => expect(firstSession.isReady()).toBe(true), WAIT);
        firstRelay.dropCurrentConnection();
        await vi.waitFor(
          () => expect(firstRelay.openLineageIds).toHaveLength(2),
          WAIT,
        );
        await vi.waitFor(() => expect(firstSession.isReady()).toBe(true), WAIT);

        secondSession.start();
        await vi.waitFor(
          () => expect(secondSession.isReady()).toBe(true),
          WAIT,
        );

        expect(firstRelay.openLineageIds).toEqual([
          `${windowId}.8`,
          `${windowId}.9`,
        ]);
        expect(secondRelay.openLineageIds).toEqual([`${windowId}.10`]);
      } finally {
        firstSession.close();
        secondSession.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "uses up the window lineage of an OPEN that failed, so the retry sends a higher one",
    async () => {
      const windowId = "11111111-1111-4111-8111-111111111111";
      let number = 0;
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? {
              kind: "fatal",
              details: { ...unauthorizedDetails(), retryable: true },
            }
          : { kind: "ack" };
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, {
          revalidateForReconnect: () => Promise.resolve("rotated" as const),
        }),
        windowLineageId: () => `${windowId}.${(number += 1)}`,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        expect(relay.openLineageIds.slice(0, 2)).toEqual([
          `${windowId}.1`,
          `${windowId}.2`,
        ]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "omits only a null appVersion, never the identity or the epoch",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        clientIdentity: {
          kind: "cli",
          compatibilityEpoch: 3,
          appVersion: null,
        },
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openIdentities[0]).toEqual({
          kind: "cli",
          compatibilityEpoch: 3,
        });
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession UNAUTHORIZED session-fatal recovery", () => {
  it(
    "publishes the readiness DOWN edge when a READY session takes an UNAUTHORIZED fatal - the one drop that used to skip it",
    async () => {
      // `handleUnauthorizedSessionFatal` was the only `dropConnection` caller
      // without a `syncReadinessLatch()`, so `subscribeReadinessLost` never
      // fired and `hasReadyRemoteSession` held a stale `true` for the whole
      // revalidate-and-backoff window - the class that subscription exists to
      // close. The sync now lives in `dropConnection` itself.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () => {
          lease.rotate("fresh-token");
          return Promise.resolve("rotated");
        },
      };
      const session = buildSession(relay, lease, auth);
      let lostEvents = 0;
      session.subscribeReadinessLost(() => {
        lostEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(lostEvents).toBe(0);

        // A session-level UNAUTHORIZED on an already-READY session (a
        // mid-session credential rejection), not an open-frame rejection.
        await relay.sendStreamFatal(
          SESSION_CONTROL_STREAM_ID,
          unauthorizedDetails(),
        );
        // The DOWN edge fires with the drop (the frame is delivered
        // asynchronously through the relay); the redial that follows reaches
        // a new ready boundary on its own and emits no second edge.
        await vi.waitFor(() => expect(lostEvents).toBe(1), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(lostEvents).toBe(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "revalidates and redials with the fresh bearer instead of terminally closing",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("expired-token", "user-1");
      // The host rejects the stale bearer exactly the way the production host
      // does at a wake-time re-attach: a session-level FATAL{UNAUTHORIZED}.
      relay.decideOpen = (bearer) =>
        bearer === "fresh-token"
          ? { kind: "ack" }
          : { kind: "fatal", details: unauthorizedDetails() };
      let revalidateCalls = 0;
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () => {
          revalidateCalls += 1;
          lease.rotate("fresh-token");
          return Promise.resolve("rotated");
        },
      };
      const session = buildSession(relay, lease, auth);
      let closedEvents = 0;
      session.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // The recovery presented the rejected bearer once, then the rotated
        // one - and never closed the session on the way.
        expect(relay.openGrants).toEqual(["expired-token", "fresh-token"]);
        expect(relay.openBearers).toEqual(["", ""]);
        expect(revalidateCalls).toBe(1);
        expect(session.isClosed()).toBe(false);
        expect(closedEvents).toBe(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "goes terminal - and fires onClosed - when revalidation reports the credential rejected",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("dead-token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      let revalidateCalls = 0;
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () => {
          revalidateCalls += 1;
          return Promise.resolve("rejected");
        },
      };
      const session = buildSession(relay, lease, auth);
      let closedEvents = 0;
      session.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        // Terminal BECAUSE the revalidation said so - the recovery path ran
        // exactly once and stopped, rather than never being consulted.
        expect(revalidateCalls).toBe(1);
        expect(closedEvents).toBe(1);
        expect(relay.openGrants).toEqual(["dead-token"]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "goes terminal - and fires onClosed - when revalidation reports local-plane-retained",
    async () => {
      // A relay session needs an attach grant `cloudAuthorized()` refuses once
      // the cloud verdict is gone, regardless of local-plane admission - so
      // unlike the bounded-retry story `WsStreamClient` gives this outcome,
      // a remote session has no better bearer it could ever redial with and
      // treats it exactly like "rejected": straight to terminal.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("demoted-token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      let revalidateCalls = 0;
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () => {
          revalidateCalls += 1;
          return Promise.resolve("local-plane-retained");
        },
      };
      const session = buildSession(relay, lease, auth);
      let closedEvents = 0;
      session.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        // Terminal BECAUSE the revalidation said so - the recovery path ran
        // exactly once and stopped, rather than never being consulted.
        expect(revalidateCalls).toBe(1);
        expect(closedEvents).toBe(1);
        expect(relay.openGrants).toEqual(["demoted-token"]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "treats a retryable UNAUTHORIZED fatal as a transport drop - reconnects without spending a revalidation",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      // The transient host-side rejection (its JWKS fetch timed out): same
      // wire code, but flagged retryable - the credential is fine.
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? {
              kind: "fatal",
              details: { ...unauthorizedDetails(), retryable: true },
            }
          : { kind: "ack" };
      const revalidate = vi.fn(() => Promise.resolve("rotated" as const));
      // A RECORDING reporter, not `NO_TRANSPORT_EVIDENCE`. This test modelled
      // the exact trigger shape for a real classification defect and could not
      // see it, because an inert reporter records nothing to assert on: the
      // session reconnected correctly the whole time while filing a confirmed
      // refusal against a host that was answering. A test that drives the
      // right scenario through a blind instrument reads as coverage and is
      // not.
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, {
          revalidateForReconnect: revalidate,
        }),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openGrants).toEqual(["valid-token", "valid-token"]);
        expect(revalidate).not.toHaveBeenCalled();
        expect(relay.errors).toEqual([]);

        // THE CLASSIFICATION: a retryable UNAUTHORIZED is the credential plane
        // failing in front of a live host. It must never be recorded as a
        // confirmed refusal - three of those reach the death streak and fail
        // the window away from a host that never stopped answering.
        expect(recorder.callsNamed("reportDialRefusal")).toEqual([]);
        // The control, so the empty set above is a real exclusion rather than
        // a reporter that was never called at all: the drop WAS reported, as
        // indeterminate, against this host.
        expect(
          recorder.callsNamed("reportDialIndeterminate").map((c) => c.hostId),
        ).toEqual(["host-1"]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "treats a SYNCHRONOUSLY thrown revalidation as transient, not an unhandled rejection",
    async () => {
      // `revalidateForReconnect` is typed to RETURN a promise, but nothing stops
      // an implementation throwing before it returns one. Called bare, that
      // throw skips the `.catch` that maps a failed revalidation to
      // "network-error" and the `finally` that clears the budget timer, then
      // escapes the `void`-discarded recovery task — an unhandled rejection,
      // with the session parked in "reconnecting" and no redial armed.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("stale-token", "user-1");
      let opens = 0;
      relay.decideOpen = () => {
        opens += 1;
        return opens === 1
          ? { kind: "fatal", details: unauthorizedDetails() }
          : { kind: "ack" };
      };
      let revalidateCalls = 0;
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () => {
          revalidateCalls += 1;
          throw new Error("revalidation threw before returning a promise");
        },
      };
      const rejections: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        rejections.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      const session = buildSession(relay, lease, auth);
      try {
        session.start();
        // Recovers: the throw is transient, so the normal backoff redials.
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(revalidateCalls).toBe(1);
        // "network-error" leaves the bearer untouched - the redial presents the
        // same one, and this never counts toward the give-up bound.
        expect(relay.openGrants).toEqual(["stale-token", "stale-token"]);
        expect(session.isClosed()).toBe(false);
        await Promise.resolve();
        expect(rejections).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "closes cleanly when the consumer wired NO revalidator at all (not just null)",
    async () => {
      // `auth` is required by the type, but untyped consumers (the connect-path
      // E2E harness, ad-hoc probes) can omit it entirely. An `undefined`
      // sliding past a `!== null` check calls `.revalidateForReconnect()` on
      // nothing, and the TypeError lands in a floating promise on the reconnect
      // path — the session dies as an unhandled rejection instead of closing
      // with the host's own UNAUTHORIZED reason.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("dead-token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      const rejections: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        rejections.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      // Build with the property ABSENT, exactly as an untyped caller would.
      const options = buildSessionOptions(relay, lease, null);
      delete (options as { auth?: unknown }).auth;
      const session = new RemoteSession(options);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        // Degrades exactly like `auth: null`: terminal, no crash.
        expect(relay.openGrants).toEqual(["dead-token"]);
        expect(relay.errors).toEqual([]);
        await Promise.resolve();
        expect(rejections).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession terminal close notification", () => {
  it(
    "fires onClosed (through RemoteStreamClient) when a non-recoverable session fatal closes the session",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: {
          code: "INCOMPATIBLE",
          reason: "manifest mismatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      const revalidate = vi.fn(() => Promise.resolve("rotated" as const));
      const session = buildSession(relay, lease, {
        revalidateForReconnect: revalidate,
      });
      const streamClient = new RemoteStreamClient(session);
      let closedEvents = 0;
      streamClient.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(streamClient.isClosed()).toBe(true),
          WAIT,
        );
        // The auth hook is for UNAUTHORIZED only - an INCOMPATIBLE fatal must
        // stay terminal and must not spend a revalidation.
        expect(closedEvents).toBe(1);
        expect(revalidate).not.toHaveBeenCalled();
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reads a 1.5.4 host's refusal as that computer needing the update",
    async () => {
      // A 1.5.4 host's own check: its floor against what this client requires.
      const refusal = checkCompatibility(
        hostRpcRegistry,
        STATUS_ONLY_FLOOR_MANIFEST,
        {
          [STATUS_ONLY_METHOD]: STATUS_ONLY_FLOOR_MANIFEST[STATUS_ONLY_METHOD],
        },
        "host",
      );
      if (refusal.ok) throw new Error("expected a 1.5.4 host to refuse");
      expect(refusal.details.reason).toContain("epic.createTuiAgent");
      const relay = new FakeRelayHost();
      relay.decideOpen = () => ({ kind: "fatal", details: refusal.details });
      const session = buildSession(
        relay,
        new MutableBearerLease("valid-token", "user-1"),
        null,
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(session.terminalFatal()).toEqual({
          ...refusal.details,
          reason:
            "That computer runs an older Traycer. Update Traycer there to use it from here.",
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        });
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession final-stop producer evidence", () => {
  it(
    "reports the ACK-matched host instance and reconnects without a dial refusal",
    async () => {
      const relay = new FakeRelayHost();
      const hostInstanceId = "00000000-0000-4000-8000-000000000123";
      relay.openAckHostInstanceId = hostInstanceId;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openCapabilities[0]).toContain(
          CLIENT_CAPABILITY_FINAL_STOP,
        );
        expect(
          recorder.callsNamed("sessionEstablished")[0]?.hostInstanceId,
        ).toBe(hostInstanceId);

        relay.stallOpens = true;
        const finalStopReported = recorder.waitForFinalStop();
        const retryOpen = relay.waitForOpenCount(2);
        await relay.sendSessionFatal({
          code: HOST_STOPPING_FATAL_CODE,
          reason: "The host is shutting down",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
          finalStop: { hostInstanceId },
        });
        await finalStopReported;
        await retryOpen;

        expect(recorder.callsNamed("reportFinalStop")).toEqual([
          { method: "reportFinalStop", hostId: "host-1", hostInstanceId },
        ]);
        expect(recorder.callsNamed("reportDialRefusal")).toEqual([]);
        expect(session.isClosed()).toBe(false);
        expect(session.isReady()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession relay policy kills", () => {
  // Exact-delay assertions below: pin the redial jitter to its ceiling so the
  // capped rung schedules at precisely RECONNECT_MAX_BACKOFF_MS.
  let jitterPin: MockInstance<() => number>;
  beforeEach(() => {
    jitterPin = vi.spyOn(Math, "random").mockReturnValue(1);
  });
  afterEach(() => {
    jitterPin.mockRestore();
  });

  it.each(["peer_gone", "killed"] as const)(
    "%s{policy_violation} drops without going terminal and schedules the capped reconnect",
    async (controlType) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // MUST clear before the kill. The ready boundary arms the ladder
        // probation timer at RECONNECT_STABLE_RESET_MS, which is the same
        // 30_000 as RECONNECT_MAX_BACKOFF_MS - so without this the assertion
        // below is satisfied by that timer no matter what the backoff
        // scheduled, and it passed for months against a redial that was
        // actually armed at 16s.
        setTimeoutSpy.mockClear();

        relay.sendRelayKill(controlType, "policy_violation");

        expect(session.isReady()).toBe(false);
        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
        expect(setTimeoutSpy).toHaveBeenCalledWith(
          expect.any(Function),
          RECONNECT_MAX_BACKOFF_MS,
        );
        const indeterminates = recorder.callsNamed("reportDialIndeterminate");
        expect(indeterminates).toHaveLength(1);
        expect(indeterminates[0].hostId).toBe("host-1");
        expect(indeterminates[0].transportKind).toBe("remote-relay");
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
      } finally {
        session.close();
        setTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "peer_gone{revoked} remains terminal with an UNAUTHORIZED verdict",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      let closedEvents = 0;
      session.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        relay.sendRelayKill("peer_gone", "revoked");

        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(closedEvents).toBe(1);
        expect(session.terminalFatal()).toEqual({
          code: "UNAUTHORIZED",
          reason: "Host access was revoked",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each(["peer_gone", "killed"] as const)(
    "%s{future_reason} is parsed as a capped retryable transport loss",
    async (controlType) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // Same constant collision as the arm above - clear, or the cap
        // assertion is answered by the probation timer rather than by the
        // redial this test is about.
        setTimeoutSpy.mockClear();

        relay.sendRelayKill(controlType, "future_reason");

        expect(session.isReady()).toBe(false);
        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
        expect(setTimeoutSpy).toHaveBeenCalledWith(
          expect.any(Function),
          RECONNECT_MAX_BACKOFF_MS,
        );
        expect(setTimeoutSpy).not.toHaveBeenCalledWith(
          expect.any(Function),
          RECONNECT_INITIAL_BACKOFF_MS,
        );
        const indeterminates = recorder.callsNamed("reportDialIndeterminate");
        expect(indeterminates).toHaveLength(1);
        expect(indeterminates[0].hostId).toBe("host-1");
        expect(indeterminates[0].transportKind).toBe("remote-relay");
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
      } finally {
        session.close();
        setTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "killed{session_reset} redials at the current rung, not the cap, and reports indeterminate",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const firstSessionId =
          recorder.callsNamed("sessionEstablished")[0]?.sessionId;
        expect(firstSessionId).toBeDefined();

        setTimeoutSpy.mockClear();
        relay.sendRelayKill("killed", "session_reset");

        expect(setTimeoutSpy).not.toHaveBeenCalledWith(
          expect.any(Function),
          RECONNECT_MAX_BACKOFF_MS,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const established = recorder.callsNamed("sessionEstablished");
        expect(established.length).toBeGreaterThanOrEqual(2);
        expect(established[1]?.sessionId).not.toBe(firstSessionId);
        const indeterminates = recorder.callsNamed("reportDialIndeterminate");
        expect(indeterminates.length).toBeGreaterThanOrEqual(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        setTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession availability-recovered evidence", () => {
  it(
    "fires (through RemoteStreamClient) at EVERY ready boundary - the clean first open AND a post-drop re-attach",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      const streamClient = new RemoteStreamClient(session);
      let recoveredEvents = 0;
      const recoveredKinds: string[] = [];
      streamClient.subscribeAvailabilityRecovered((kind) => {
        recoveredEvents += 1;
        recoveredKinds.push(kind);
      });
      let closedEvents = 0;
      streamClient.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // The clean first open IS evidence: queries that raced this dial have
        // already errored pre-send and this is their only automatic refetch
        // signal (the 15-20s stranded Providers card). Exactly one emission.
        expect(recoveredEvents).toBe(1);

        relay.dropCurrentConnection();
        await vi.waitFor(() => expect(recoveredEvents).toBe(2), WAIT);
        // Both are reconnects: each follows a new attach, so the host may
        // have restarted behind it.
        expect(recoveredKinds).toEqual(["reconnect", "reconnect"]);
        // The second emission was a reconnect, not a terminal close.
        expect(session.isReady()).toBe(true);
        expect(closedEvents).toBe(0);
        expect(relay.openGrants).toEqual(["valid-token", "valid-token"]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession unary in flight at a connection drop", () => {
  // G4: a recovery sweep no longer re-issues a read whose attempt is still in
  // flight, which is safe only if an attempt cannot outlive its connection.
  // The drop has to fail it, where the query layer and the next sweep can see
  // it, rather than leave it to `UNARY_RESPONSE_TIMEOUT_MS`.
  it(
    "rejects a unary still awaiting its response the moment the connection drops",
    async () => {
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, ["worktree.getBinding"]);
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: bindingOnlyRegistry(),
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );

        relay.dropCurrentConnection();
        const error = await settled;

        // Unkeyed, so the outcome is ambiguous and the class says so. What
        // this pins is WHEN it arrives: the message says it was the drop that
        // ended it, not the response timeout.
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(error).not.toBeInstanceOf(RetryableTransportError);
        expect(error instanceof Error ? error.message : "").toContain(
          "dropped before the response arrived",
        );
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession pending unary dispatch provenance", () => {
  async function readySession(
    relay: FakeRelayHost,
    door: HostDoorObserver | null,
    auth: StreamAuthRevalidator | null,
  ): Promise<RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>> {
    applySilenceFloor(relay, ["worktree.getBinding"]);
    const lease = new MutableBearerLease("valid-token", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, auth),
      rpcRegistry: bindingOnlyRegistry(),
      door,
    });
    session.start();
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
    return session;
  }

  it.each([
    {
      reason: "keys_unavailable",
      code: "NETWORK_ERROR",
      retryable: true,
      state: "keys-unavailable",
    },
    {
      reason: "membership_removed",
      code: "TEAM_MEMBERSHIP_REQUIRED",
      retryable: false,
      state: "membership-removed",
    },
    {
      reason: "clock_skew",
      code: "UNAUTHORIZED",
      retryable: false,
      state: "clock-skew",
    },
    {
      reason: "enrolment_broken",
      code: "UNAUTHORIZED",
      retryable: false,
      state: "enrolment-broken",
    },
    {
      reason: "host_claimed",
      code: "UNAUTHORIZED",
      retryable: false,
      state: "host-claimed",
    },
    {
      reason: "future_door_reason",
      code: "UNAUTHORIZED",
      retryable: false,
      state: "unrecognised-refusal",
    },
  ] as const)(
    "records $reason from a relay unary error envelope",
    async (testCase) => {
      const relay = new FakeRelayHost();
      relay.unaryError = {
        code: testCase.code,
        message: "host refused the request",
        retryable: testCase.retryable,
        doorReason: testCase.reason,
      };
      const states: HostDoorStateKind[] = [];
      const door: HostDoorObserver = {
        refused: (details) => {
          const state = hostDoorStateOfRefusal(details);
          if (state !== null) states.push(state);
        },
        admitted: () => () => undefined,
      };
      const session = await readySession(relay, door, null);
      try {
        const error = await sendBindingUnary(session);
        expect(error).toBeInstanceOf(HostRpcError);
        if (!(error instanceof HostRpcError))
          throw new Error("expected the host's unary refusal");
        expect(error.doorRefusal?.doorReason).toBe(testCase.reason);
        expect(states).toEqual([testCase.state]);
      } finally {
        session.close();
      }
    },
  );

  it("keeps retryable TEAM_MEMBERSHIP_UNAVAILABLE out of door state", async () => {
    const relay = new FakeRelayHost();
    relay.unaryError = {
      code: "TEAM_MEMBERSHIP_UNAVAILABLE",
      message: "membership check unavailable",
      retryable: true,
    };
    const states: HostDoorStateKind[] = [];
    const door: HostDoorObserver = {
      refused: (details) => {
        const state = hostDoorStateOfRefusal(details);
        if (state !== null) states.push(state);
      },
      admitted: () => () => undefined,
    };
    const revalidateForReconnect = vi.fn(() =>
      Promise.resolve("rejected" as const),
    );
    const session = await readySession(relay, door, {
      revalidateForReconnect,
    });
    try {
      const error = await sendBindingUnary(session);
      expect(error).toBeInstanceOf(RetryableTransportError);
      if (!(error instanceof RetryableTransportError))
        throw new Error("expected a retryable, pre-dispatch refusal");
      expect(error.fatalDetails?.code).toBe("TEAM_MEMBERSHIP_UNAVAILABLE");
      expect(error.fatalDetails?.retryable).toBe(true);
      expect(states).toEqual([]);
      expect(revalidateForReconnect).not.toHaveBeenCalled();
      expect(session.isClosed()).toBe(false);
      expect(session.terminalFatal()).toBeNull();
    } finally {
      session.close();
    }
  });

  it("retries a retryable membership reply through the real session messenger", async () => {
    const relay = new FakeRelayHost();
    relay.unaryResponseQueue.push(
      {
        error: {
          code: "TEAM_MEMBERSHIP_UNAVAILABLE",
          message: "membership check unavailable",
          retryable: true,
        },
        result: null,
      },
      {
        error: null,
        result: { binding: null, missingWorktreePaths: [] },
      },
    );
    const states: HostDoorStateKind[] = [];
    const door: HostDoorObserver = {
      refused: (details) => {
        const state = hostDoorStateOfRefusal(details);
        if (state !== null) states.push(state);
      },
      admitted: () => () => undefined,
    };
    const lease = new MutableBearerLease("valid-token", "user-1");
    const session = await readySession(relay, door, null);
    const messenger = createRetryingMessenger(
      new RemoteHostMessenger(session),
      {
        maxRetries: 1,
        initialDelayMs: 0,
        maxDelayMs: 0,
        sleep: async () => undefined,
        random: () => 0,
      },
    );
    const options: HostRequestOptions = {
      idempotencyKey: null,
      authority: {
        endpoint: { hostId: "host-1", websocketUrl: "wss://relay.test/attach" },
        bearer: lease,
        abortSignal: new AbortController().signal,
      },
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
    };
    try {
      await expect(
        messenger.request("worktree.getBinding", BINDING_PARAMS, options),
      ).resolves.toEqual({ binding: null, missingWorktreePaths: [] });
      await vi.waitFor(
        () => expect(relay.unaryResponses).toHaveLength(2),
        WAIT,
      );
      expect(relay.unaryRequests).toHaveLength(2);
      expect(
        relay.unaryResponses.map((response) => response.error?.code ?? null),
      ).toEqual(["TEAM_MEMBERSHIP_UNAVAILABLE", null]);
      expect(states).toEqual([]);
      expect(session.isReady()).toBe(true);
      expect(session.isClosed()).toBe(false);
    } finally {
      session.close();
    }
  });

  describe("a retryable per-stream FATAL on a pending request", () => {
    const READ_UNAVAILABLE = {
      code: "TASK_READ_UNAVAILABLE",
      reason: "task re-checked mid-write",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    } as const;

    async function setup(
      capabilities: string[],
      key: string | null,
      maxRetries: number,
    ) {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = capabilities;
      relay.skipUnaryAutoRespond = true;
      relay.unaryResult = { binding: null, missingWorktreePaths: [] };
      const session = await readySession(relay, null, null);
      const messenger = createRetryingMessenger(
        new RemoteHostMessenger(session),
        {
          maxRetries,
          initialDelayMs: 0,
          maxDelayMs: 0,
          sleep: async () => undefined,
          random: () => 0,
        },
      );
      const options: HostRequestOptions = {
        idempotencyKey: key,
        authority: {
          endpoint: {
            hostId: "host-1",
            websocketUrl: "wss://relay.test/attach",
          },
          bearer: new MutableBearerLease("valid-token", "user-1"),
          abortSignal: new AbortController().signal,
        },
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      };
      const call = messenger.request(
        "worktree.getBinding",
        BINDING_PARAMS,
        options,
      );
      const settled = call.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      const failArrival = async (n: number): Promise<void> => {
        await vi.waitFor(
          () => expect(relay.unaryRequests.length).toBeGreaterThanOrEqual(n),
          WAIT,
        );
        const streamId = relay.unaryRequests[n - 1]?.streamId;
        if (streamId === undefined) throw new Error("no REQUEST recorded");
        await relay.sendStreamFatal(streamId, READ_UNAVAILABLE);
      };
      return { relay, session, settled, failArrival };
    }

    it("resends a keyed request with the same key through the real session messenger", async () => {
      const { relay, session, settled, failArrival } = await setup(
        [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
        "write-key",
        1,
      );
      try {
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        relay.skipUnaryAutoRespond = false;
        await failArrival(1);
        await expect(settled).resolves.toEqual({
          value: { binding: null, missingWorktreePaths: [] },
        });
        expect(relay.unaryRequests.map((r) => r.idempotencyKey)).toEqual([
          "write-key",
          "write-key",
        ]);
      } finally {
        session.close();
      }
    });

    it("rejects an unkeyed request with the FATAL's details and sends it once", async () => {
      const { relay, session, settled, failArrival } = await setup(
        [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
        null,
        1,
      );
      try {
        await failArrival(1);
        const outcome = await settled;
        if (!("error" in outcome)) throw new Error("expected a rejection");
        expect(outcome.error).toBeInstanceOf(HostRpcError);
        expect(outcome.error).not.toBeInstanceOf(RetryableTransportError);
        expect(outcome.error).toMatchObject({
          fatalDetails: { code: "TASK_READ_UNAVAILABLE", retryable: true },
        });
        expect(relay.unaryRequests).toHaveLength(1);
      } finally {
        session.close();
      }
    });

    it("sends a key the host did not advertise unkeyed, and does not resend it", async () => {
      const { relay, session, settled, failArrival } = await setup(
        [],
        "write-key",
        1,
      );
      try {
        await failArrival(1);
        const outcome = await settled;
        if (!("error" in outcome)) throw new Error("expected a rejection");
        expect(outcome.error).toBeInstanceOf(HostRpcError);
        expect(outcome.error).not.toBeInstanceOf(RetryableTransportError);
        expect(outcome.error).toMatchObject({
          fatalDetails: { code: "TASK_READ_UNAVAILABLE", retryable: true },
        });
        expect(relay.unaryRequests.map((r) => r.idempotencyKey)).toEqual([
          null,
        ]);
      } finally {
        session.close();
      }
    });

    it("ends a keyed request after the retry budget as possibly applied", async () => {
      const { relay, session, settled, failArrival } = await setup(
        [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
        "write-key",
        2,
      );
      try {
        await failArrival(1);
        await failArrival(2);
        await failArrival(3);
        const outcome = await settled;
        if (!("error" in outcome)) throw new Error("expected a rejection");
        expect(mayHaveReachedHost(outcome.error)).toBe(true);
        expect(relay.unaryRequests).toHaveLength(3);
      } finally {
        session.close();
      }
    });
  });

  it("keeps an unmarked membership refusal a plain HostRpcError", async () => {
    const relay = new FakeRelayHost();
    relay.unaryError = {
      code: "TEAM_MEMBERSHIP_UNAVAILABLE",
      message: "membership check unavailable",
    };
    const states: HostDoorStateKind[] = [];
    const door: HostDoorObserver = {
      refused: (details) => {
        const state = hostDoorStateOfRefusal(details);
        if (state !== null) states.push(state);
      },
      admitted: () => () => undefined,
    };
    const session = await readySession(relay, door, null);
    try {
      const error = await sendBindingUnary(session);
      expect(error).toBeInstanceOf(HostRpcError);
      expect(error).not.toBeInstanceOf(RetryableTransportError);
      if (!(error instanceof HostRpcError))
        throw new Error("expected the host's unary refusal");
      expect(error.fatalDetails?.retryable).toBeUndefined();
      expect(states).toEqual([]);
      expect(session.isClosed()).toBe(false);
    } finally {
      session.close();
    }
  });

  it.each([
    { reason: "clock_skew", state: "clock-skew" },
    { reason: "enrolment_broken", state: "enrolment-broken" },
    { reason: "host_claimed", state: "host-claimed" },
  ])(
    "ends the relay session for $reason without revalidation",
    async ({ reason, state }) => {
      const relay = new FakeRelayHost();
      const states: HostDoorStateKind[] = [];
      const door: HostDoorObserver = {
        refused: (details) => {
          const kind = hostDoorStateOfRefusal(details);
          if (kind !== null) states.push(kind);
        },
        admitted: () => () => undefined,
      };
      const revalidateRefused = vi.fn(() =>
        Promise.resolve("rejected" as const),
      );
      const auth: StreamAuthRevalidator & {
        readonly revalidateRefused: typeof revalidateRefused;
      } = {
        revalidateForReconnect: revalidateRefused,
        revalidateRefused,
      };
      const session = await readySession(relay, door, auth);
      try {
        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: "UNAUTHORIZED",
          reason: "host refusal",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: reason,
        });
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(revalidateRefused).not.toHaveBeenCalled();
        expect(states).toEqual([state]);
      } finally {
        session.close();
      }
    },
  );

  /** A door that logs, in order, each admission, its release, and each state a refusal raises. */
  function orderedDoor(): {
    readonly door: HostDoorObserver;
    readonly events: string[];
  } {
    const events: string[] = [];
    return {
      events,
      door: {
        refused: (details) => {
          events.push(`refused:${hostDoorStateOfRefusal(details) ?? "none"}`);
        },
        admitted: () => {
          events.push("admitted");
          return () => {
            events.push("released");
          };
        },
      },
    };
  }

  it.each([
    {
      reason: "membership_removed",
      code: "TEAM_MEMBERSHIP_REQUIRED",
      state: "membership-removed",
    },
    { reason: "host_claimed", code: "UNAUTHORIZED", state: "host-claimed" },
  ] as const)(
    "releases the session's admission before the door hears the $reason fatal that ended it",
    async ({ reason, code, state }) => {
      const relay = new FakeRelayHost();
      const { door, events } = orderedDoor();
      const session = await readySession(relay, door, null);
      try {
        expect(events).toEqual(["admitted"]);
        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code,
          reason: "host refusal",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: reason,
        });
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(events).toEqual(["admitted", "released", `refused:${state}`]);
      } finally {
        session.close();
      }
    },
  );

  it("keeps the admission while a per-request refusal is reported on a session that stays admitted", async () => {
    const relay = new FakeRelayHost();
    relay.unaryError = {
      code: "UNAUTHORIZED",
      message: "host refused the request",
      retryable: false,
      doorReason: "host_claimed",
    };
    const { door, events } = orderedDoor();
    const session = await readySession(relay, door, null);
    try {
      await sendBindingUnary(session);
      expect(events).toEqual(["admitted", "refused:host-claimed"]);
      expect(session.isClosed()).toBe(false);
    } finally {
      session.close();
    }
  });

  it("credits the door nothing for an admission delivered after the dialed host process was replaced", async () => {
    processReleasedHosts.forgetAll();
    processReleasedHosts.observeInstance("host-1", "process-p");
    const relay = new FakeRelayHost();
    // The host is replaced after the dial was made for process P and before its admission is delivered.
    relay.decideOpen = (_grant, openIndex) => {
      if (openIndex === 0)
        processReleasedHosts.observeInstance("host-1", "process-q");
      return { kind: "ack" };
    };
    let live = 0;
    const door: HostDoorObserver = {
      refused: () => undefined,
      admitted: () => {
        live += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          live -= 1;
        };
      },
    };
    const lease = new MutableBearerLease("valid-token", "user-1");
    applySilenceFloor(relay, ["worktree.getBinding"]);
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      rpcRegistry: bindingOnlyRegistry(),
      door,
    });
    session.start();
    try {
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

      expect(live).toBe(0);
    } finally {
      session.close();
      processReleasedHosts.forgetAll();
    }
  });

  it("releases the session's admission when its relay connection drops again, while the redial still waits out its backoff", async () => {
    const relay = new FakeRelayHost();
    const { door, events } = orderedDoor();
    const lease = new MutableBearerLease("valid-token", "user-1");
    applySilenceFloor(relay, ["worktree.getBinding"]);
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      grantProvider: () => {
        events.push("grant-asked");
        return Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "grant-jws", expiresInSeconds: 300 },
        });
      },
      rpcRegistry: bindingOnlyRegistry(),
      door,
    });
    session.start();
    try {
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      // The first redial after a healthy session is immediate and admitted.
      relay.dropCurrentConnection();
      await vi.waitFor(
        () =>
          expect(events).toEqual([
            "grant-asked",
            "admitted",
            "released",
            "grant-asked",
            "admitted",
          ]),
        WAIT,
      );
      // The second drop in a row waits out a backoff before it asks for a grant.
      vi.useFakeTimers();
      relay.dropCurrentConnection();
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual([
        "grant-asked",
        "admitted",
        "released",
        "grant-asked",
        "admitted",
        "released",
      ]);
    } finally {
      vi.useRealTimers();
      session.close();
    }
  });

  it.each([
    { code: "FORBIDDEN", state: null, retryable: false },
    { code: "TEAM_MEMBERSHIP_REQUIRED", state: "older-host", retryable: false },
    { code: "TEAM_MEMBERSHIP_UNAVAILABLE", state: null, retryable: false },
    { code: "INCOMPATIBLE", state: null, retryable: false },
    { code: "HOST_RESTARTING", state: null, retryable: false },
    { code: "UNAUTHORIZED", state: null, retryable: true },
    { code: "TEAM_MEMBERSHIP_REQUIRED", state: null, retryable: true },
    { code: "TEAM_MEMBERSHIP_UNAVAILABLE", state: null, retryable: true },
  ])(
    "records the expected state for a reasonless relay fatal $code (retryable=$retryable)",
    async ({ code, state, retryable }) => {
      const relay = new FakeRelayHost();
      const states: HostDoorStateKind[] = [];
      const door: HostDoorObserver = {
        refused: (details) => {
          const kind = hostDoorStateOfRefusal(details);
          if (kind !== null) states.push(kind);
        },
        admitted: () => () => undefined,
      };
      const session = await readySession(relay, door, null);
      try {
        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code,
          reason: "host refusal without a door reason",
          ...(retryable ? { retryable: true } : {}),
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        if (retryable) {
          await vi.waitFor(
            () => expect(relay.openBearers.length).toBeGreaterThan(1),
            WAIT,
          );
          expect(session.isClosed()).toBe(false);
          expect(session.terminalFatal()).toBeNull();
        } else {
          await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        }
        expect(states).toEqual(state === null ? [] : [state]);
      } finally {
        session.close();
      }
    },
  );

  it(
    "marks the UNAUTHORIZED rejection a revoked peer gives a pending unary",
    async () => {
      const relay = new FakeRelayHost();
      relay.skipUnaryAutoRespond = true;
      const session = await readySession(relay, null, null);
      try {
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );

        relay.sendRelayKill("peer_gone", "revoked");
        const error = await settled;

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).not.toBeInstanceOf(HostTransportFailureError);
        expect(error).toMatchObject({ code: "UNAUTHORIZED" });
        expect(mayHaveReachedHost(error)).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each([
    { alreadyClosed: true, when: "before the unary starts" },
    { alreadyClosed: false, when: "while the unary awaits readiness" },
  ])(
    "marks a unary unsent when the caller closes $when",
    async ({ alreadyClosed }) => {
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, ["worktree.getBinding"]);
      relay.stallNoiseReply = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: bindingOnlyRegistry(),
      });
      try {
        if (alreadyClosed) session.close();
        const settled = sendBindingUnary(session);
        if (!alreadyClosed) {
          await vi.waitFor(
            () => expect(relay.noiseInitiatorMessages).toBe(1),
            WAIT,
          );
          session.close();
        }

        const error = await settled;
        if (!(error instanceof HostTransportFailureError)) {
          throw new Error("Expected the local close to stop the unary", {
            cause: error,
          });
        }
        expect(wasRequestNotSent(error)).toBe(true);
        expect(isTargetAnswer(error)).toBe(false);
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "marks the rejection a caller close gives a pending unary",
    async () => {
      const relay = new FakeRelayHost();
      relay.skipUnaryAutoRespond = true;
      const session = await readySession(relay, null, null);
      try {
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );

        session.close();
        const error = await settled;

        expect(error).toBeInstanceOf(HostRpcError);
        expect(mayHaveReachedHost(error)).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "marks a success answer this side cannot read",
    async () => {
      // A host on 1.0 answering a client on 1.1: the answer must parse as 1.0
      // before it is upgraded, and this one does not.
      const statusV10 = defineRpcContract({
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 } as const,
        requestSchema: z.object({}),
        responseSchema: z.object({ ready: z.boolean() }),
      });
      const statusV11 = defineRpcContract({
        method: "host.status",
        schemaVersion: { major: 1, minor: 1 } as const,
        requestSchema: z.object({}),
        responseSchema: z.object({ ready: z.boolean(), detail: z.string() }),
      });
      const upgradeStatus = defineUpgradePath<
        typeof statusV10,
        typeof statusV11
      >({
        from: statusV10.schemaVersion,
        to: statusV11.schemaVersion,
        upgradeRequest: () => ({}),
        upgradeResponse: (response) => ({
          ready: response.ready,
          detail: "upgraded",
        }),
      });
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryResult = { ready: "not-a-boolean" };
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: defineFloorAwareVersionedRpcRegistry(
          ["host.status"] as const,
          {
            "host.status": {
              1: {
                latestMinor: 1,
                versions: {
                  0: { contract: statusV10, upgradeFromPreviousVersion: null },
                  1: {
                    contract: statusV11,
                    upgradeFromPreviousVersion: upgradeStatus,
                  },
                },
                downgradePathsFromLatest: {},
              },
            },
          },
        ),
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({ code: "RPC_ERROR", fatalDetails: null });
        expect(mayHaveReachedHost(error)).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "marks the rejection a corrupt inbound frame gives a pending unary",
    async () => {
      const relay = new FakeRelayHost();
      relay.skipUnaryAutoRespond = true;
      const session = await readySession(relay, null, null);
      try {
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.unaryRequests.at(0)?.streamId;
        if (streamId === undefined) {
          throw new Error("no REQUEST recorded");
        }

        // Flagged compressed, but the payload is not a deflate stream.
        const corrupt = new Uint8Array(4 + 8);
        new DataView(corrupt.buffer).setUint32(0, 64);
        corrupt.set([9, 9, 9, 9, 9, 9, 9, 9], 4);
        relay.deliverToClient(
          await relay.encryptFrame({
            type: MuxFrameType.RESPONSE,
            streamId,
            seq: 0,
            qos: QosClass.BULK,
            chunked: false,
            chunkFirst: false,
            chunkLast: false,
            compressed: true,
            json: null,
            binary: corrupt,
          }),
        );
        const error = await settled;

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({
          fatalDetails: { code: "STREAM_BODY_DECODE_FAILED" },
        });
        expect(mayHaveReachedHost(error)).toBe(true);
        expect(session.isClosed()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "marks the rejection a host per-stream FATAL gives a pending unary",
    async () => {
      const relay = new FakeRelayHost();
      relay.skipUnaryAutoRespond = true;
      const session = await readySession(relay, null, null);
      try {
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.unaryRequests.at(0)?.streamId;
        if (streamId === undefined) {
          throw new Error("no REQUEST recorded");
        }

        await relay.sendStreamFatal(streamId, {
          code: "RPC_ERROR",
          reason: "host abandoned the request mid-flight",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        const error = await settled;

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({ fatalDetails: { code: "RPC_ERROR" } });
        expect(mayHaveReachedHost(error)).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "marks an immediate retryable TASK_READ_UNAVAILABLE per-stream FATAL while keeping the session usable",
    async () => {
      const relay = new FakeRelayHost();
      relay.skipUnaryAutoRespond = true;
      const session = await readySession(relay, null, null);
      try {
        const settled = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        const request = relay.unaryRequests.at(0);
        if (request === undefined || request.requestId === "") {
          throw new Error("no REQUEST recorded");
        }

        await relay.sendStreamFatal(request.streamId, {
          code: "TASK_READ_UNAVAILABLE",
          reason: "task read unavailable",
          retryable: true,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        const error = await settled;

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({
          requestId: request.requestId,
          fatalDetails: {
            code: "TASK_READ_UNAVAILABLE",
            retryable: true,
          },
        });
        expect(mayHaveReachedHost(error)).toBe(true);
        expect(isTargetAnswer(error)).toBe(false);
        expect(session.isClosed()).toBe(false);

        relay.skipUnaryAutoRespond = false;
        relay.unaryResult = { binding: null, missingWorktreePaths: [] };
        const nextRequest = sendBindingUnary(session);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(2),
          WAIT,
        );
        await expect(nextRequest).resolves.toBeNull();
        expect(session.isClosed()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "leaves a host's own refusal unmarked",
    async () => {
      const relay = new FakeRelayHost();
      relay.unaryError = {
        code: "FORBIDDEN",
        message: "not yours",
        holders: undefined,
      };
      const session = await readySession(relay, null, null);
      try {
        const error = await sendBindingUnary(session);

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({ code: "FORBIDDEN" });
        expect(mayHaveReachedHost(error)).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each(["FORBIDDEN", "E_HOST_UNSUPPORTED"])(
    "marks the host's own %s answer as the target's",
    async (code) => {
      const relay = new FakeRelayHost();
      relay.unaryError = { code, message: "answered by the host" };
      const session = await readySession(relay, null, null);
      try {
        const error = await sendBindingUnary(session);

        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({ code });
        expect(isTargetAnswer(error)).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not mark the refusal it remembers for the connection after the host answered E_HOST_UNSUPPORTED",
    async () => {
      const relay = new FakeRelayHost();
      relay.unaryError = {
        code: "E_HOST_UNSUPPORTED",
        message: "not served here",
      };
      const session = await readySession(relay, null, null);
      try {
        const answered = await sendBindingUnary(session);
        const remembered = await sendBindingUnary(session);

        expect(isTargetAnswer(answered)).toBe(true);
        expect(remembered).toBeInstanceOf(HostRpcError);
        expect(remembered).toMatchObject({ code: "E_HOST_UNSUPPORTED" });
        expect(isTargetAnswer(remembered)).toBe(false);
        expect(relay.unaryRequests).toHaveLength(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not mark the refusal of a method version below the caller's floor",
    async () => {
      const relay = new FakeRelayHost();
      relay.optionalRpcManifest = {
        "epic.create": { major: 1, minor: 0 },
      };
      const session = await readySession(relay, null, null);
      try {
        const error = await session
          .sendUnary(
            "worktree.getBinding",
            BINDING_PARAMS,
            null,
            null,
            null,
            undefined,
            false,
            { method: "epic.create", version: { major: 1, minor: 1 } },
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
        expect(isTargetAnswer(error)).toBe(false);
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession reconnect ladder accounting", () => {
  // Exact-delay assertions below: pin the redial jitter to its ceiling so
  // rung delays equal their un-jittered bases.
  let jitterPin: MockInstance<() => number>;
  beforeEach(() => {
    jitterPin = vi.spyOn(Math, "random").mockReturnValue(1);
  });
  afterEach(() => {
    jitterPin.mockRestore();
  });

  // `RECONNECT_STABLE_RESET_MS` and `RECONNECT_MAX_BACKOFF_MS` are BOTH
  // 30_000, and the ready boundary arms the former. Any assertion that "the
  // backoff was the cap" which does not first clear the spy is therefore
  // satisfied by the probation timer regardless of what the backoff actually
  // scheduled - which is why the arms below clear before acting.

  it(
    "cancels the ladder-reset probation timer on the host_detached edge",
    async () => {
      // `host_detached` does NOT run through `handleConnectionLost`, so it is
      // the one loss edge that never reached the funnel's
      // `clearStableResetTimer`. Left running, the probation timer counts a
      // host that is ABSENT as sustained health and resets `reconnectAttempt`
      // to 0 - so the full reconnect that `host_attached` then triggers is
      // handed the immediate rung, which is precisely the flapping-host
      // hammering the probation window exists to prevent.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // Premise: exactly one probation timer is armed, at the ready
        // boundary. If this ever picks up a second 30s timer the handle
        // assertion below would be testing the wrong one.
        const armed = setTimeoutSpy.mock.results
          .filter(
            (_result, index) =>
              setTimeoutSpy.mock.calls[index][1] === RECONNECT_STABLE_RESET_MS,
          )
          .map((result) => result.value);
        expect(armed).toHaveLength(1);

        clearTimeoutSpy.mockClear();
        relay.sendHostAttachment("host_detached");

        expect(clearTimeoutSpy).toHaveBeenCalledWith(armed[0]);
      } finally {
        session.close();
        setTimeoutSpy.mockRestore();
        clearTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "cancels the ladder-reset probation timer when an UNAUTHORIZED session fatal drops a ready session",
    async () => {
      // The third loss edge that bypassed the funnel, and the one the
      // `host_detached` fix above does NOT cover:
      // `handleUnauthorizedSessionFatal` calls `dropConnection()` directly and
      // then awaits credential revalidation. Revalidation is a network round
      // trip against the auth plane, so the disconnected window is open-ended
      // - and for as long as the probation timer runs through it, an ABSENT
      // host is being counted as sustained health. If it expires there,
      // `reconnectAttempt` returns to 0 and the redial that revalidation
      // finally triggers is handed the immediate rung, hammering a host that
      // has just refused this client's credential.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      // Held open deliberately. Letting revalidation resolve would redial, and
      // the next ready boundary calls `clearStableResetTimer` on its way to
      // arming a fresh probation timer - which would satisfy the assertion
      // below through the RECOVERY path rather than the drop, and the test
      // would pass against the unfixed code. The bug lives entirely in the
      // window this pause holds open.
      let releaseRevalidation: () => void = () => undefined;
      const auth: StreamAuthRevalidator = {
        revalidateForReconnect: () =>
          new Promise((resolve) => {
            releaseRevalidation = () => resolve("rotated");
          }),
      };
      const session = buildSession(relay, lease, auth);
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // Premise, same as the sibling above: exactly one 30s timer exists, so
        // this fingerprints the probation timer and not `RECONNECT_MAX_BACKOFF_MS`.
        const armed = setTimeoutSpy.mock.results
          .filter(
            (_result, index) =>
              setTimeoutSpy.mock.calls[index][1] === RECONNECT_STABLE_RESET_MS,
          )
          .map((result) => result.value);
        expect(armed).toHaveLength(1);

        clearTimeoutSpy.mockClear();
        await relay.sendStreamFatal(
          SESSION_CONTROL_STREAM_ID,
          unauthorizedDetails(),
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(false), WAIT);

        expect(clearTimeoutSpy).toHaveBeenCalledWith(armed[0]);
      } finally {
        releaseRevalidation();
        session.close();
        setTimeoutSpy.mockRestore();
        clearTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a congestion kill after the session reached ready redials at the full cap, not one rung under it",
    async () => {
      // `raiseReconnectBackoffToMax` solves for the ATTEMPT whose backoff is
      // the cap, but post-ready `scheduleReconnect` reads rung `attempt - 1`
      // (rung 0 is the immediate recovery redial). Ignoring that offset lands
      // one rung short - 16s against a promised 30s - so a relay
      // `policy_violation`, which is a congestion signal, redials an already
      // overloaded relay at half the interval it claims to.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession(
        buildSessionOptions(relay, lease, null),
      );
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        setTimeoutSpy.mockClear();

        relay.sendRelayKill("killed", "policy_violation");

        const delays = setTimeoutSpy.mock.calls.map((call) => call[1]);
        expect(delays).toContain(RECONNECT_MAX_BACKOFF_MS);
        // The value the regression actually produces: rung 4 of the doubling
        // ladder rather than rung 5. Derived from the constants so it tracks
        // them if they move.
        //
        // It was written as `RECONNECT_MAX_BACKOFF_MS / 2` (15_000), which is
        // not a rung of a ladder that doubles from 1_000 and therefore could
        // never fail - the positive assertion above was carrying this test on
        // its own. Same family as the 30_000 collision this file works around
        // in three places: an assertion naming a plausible number rather than
        // a reachable one.
        expect(delays).not.toContain(RECONNECT_INITIAL_BACKOFF_MS * 2 ** 4);
      } finally {
        session.close();
        setTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reports reattach duration from the moment the link was lost, including the backoff wait",
    async () => {
      // The clock used to start at `beginConnect`, so the backoff the client
      // imposed on ITSELF was excluded: a 1s wait plus a 5ms dial logged
      // "reattached in 5ms" against 1005ms of real user downtime, and the
      // budget the line exists to make falsifiable could not be checked.
      //
      // Two drops, because the FIRST post-ready drop takes the immediate rung
      // (0ms) and would leave nothing to exclude. The second pays rung 0 of
      // the ladder, `RECONNECT_INITIAL_BACKOFF_MS`, which is what must show up
      // in the total.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        relay.sendRelayKill("killed", "host_gone");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        infoSpy.mockClear();
        // The ready boundary arms a 30s probation timer, but the rung under
        // test is 1s. Clear first so this proves the reconnect timer itself,
        // not a timer left by the preceding recovery.
        setTimeoutSpy.mockClear();
        relay.sendRelayKill("killed", "host_gone");
        expect(setTimeoutSpy).toHaveBeenCalledWith(
          expect.any(Function),
          RECONNECT_INITIAL_BACKOFF_MS,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const line = infoSpy.mock.calls
          .map((call) => String(call[0]))
          .find((text) => text.includes("reattached in"));
        expect(line).toBeDefined();
        const total = Number(/reattached in (\d+)ms/.exec(line ?? "")?.[1]);
        const wait = Number(/wait=(\d+)ms/.exec(line ?? "")?.[1]);
        // `wait` is the production's own wall-clock delta between two
        // `Date.now()` stamps, while the real timer runs on the event loop's
        // cached clock, which can be several milliseconds staler than either
        // stamp: a correct 1,000ms timer can log well under 1,000ms, so no
        // fixed millisecond tolerance is sound. The regression this guards (the
        // backoff excluded from the clock) logs a few milliseconds, and half
        // the rung still separates the two by about 500ms. The exact 1,000ms
        // arm is asserted above.
        expect(wait).toBeGreaterThanOrEqual(RECONNECT_INITIAL_BACKOFF_MS / 2);
        expect(total).toBeGreaterThanOrEqual(wait);
      } finally {
        session.close();
        infoSpy.mockRestore();
        setTimeoutSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession host_detached readiness evidence", () => {
  it(
    "stops answering ready and rejects sends as retryable while the host leg is detached, then recovers through the full re-attach",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(1);

        // Relay says the HOST's leg is gone. The session keeps its socket and
        // its "ready" phase while it waits - but the scheduler is paused and
        // nothing will drain it, so answering "ready" would be the standing
        // lie R4-B5 kills (Settings rendering Online, off this session, for a
        // host that is OFF - for up to the 15-min standing bound), and an
        // enqueued unary would just die at the 30s timeout as NON-retryable.
        relay.sendHostAttachment("host_detached");
        expect(session.isReady()).toBe(false);
        expect(session.isClosed()).toBe(false);

        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(RetryableTransportError);

        // `host_attached` out of detached means the host rebuilt its Noise
        // state - the session routes it through a FULL re-attach, whose ready
        // boundary restores the evidence and fires availability recovery.
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(2);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "retracts the AUTHORITY session on host_detached (the socket stays), and re-announces at the re-attach's ready boundary",
    async () => {
      // The arm above pins the readiness LATCH (`isReady()`), which is what
      // `hasReadyRemoteSession` reads. This one pins the other announcement
      // this connection makes: the selection authority's session, whose
      // presence suppresses every death verdict for the host and pins its
      // lease `ready`. It used to survive the detach, reasoning from the
      // latch - a different consumer - so a remote host whose box lost power
      // read `ready` in every window, refusals against it were dropped, no
      // corpse ceiling armed, and failover waited on the 15-minute standing
      // bound (re-armed by every attach, so measured from the LAST attach).
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const established = recorder.callsNamed("sessionEstablished");
        expect(established).toHaveLength(1);
        const firstSessionId = established[0].sessionId;
        // Premise: nothing retracted yet.
        expect(recorder.callsNamed("sessionLost")).toEqual([]);

        relay.sendHostAttachment("host_detached");
        // The socket is kept (the re-attach path depends on it) ...
        expect(session.isClosed()).toBe(false);
        // ... and the authority session is retracted, by name, at once.
        const lost = recorder.callsNamed("sessionLost");
        expect(lost).toHaveLength(1);
        expect(lost[0].sessionId).toBe(firstSessionId);
        expect(lost[0].hostId).toBe("host-1");

        // The re-attach redials and reaches a NEW ready boundary, which
        // announces a fresh session under the next connect generation.
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const reestablished = recorder.callsNamed("sessionEstablished");
        expect(reestablished).toHaveLength(2);
        expect(reestablished[1].sessionId).not.toBe(firstSessionId);
        expect(recorder.callsNamed("sessionLost")).toHaveLength(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteStreamClient dynamic subscribe params", () => {
  it.each([
    { minor: 0, frame: releasedLegacyDraftFrame },
    { minor: 1, frame: liveLegacyDraftFrame },
  ])(
    "consumes a legacy draft upsert from a canonical 1.$minor relay peer",
    async ({ minor, frame }) => {
      const relay = new FakeRelayHost();
      relay.streamManifest = { "drafts.subscribe": { major: 1, minor } };
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: hostStreamRpcRegistry,
      });
      try {
        const stream = session.subscribeAtVersion(
          "drafts.subscribe",
          { major: 1, minor: 0 },
          {},
        );
        const received = vi.fn();
        stream.onServerFrame(received);
        await vi.waitFor(
          () => expect(relay.subscribeSchemaVersions).toHaveLength(1),
          WAIT,
        );
        expect(relay.subscribeSchemaVersions).toEqual([{ major: 1, minor }]);
        expect(relay.subscribeParams).toEqual([{}]);
        if (minor === 1)
          expect(
            draftsSubscribeV10.serverFrameSchema.safeParse(frame).success,
          ).toBe(false);
        const streamId = relay.subscribeStreamIds[0];
        if (streamId === undefined)
          throw new Error("expected the subscription");
        await relay.sendStreamFrame(
          streamId,
          frame,
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(
          () => expect(received).toHaveBeenCalledWith(frame, null),
          WAIT,
        );
      } finally {
        session.close();
      }
    },
  );

  it(
    "publishes manifest-derived stream support and version, then forgets it on disconnect",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof cursorStreamRegistry
      >(session);
      const supportChanges: string[] = [];
      const unsubscribe = streamClient.subscribeMethodSupport(() => {
        supportChanges.push(streamClient.getMethodSupport("cursor.subscribe"));
      });

      expect(streamClient.getMethodSupport("cursor.subscribe")).toBe("unknown");
      expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toBe(
        null,
      );

      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(streamClient.getMethodSupport("cursor.subscribe")).toBe(
          "supported",
        );
        // A single-major entry carries no `supportedMajors` (absence means
        // the entry's own major), so the republished version has none either.
        expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toEqual(
          { major: 1, minor: 0 },
        );

        relay.dropCurrentConnection();
        await vi.waitFor(
          () =>
            expect(streamClient.getMethodSupport("cursor.subscribe")).toBe(
              "unknown",
            ),
          WAIT,
        );
        await vi.waitFor(
          () =>
            expect(supportChanges).toEqual([
              "supported",
              "unknown",
              "supported",
            ]),
          WAIT,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        unsubscribe();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "answers repeated capability reads with one identity until the manifest moves",
    async () => {
      const relay = new FakeRelayHost();
      // Host and client on the SAME registry: equal minors, so the verdict
      // picks the client canonical - the half `selectConnectionManifestForPeer`
      // rebuilds per call. That is the arm that looped: the reads are
      // `useSyncExternalStore` snapshots, and a fresh object per read is a
      // re-render per commit until React throws #185.
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof cursorStreamRegistry
      >(session);

      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const version = streamClient.getMethodSchemaVersion("cursor.subscribe");
        expect(version).toEqual({ major: 1, minor: 0 });
        expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toBe(
          version,
        );
        // Reading the sibling verdict must not disturb the version identity.
        expect(streamClient.getMethodSupport("cursor.subscribe")).toBe(
          "supported",
        );
        expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toBe(
          version,
        );

        // A drop retracts the manifest and the version with it. The redial's
        // ack installs a DIFFERENT manifest - one without the method - and
        // the verdict must follow it: a cache keyed on the method alone would
        // keep answering the retired manifest's `supported` here.
        relay.dropCurrentConnection();
        relay.streamManifest = {};
        await vi.waitFor(
          () =>
            expect(
              streamClient.getMethodSchemaVersion("cursor.subscribe"),
            ).toBe(null),
          WAIT,
        );
        await vi.waitFor(
          () =>
            expect(streamClient.getMethodSupport("cursor.subscribe")).toBe(
              "unsupported",
            ),
          WAIT,
        );
        expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toBe(
          null,
        );

        // And back: the method returns with the next ack, readable again and
        // once more one identity across reads.
        relay.dropCurrentConnection();
        relay.streamManifest = buildStreamManifest(
          cursorStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        await vi.waitFor(
          () =>
            expect(
              streamClient.getMethodSchemaVersion("cursor.subscribe"),
            ).toEqual({ major: 1, minor: 0 }),
          WAIT,
        );
        const reacked = streamClient.getMethodSchemaVersion("cursor.subscribe");
        expect(streamClient.getMethodSchemaVersion("cursor.subscribe")).toBe(
          reacked,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reports a pinned remote incompatibility as a closed connection before the batch start was sent",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = {
        "worktree.deleteBatchByPath": { major: 1, minor: 0 },
      };
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: hostStreamRpcRegistry,
      });
      const goFatal = vi.spyOn(LogicalStream.prototype, "goFatal");
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof hostStreamRpcRegistry
      >(session);
      const onConnectionStatus = vi.fn();
      const batch = new WorktreeDeleteBatchStreamClient({
        wsStreamClient: streamClient,
        commandId: "6f1a6a0e-1f0f-4a1e-9f0d-1b6f0c2c9f11",
        source: "settings",
        targets: [
          { worktreePath: "/wt/force", scripts: null, stopOwners: true },
        ],
        callbacks: {
          onTargetStarted: () => undefined,
          onTargetPhase: () => undefined,
          onTargetOutput: () => undefined,
          onTargetComplete: () => undefined,
          onTargetFailed: () => undefined,
          onCommandComplete: () => undefined,
          onCommandFailed: () => undefined,
          onConnectionStatus,
          onBackoffEntered: () => undefined,
        },
      });
      try {
        await vi.waitFor(
          () =>
            expect(onConnectionStatus).toHaveBeenCalledWith(
              expect.objectContaining({ status: "closed", startSent: false }),
            ),
          WAIT,
        );
        expect(goFatal).toHaveBeenCalledWith(
          expect.objectContaining({
            code: "INCOMPATIBLE",
            incompatibleMethods: [
              expect.objectContaining({
                method: "worktree.deleteBatchByPath",
              }),
            ],
          }),
        );
        // Admission failed inside `openSubscription`; no destructive subscribe
        // was ever enqueued on the mux wire.
        expect(relay.subscribeParams).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        batch.close();
        session.close();
        goFatal.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "selects an installed older stream major advertised by an RC host",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = {
        "cursor.subscribe": { major: 1, minor: 0 },
      };
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: dualMajorCursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof dualMajorCursorStreamRegistry
      >(session);
      const stream = streamClient.subscribe("cursor.subscribe", {
        cursor: null,
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        expect(relay.subscribeSchemaVersions[0]).toEqual({
          major: 1,
          minor: 0,
          supportedMajors: [1, 2],
        });
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "re-reads the current params before a reconnect re-subscribes",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof cursorStreamRegistry
      >(session);
      let cursor: number | null = null;
      const stream = streamClient.subscribeWithParamsProvider(
        "cursor.subscribe",
        () => ({ cursor }),
      );
      try {
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        expect(relay.subscribeParams[0]).toEqual({ cursor: null });

        // Advance application state while the first physical connection is
        // live. Freezing the provider at stream creation makes this assertion
        // fail with the original null cursor (the required ablation).
        cursor = 42;
        relay.dropCurrentConnection();
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(2),
          WAIT,
        );
        expect(relay.subscribeParams[1]).toEqual({ cursor: 42 });
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "publishes the negotiated stream method version to the host-keyed registry (remote plane)",
    async () => {
      // This suite's `RemoteSession` is the `clients/shared` adapter
      // (imported above from `../remote-session`), not the bare protocol
      // core - its constructor hard-codes `onNegotiatedStreamMethodVersions`
      // to `recordNegotiatedStreamMethodVersions` and its options type omits
      // the field entirely, so a caller cannot override it. That is exactly
      // the production wiring this test pins: the remote plane publishes to
      // the SAME host-keyed registry the local `WsStreamClient` plane does
      // (see `ws-stream-client.test.ts`'s sibling assertion).
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      // This registry is a module-level singleton shared across the whole
      // suite, so a sibling test's own "host-1" recording (e.g. the one two
      // cases above) can still be live here - reset first rather than
      // asserting a pre-handshake `null` that would be a false negative.
      resetNegotiatedStreamVersions();

      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        await vi.waitFor(
          () =>
            expect(
              getNegotiatedStreamMethodVersion("host-1", "cursor.subscribe"),
            ).not.toBeNull(),
          WAIT,
        );
        expect(
          getNegotiatedStreamMethodVersion("host-1", "cursor.subscribe"),
        ).toEqual({ major: 1, minor: 0 });
      } finally {
        session.close();
        resetNegotiatedStreamVersions();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession method-support listener isolation", () => {
  it(
    "survives a throwing capability observer instead of dropping the connection",
    async () => {
      // The `openAck` publish runs inside inbound frame dispatch, whose
      // rejection handler reads ANY throw as `inbound-decode-failed` and drops
      // the connection. Removing the per-listener guard does not merely lose
      // one notification: the redial re-throws on the NEXT openAck, so the
      // session never reaches ready at all and this `waitFor` times out.
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof cursorStreamRegistry
      >(session);
      // Registered FIRST, so the set's insertion order puts the fault ahead of
      // the healthy observer - which is what makes the second assertion below
      // evidence that a throw does not silence the rest of the set.
      const unsubscribeThrowing = streamClient.subscribeMethodSupport(() => {
        throw new Error("capability observer faulted");
      });
      const observed: string[] = [];
      const unsubscribeHealthy = streamClient.subscribeMethodSupport(() => {
        observed.push(streamClient.getMethodSupport("cursor.subscribe"));
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // One `open` on the wire: the session reached ready on its FIRST
        // physical connection, so nothing was dropped and redialled behind it.
        expect(relay.openBearers).toHaveLength(1);
        expect(observed).toEqual(["supported"]);
        const errorCalls: ReadonlyArray<ReadonlyArray<unknown>> =
          errorSpy.mock.calls;
        expect(
          errorCalls
            .map((call) => String(call[0]))
            .filter(
              (line) =>
                line === "[remote-session] method-support listener threw",
            ),
        ).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        unsubscribeThrowing();
        unsubscribeHealthy();
        session.close();
        errorSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "delivers the terminal retraction to its observers before retiring them",
    async () => {
      // `emitClosed` clears `methodSupportListeners`, and the retirement
      // itself has no public observation point - an already-closed session
      // notifies nobody either way, so asserting "not called after close"
      // would pass with or without the fix. What IS observable, and what the
      // clear must not preempt, is the last publish: the terminal
      // `teardownConnection` retracts this connection's manifest evidence, and
      // an observer that missed it would keep reading a dead session's
      // capability as `supported`.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamClient = new RemoteStreamClient<
        VersionedRpcRegistry,
        typeof cursorStreamRegistry
      >(session);
      const observed: string[] = [];
      const unsubscribe = streamClient.subscribeMethodSupport(() => {
        observed.push(streamClient.getMethodSupport("cursor.subscribe"));
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(observed).toEqual(["supported"]);

        session.close();
        expect(observed).toEqual(["supported", "unknown"]);
        expect(streamClient.getMethodSupport("cursor.subscribe")).toBe(
          "unknown",
        );
        expect(relay.errors).toEqual([]);
      } finally {
        unsubscribe();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession dial-failure logging", () => {
  // These pin the WIRING, not the throttle itself (dial-failure-log.test.ts
  // owns that): a failing connect loop must produce a line saying WHY, and a
  // recovered session must say it recovered. The console is the sink on
  // purpose - shared OSS transport code has no logger seam, and the desktop
  // shell forwards renderer console output into its log file.

  function sessionLines(
    calls: ReadonlyArray<ReadonlyArray<unknown>>,
  ): string[] {
    return calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith("[remote-session]"));
  }

  it(
    "names a missing host token when the client has no token to present",
    async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(
          () =>
            expect(sessionLines(warnSpy.mock.calls)).toContainEqual(
              expect.stringContaining("missing-host-token"),
            ),
          WAIT,
        );
      } finally {
        session.close();
        warnSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "logs a grant-mint failure once, with its detail, and suppresses identical retries",
    async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      let mintCalls = 0;
      const options = buildSessionOptions(relay, lease, null);
      const session = new RemoteSession({
        ...options,
        grantProvider: () => {
          mintCalls += 1;
          return Promise.resolve({
            kind: "unavailable" as const,
            detail: "authn answered HTTP 500",
            context: "signing key missing",
          });
        },
      });
      try {
        session.start();
        // Three attempts land inside ~4s of backoff (0s, 1s, 3s).
        await vi.waitFor(() => expect(mintCalls).toBeGreaterThanOrEqual(3), {
          timeout: 10_000,
          interval: 50,
        });
        const lines = sessionLines(warnSpy.mock.calls);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("could not mint an attach grant");
        expect(lines[0]).toContain("authn answered HTTP 500");
        expect(lines[0]).toMatch(/retrying in \d+ms/);
      } finally {
        session.close();
        warnSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "names a pre-attach_ack socket close for what it cannot distinguish (DNS / refused / rejected upgrade)",
    async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      // A factory whose sockets die instantly with the browser's opaque
      // 1006/empty close - exactly what a nonexistent relay hostname
      // produced in the real outage.
      const deadFactory: IStreamWebSocketFactory = {
        create: (): StreamWebSocketLike => {
          const socket = new FakeSocket(
            () => undefined,
            () => undefined,
          );
          queueMicrotask(() => {
            socket.onclose?.({ code: 1006, reason: "", wasClean: false });
          });
          return socket;
        },
      };
      const options = buildSessionOptions(relay, lease, null);
      const session = new RemoteSession({
        ...options,
        webSocketFactory: deadFactory,
      });
      try {
        session.start();
        await vi.waitFor(
          () =>
            expect(sessionLines(warnSpy.mock.calls).length).toBeGreaterThan(0),
          { timeout: 10_000, interval: 50 },
        );
        const line = sessionLines(warnSpy.mock.calls)[0];
        expect(line).toContain("code=1006");
        expect(line).toContain("before attach_ack");
        expect(line).toContain("DNS failure");
      } finally {
        session.close();
        warnSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "logs the recovery line once a previously-failing session has HELD ready for the dwell",
    async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      let mintCalls = 0;
      const options = buildSessionOptions(relay, lease, null);
      // The dwell timer has to be armed against the fake implementation to be
      // firable at all, so this precedes the session's construction.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const session = new RemoteSession({
        ...options,
        grantProvider: () => {
          mintCalls += 1;
          if (mintCalls < 3) {
            return Promise.resolve({
              kind: "unavailable" as const,
              detail: "authn answered HTTP 500",
              context: "",
            });
          }
          return Promise.resolve({
            kind: "ok" as const,
            grant: { grant: "grant-jws", expiresInSeconds: 300 },
          });
        },
      });
      // Matched on the recovery wording rather than the line prefix: the
      // session writes other `[remote-session]` info lines (an early redial),
      // and this suite is about the failure log's own recovery statement.
      const recoveryLines = (): string[] =>
        infoSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((line) => line.includes("recovered after"));
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // Reaching ready is not recovery. A connection that opens and dies
        // seconds later reaches this boundary every time, so the log must not
        // announce a recovery the connection has not yet earned.
        expect(recoveryLines()).toEqual([]);

        vi.advanceTimersByTime(RECONNECT_STABLE_RESET_MS + 1_000);

        const recoveries = recoveryLines();
        expect(recoveries).toHaveLength(1);
        expect(recoveries[0]).toContain(
          "recovered after 2 consecutive failures",
        );
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
        warnSpy.mockRestore();
        infoSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it("rejects on a TERMINAL session as a non-retryable transport failure", async () => {
    // "Not ready" covers two opposite futures. A dialing session will become
    // ready; a closed one never will - `close()` is terminal and `start()`
    // only re-dials from idle. Waiting on a closed session would park forever,
    // and calling it retryable would make the retry wrapper spend its whole
    // budget on a session that cannot answer (the Providers panel did exactly
    // that). A CLOSED session must reject immediately, non-retryable.
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const session = buildSession(relay, lease, null);
    session.close();
    expect(session.isClosed()).toBe(true);

    const error: unknown = await session
      .sendUnary("host.status", {}, null, null, null, undefined, false, null)
      .then(
        () => null,
        (reason: unknown) => reason,
      );

    expect(error).toBeInstanceOf(HostTransportFailureError);
    expect(error).not.toBeInstanceOf(RetryableTransportError);
  });

  it(
    "awaits the ready boundary and then sends while the session is still dialing",
    async () => {
      // D5.2: a still-dialing session is no longer rejected pre-send. The
      // call parks on the session's own phase machine and dispatches once the
      // fake relay completes the attach - which is the contract every consumer
      // that races a fresh remote session's first dial now depends on.
      const statusContract = defineRpcContract({
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 } as const,
        requestSchema: z.object({}),
        responseSchema: z.object({ ready: z.boolean() }),
      });
      const statusRegistry: VersionedRpcRegistry =
        defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
          "host.status": {
            1: {
              latestMinor: 0,
              versions: {
                0: {
                  contract: statusContract,
                  upgradeFromPreviousVersion: null,
                },
              },
              downgradePathsFromLatest: {},
            },
          },
        });
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryResult = { ready: true };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        expect(session.isReady()).toBe(false);
        expect(session.isClosed()).toBe(false);

        const resultPromise = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        // Still not ready when the call is issued - the await-ready path must
        // hold rather than reject.
        expect(session.isReady()).toBe(false);

        const result = await resultPromise;
        expect(session.isReady()).toBe(true);
        expect(result).toEqual({ ready: true });
        expect(relay.unaryRequests).toHaveLength(1);
        expect(relay.unaryRequests[0]?.method).toBe("host.status");
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "rejects an in-flight sendUnary as retryable when the attach attempt fails mid-dial",
    async () => {
      // A parked caller is riding THIS attach attempt: if the socket drops
      // before ready, the wait must reject RetryableTransportError (pre-send,
      // so the caller's retry license buys a fresh attach) rather than hang.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      // Factory whose sockets die before the handshake can finish - same
      // shape as a DNS/refused mid-dial.
      const deadFactory: IStreamWebSocketFactory = {
        create: (): StreamWebSocketLike => {
          const socket = new FakeSocket(
            () => undefined,
            () => undefined,
          );
          queueMicrotask(() => {
            socket.onclose?.({
              code: 1006,
              reason: "mid-dial-drop",
              wasClean: false,
            });
          });
          return socket;
        },
      };
      const options = buildSessionOptions(relay, lease, null);
      const session = new RemoteSession({
        ...options,
        webSocketFactory: deadFactory,
      });
      try {
        session.start();
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        // RetryableTransportError extends HostTransportFailureError - the
        // pin is that the class carries the retry license (subclass), not a
        // terminal transport failure alone.
        expect(error).toBeInstanceOf(RetryableTransportError);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "rejects an in-flight sendUnary as non-retryable when the session goes terminal mid-wait",
    async () => {
      // An incompatible-protocol fatal is terminal: a parked caller must get
      // HostTransportFailureError (with fatal details), not hang forever and
      // not inherit a retry license for a session that will never answer.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: {
          code: "INCOMPATIBLE",
          reason: "manifest mismatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(error).not.toBeInstanceOf(RetryableTransportError);
        expect(
          (error as HostTransportFailureError).fatalDetails,
        ).not.toBeNull();
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "rejects a parked sendUnary when the caller's authority aborts mid-dial",
    async () => {
      // Parking on the phase machine only became safe once the caller could
      // still get out. A cancelled TanStack read (or a replaced host binding)
      // aborts its authority; without this the call stayed parked for the
      // whole dial, holding the request coordinator's active slot, and then
      // dispatched to the host anyway at the ready boundary.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      const controller = new AbortController();
      try {
        session.start();
        expect(session.isReady()).toBe(false);
        const pending = session.sendUnary(
          "host.status",
          {},
          null,
          controller.signal,
          null,
          undefined,
          false,
          null,
        );
        controller.abort();

        const error: unknown = await pending.then(
          () => null,
          (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(HostRequestAbortedError);
        // Never dispatched: the abort landed before any frame was enqueued,
        // and the session going ready afterwards must not resurrect it.
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not dispatch a request whose authority aborted between the ready boundary and the send",
    async () => {
      // The ordering the post-wait recheck exists for, and the one the abort
      // LISTENER cannot catch. Queuing the abort as a microtask from the
      // availability listener puts it ahead of the waiter's own continuation:
      // `settleReadyWaiters(true)` resolves (and DISPOSES this waiter's abort
      // listener) first, then the queued abort runs, and only then does
      // `sendUnary` resume - already past every guard except the recheck
      // immediately before the enqueue.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      const controller = new AbortController();
      session.subscribeAvailabilityRecovered(() => {
        queueMicrotask(() => {
          controller.abort();
        });
      });
      try {
        session.start();
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            controller.signal,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRequestAbortedError);
        // Never reached the wire, even though the session DID become ready.
        expect(session.isReady()).toBe(true);
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession negotiated-manifest publication", () => {
  // The registry is module-level by design (a host's manifest is a property
  // of the host process, not of one messenger), so these tests reset it.
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  it(
    "publishes the openAck's merged rpc manifest at the ready boundary - optional methods included",
    async () => {
      const relay = new FakeRelayHost();
      // Methods the CLIENT's registry does not know: exactly the shape of an
      // optional (non-floor) method a newer host advertises - the case that
      // silently failed closed when the remote path did not publish.
      relay.optionalRpcManifest = {
        "host.usage.summary": { major: 1, minor: 0 },
        "workspace.writeFile": { major: 2, minor: 1 },
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      // Fail-closed before any handshake: unknown, never false.
      expect(getNegotiatedHostMethods("host-1")).toBeNull();
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(getNegotiatedHostMethods("host-1")).toEqual(
          new Set(["host.usage.summary", "workspace.writeFile"]),
        );
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  /**
   * The remote half of the dispatch-time version floor. Both transports carry
   * `HostRequestOptions.requiredHostMethodVersion`, and a guard implemented on
   * one leg only is worse than none: a surface that trusts the refusal would
   * silently lose it for every consumer whose host happens to be remote.
   *
   * The publication tests above are also why the floor cannot be read from the
   * registry instead - it is refreshed by re-attach, so between a read and a
   * send it names whichever host most recently handshook, not the one that
   * will answer.
   */
  it(
    "refuses a unary pre-send when this session's own manifest is below the caller's floor",
    async () => {
      const relay = new FakeRelayHost();
      relay.optionalRpcManifest = {
        "epic.create": { major: 1, minor: 0 },
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const error: unknown = await session
          .sendUnary("host.status", {}, null, null, null, undefined, false, {
            method: "epic.create",
            version: { major: 1, minor: 1 },
          })
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
        // Pre-send is the whole claim: nothing reached the relay.
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "lets a unary through when the same session's manifest MEETS the floor",
    async () => {
      // The control. It settles on the registry's declared degrade for a
      // method this client's (empty) registry does not know, which is the
      // pre-existing behaviour - what matters is that the floor is no longer
      // what stopped it.
      const relay = new FakeRelayHost();
      relay.optionalRpcManifest = {
        "epic.create": { major: 1, minor: 1 },
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const error: unknown = await session
          .sendUnary("host.status", {}, null, null, null, undefined, false, {
            method: "epic.create",
            version: { major: 1, minor: 1 },
          })
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).not.toBeInstanceOf(HostMethodVersionUnsatisfiedError);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "refreshes the published set on re-attach - a host upgraded under a live session self-corrects",
    async () => {
      const relay = new FakeRelayHost();
      relay.optionalRpcManifest = {
        "host.usage.summary": { major: 1, minor: 0 },
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(getNegotiatedHostMethods("host-1")).toEqual(
          new Set(["host.usage.summary"]),
        );
        // The host restarts on a newer binary advertising one more optional
        // method; the client's re-attach after the drop must overwrite the
        // stale entry without an app restart.
        relay.optionalRpcManifest = {
          "host.usage.summary": { major: 1, minor: 0 },
          "host.newly.added": { major: 1, minor: 0 },
        };
        relay.dropCurrentConnection();
        await vi.waitFor(
          () =>
            expect(getNegotiatedHostMethods("host-1")).toEqual(
              new Set(["host.usage.summary", "host.newly.added"]),
            ),
          WAIT,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  /**
   * The version half of the same publish, mirroring `WsRpcClient`'s pin in
   * `ws-rpc-client.test.ts`. A2/critique finding 5: without the exact
   * negotiated `{major, minor}` per method, a same-major feature gate cannot
   * tell a V12 host from a V11 host that silently degraded the request.
   */
  it(
    "records the exact negotiated version from the session openAck",
    async () => {
      const relay = new FakeRelayHost();
      relay.optionalRpcManifest = {
        "host.usage.summary": { major: 2, minor: 4 },
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      expect(
        getNegotiatedHostMethodVersion("host-1", "host.usage.summary"),
      ).toBeNull();
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(
          getNegotiatedHostMethodVersion("host-1", "host.usage.summary"),
        ).toEqual({ major: 2, minor: 4 });
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession absent optional method", () => {
  // A method the client knows and the host never advertised. Before the
  // floor/optional split this was unreachable - the handshake fataled on the
  // skew - so the remote path had no degrade at all and would have answered a
  // generic RPC_ERROR. Callers key off E_HOST_UNSUPPORTED (the run-settings
  // write queue suppresses exactly that code to fall back to legacy
  // persist-on-next-send), so a generic error reads as a real failure.
  const unsupportedV10 = defineRpcContract({
    method: "host.syntheticUnsupported",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ ok: z.boolean() }),
  });
  // Typed as the erased `VersionedRpcRegistry` at the declaration (same shape
  // as `emptyRpcRegistry` above) so the session can take it directly - the
  // repo bans chained/`as unknown` assertions, and none is needed here.
  const unsupportedRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry([] as const, {
      "host.syntheticUnsupported": {
        degrade: { kind: "unsupported" },
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: unsupportedV10, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  const absentTaskHostMethod = defineRpcContract({
    method: "epic.listTaskHosts",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({ taskId: z.string() }),
    responseSchema: z.object({ hosts: z.array(z.string()) }),
  });
  const absentTaskHostRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry([] as const, {
      "epic.listTaskHosts": {
        degrade: { kind: "unsupported" },
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: absentTaskHostMethod,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  it(
    "refuses an absent task-host method before it reaches the relay",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: absentTaskHostRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const error: unknown = await session
          .sendUnary(
            "epic.listTaskHosts",
            { taskId: "task-1" },
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(HostRpcError);
        expect((error as HostRpcError).code).toBe("E_HOST_UNSUPPORTED");
        expect(relay.unaryRequests).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "applies the declared unsupported degrade instead of a generic RPC_ERROR",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: unsupportedRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.syntheticUnsupported",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRpcError);
        expect((error as HostRpcError).code).toBe("E_HOST_UNSUPPORTED");
        expect(
          (error as HostRpcError).fatalDetails?.upgradeGuidance
            ?.hostShouldUpgrade,
        ).toBe(true);
        // Raised here for a method the host never advertised, not the host's
        // answer: nothing was sent.
        expect(isTargetAnswer(error)).toBe(false);
        expect(relay.unaryRequests).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("released draft unary callers over relay", () => {
  const { manifest } = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );

  it.each(releasedDraftWireCases)(
    "writes the released payload for $label",
    async ({ method, params, result, peer, expected, callerContract }) => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = manifest;
      relay.optionalRpcManifest = { [method]: peer };
      relay.unaryResult = result;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: hostRpcRegistry,
      });
      try {
        await expect(
          session.sendUnary(
            method,
            params,
            null,
            null,
            null,
            undefined,
            false,
            { ...callerContract, requiredHostMethodVersion: null },
          ),
        ).resolves.toEqual(result);
        expect(relay.unaryRequests).toMatchObject([
          { method, schemaVersion: expected, params },
        ]);
      } finally {
        session.close();
      }
    },
  );

  it("refuses before writing when the reconnected relay peer drops the released lines", async () => {
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = manifest;
    relay.optionalRpcManifest = { "drafts.list": { major: 2, minor: 0 } };
    relay.unaryResult = { drafts: [], tombstones: [], snapshotSeq: 0 };
    const lease = new MutableBearerLease("valid-token", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      rpcRegistry: hostRpcRegistry,
    });
    const caller = {
      callerVersion: { major: 2, minor: 0 },
      fallbackWireVersions: [{ major: 1, minor: 0 }],
      requiredHostMethodVersion: null,
    };
    try {
      await expect(
        session.sendUnary(
          "drafts.list",
          {},
          null,
          null,
          null,
          undefined,
          false,
          caller,
        ),
      ).resolves.toEqual(relay.unaryResult);
      relay.optionalRpcManifest = { "drafts.list": { major: 3, minor: 0 } };
      relay.dropCurrentConnection();
      await expect(
        session.sendUnary(
          "drafts.list",
          {},
          null,
          null,
          null,
          undefined,
          false,
          caller,
        ),
      ).rejects.toMatchObject({ code: "DOWNGRADE_UNSUPPORTED" });
      expect(relay.openGrants).toHaveLength(2);
      expect(relay.unaryRequests).toMatchObject([
        {
          method: "drafts.list",
          schemaVersion: { major: 2, minor: 0 },
          params: {},
        },
      ]);
    } finally {
      session.close();
    }
  });
});

describe("RemoteSession fallback degrade version anchoring", () => {
  // `degrade.to` names version 1.0 while the target's canonical is 1.1. The
  // request handed to the fallback is ALREADY adapted to 1.0, so dispatching
  // it at canonical would validate `{}` against 1.1's `{verbose}` schema and
  // transform the response with the wrong contract. Re-entering the public
  // `sendUnary` would do exactly that - hence the version-preserving internal
  // dispatch this pins.
  const statusV10 = defineRpcContract({
    method: "host.status",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ ready: z.boolean() }),
  });
  const statusV11 = defineRpcContract({
    method: "host.status",
    schemaVersion: { major: 1, minor: 1 } as const,
    requestSchema: z.object({ verbose: z.boolean() }),
    responseSchema: z.object({ ready: z.boolean(), detail: z.string() }),
  });
  const skewFallbackV10 = defineRpcContract({
    method: "host.syntheticSkewFallback",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({ label: z.string() }),
    // `detailSeen` is the DISCRIMINATOR: `detail` exists only on the 1.1
    // response, so it is true exactly when the response was decoded (and
    // upgraded) at canonical instead of at the declared 1.0.
    responseSchema: z.object({ summary: z.string(), detailSeen: z.boolean() }),
  });
  const upgradeStatus = defineUpgradePath<typeof statusV10, typeof statusV11>({
    from: statusV10.schemaVersion,
    to: statusV11.schemaVersion,
    upgradeRequest: () => ({ verbose: false }),
    upgradeResponse: (response) => ({
      ready: response.ready,
      detail: "upgraded",
    }),
  });
  const skewRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
      "host.status": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: statusV10, upgradeFromPreviousVersion: null },
            1: {
              contract: statusV11,
              upgradeFromPreviousVersion: upgradeStatus,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
      "host.syntheticSkewFallback": {
        degrade: defineFallbackMethodDegrade<
          typeof skewFallbackV10,
          typeof statusV10,
          "host.status"
        >({
          kind: "fallback",
          to: { method: "host.status", major: 1, minor: 0 },
          adaptRequest: () => ({}),
          adaptResponse: (response) => ({
            summary: response.ready ? "ready" : "not-ready",
            detailSeen: Object.prototype.hasOwnProperty.call(
              response,
              "detail",
            ),
          }),
        }),
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: skewFallbackV10, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  it(
    "dispatches the fallback at degrade.to, not the target's canonical version",
    async () => {
      const relay = new FakeRelayHost();
      // The host has the older 1.0 target on its FLOOR and NOT the
      // fallback's own (optional) method.
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryResult = { ready: true };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: skewRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const result: unknown = await session.sendUnary(
          "host.syntheticSkewFallback",
          { label: "x" },
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        // adaptResponse ran over the DECLARED 1.0 response shape: no `detail`
        // key, i.e. no canonical-version upgrade was applied on the way back.
        expect(result).toEqual({ summary: "ready", detailSeen: false });
        // ONE request, sent as host.status anchored at the DECLARED 1.0 -
        // canonical 1.1 here would have rejected the adapted `{}` payload.
        expect(relay.unaryRequests).toHaveLength(1);
        expect(relay.unaryRequests[0]?.method).toBe("host.status");
        expect(relay.unaryRequests[0]?.schemaVersion).toEqual({
          major: 1,
          minor: 0,
        });
        expect(relay.unaryRequests[0]?.params).toEqual({});
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession wake", () => {
  it("pulls a redial forward from an escalated backoff instead of waiting it out", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Four failed opens escalate the armed backoff through 1s/2s/4s to the
    // 8s step before the fifth is allowed to succeed.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 4
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => relay.openBearers.length === 4, 12_000, 50);
      // A beat for the 4th fatal's async round trip to land and the 8s
      // backoff to actually be armed before waking it.
      await advanceNoiseClock(300);
      session.wake("app-resumed", null);
      // The collapsed redial is a sub-second draw, so a budget well under
      // the armed tier's JITTERED minimum (8s halved, not 8s) is what makes
      // this an honest check rather than a race with the schedule.
      await advanceNoiseUntil(() => session.isReady(), 2_500, 50);
      expect(relay.openBearers).toHaveLength(5);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 20_000);

  it(
    "does not dial instantly on wake - the collapse is a jittered sub-second draw, never zero",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      // A single failed open arms the 1s (initial) backoff.
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? { kind: "fatal", details: retryableDropDetails() }
          : { kind: "ack" };
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        session.wake("app-resumed", null);
        // Shortly after the wake, no new dial has begun: the draw is bounded
        // below by half the initial backoff, so an immediate dial is not a
        // thing this can produce however loudly it is woken.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(relay.openBearers).toHaveLength(1);
        // It still redials, on roughly the schedule the failure armed.
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openBearers).toHaveLength(2);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it("a burst of wakes during an escalated backoff produces exactly one extra dial", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Three failed opens escalate the armed backoff to the 4s step.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => relay.openBearers.length === 3, 8_000, 50);
      await advanceNoiseClock(300);
      // Five wakes in a row - the app-switch-flapping case. The armed timer
      // carries ONE collapse, spent by the first of these; the rest find it
      // already spent and draw nothing, so no wake can outbid another.
      for (let i = 0; i < 5; i += 1) {
        session.wake(`app-resumed-${i}`, null);
      }
      await advanceNoiseUntil(() => session.isReady(), 3_000, 50);
      // Exactly one extra dial, not five.
      expect(relay.openBearers).toHaveLength(4);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);
  it(
    "leaves a healthy, ready session untouched",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openBearers).toHaveLength(1);
        expect(recoveredEvents).toBe(1);

        session.wake("app-resumed", null);
        // Nothing to poke or collapse on a healthy session - give it a beat
        // and confirm it neither re-dialed nor re-fired recovery evidence.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(session.isReady()).toBe(true);
        expect(relay.openBearers).toHaveLength(1);
        expect(recoveredEvents).toBe(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not poke a session that is mid-dial or in backoff - no ping traffic reaches the wire",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      // A single failed open leaves the session in backoff, never ready.
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? { kind: "fatal", details: retryableDropDetails() }
          : { kind: "ack" };
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);

        // `wake` only pokes the socket of an already-ready session - a
        // connection that is mid-dial or sitting in backoff has nothing to
        // poke, so no keepalive traffic should reach the wire from this call.
        session.wake("app-resumed", null);
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(relay.pingCount).toBe(0);

        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "is a no-op on a closed session - it neither throws nor dials",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: {
          code: "INCOMPATIBLE",
          reason: "manifest mismatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        const dialsBeforeWake = relay.openBearers.length;

        expect(() => session.wake("app-resumed", null)).not.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(relay.openBearers).toHaveLength(dialsBeforeWake);
        expect(session.isClosed()).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it("keeps its escalation after a wake-driven redial that also fails - wake never resets the attempt counter", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      // Two failures escalate the armed backoff to the 2s step.
      await advanceNoiseUntil(() => relay.openBearers.length === 2, 6_000, 50);
      await advanceNoiseClock(300);
      session.wake("app-resumed", null);
      // The woken redial (the third open) fails too - a real host outage,
      // not a resumed one. If `wake` had reset the attempt counter, THIS
      // failure would arm a fresh 1s backoff instead of continuing the
      // escalation to 4s.
      await advanceNoiseUntil(() => relay.openBearers.length === 3, 3_000, 50);
      const armedAt = Date.now();
      // Give a reset-attempt bug every chance to fire: a restarted schedule
      // arms the initial tier, whose jittered draw tops out at 1s, so its
      // redial would already have landed well inside this window. The
      // continued escalation's own jittered minimum sits above it.
      await advanceNoiseClock(1_800);
      expect(relay.openBearers).toHaveLength(3);
      await advanceNoiseUntil(() => session.isReady(), 5_000, 50);
      expect(relay.openBearers).toHaveLength(4);
      expect(Date.now() - armedAt).toBeGreaterThanOrEqual(1_800);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);

  it("probes on the caller's deadline - a muted socket is dropped and re-dialed on the short probe, not the default one", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 10_000, 50);
      expect(relay.openBearers).toHaveLength(1);
      // The half-open shape an OS suspend leaves: sends go out, nothing
      // answers.
      relay.answerPings = false;
      session.wake("app-resumed", {
        timeoutMs: 250,
        immediateRedialOnFailure: false,
      });
      // The 250ms probe deadline fails the socket and the recovery redial
      // (the first one, spread below 1s) dials again. Under the default 10s
      // deadline nothing would have moved yet - this window is what proves the
      // caller's deadline was the one armed.
      await advanceNoiseUntil(() => relay.openBearers.length === 2, 1_500, 25);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 10_000);
  it("a default-tuned wake joining an in-flight probe does not retract the arming wake's redial policy", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Reach ready with the ladder escalated, exactly as the rung-skip test
    // below - the latch is only observable when a rung would otherwise wait.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 8_000, 50);
      expect(relay.openBearers).toHaveLength(3);
      relay.answerPings = false;
      // The burst a real resume produces: the mobile resume arms the probe
      // with its policy, then a default-tuned trigger (`wake-online` crossing
      // the same edge) joins the SAME in-flight probe. The joiner must not
      // rewrite the policy the armed probe was started under.
      session.wake("app-resumed", {
        timeoutMs: 250,
        immediateRedialOnFailure: true,
      });
      session.wake("network-online", null);
      await advanceNoiseUntil(() => relay.openBearers.length === 4, 900, 25);
      await advanceNoiseUntil(() => session.isReady(), 10_000, 50);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);

  it("a failed probe with immediateRedialOnFailure skips the armed backoff rung", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Two failed opens escalate the ladder before the third is allowed to
    // succeed, so the session reaches ready with its attempt counter NOT at
    // zero (the stable reset needs 30s of sustained health it will not get).
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 8_000, 50);
      expect(relay.openBearers).toHaveLength(3);
      relay.answerPings = false;
      session.wake("app-resumed", {
        timeoutMs: 250,
        immediateRedialOnFailure: true,
      });
      // Probe fails at ~250ms; the loss funnel arms the escalated rung
      // (jittered floor 1s), and the latch pulls that redial to NOW. The
      // fourth open landing inside 900ms is therefore only reachable with
      // the rung skipped: 250ms (probe) + a same-tick redial.
      await advanceNoiseUntil(() => relay.openBearers.length === 4, 900, 25);
      await advanceNoiseUntil(() => session.isReady(), 10_000, 50);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);

  it("a stronger poke UPGRADES an in-flight default arm - reverse order of the joined-burst case", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 8_000, 50);
      expect(relay.openBearers).toHaveLength(3);
      relay.answerPings = false;
      // The online edge arms first: 10s deadline, no immediate redial. The
      // measured resume lands second with STRONGER evidence - under
      // first-poke-owns it would be discarded and the user would sit out the
      // 10s arm; monotonic merge shortens the deadline and raises the policy.
      session.wake("network-online", null);
      session.wake("app-resumed", {
        timeoutMs: 250,
        immediateRedialOnFailure: true,
      });
      await advanceNoiseUntil(() => relay.openBearers.length === 4, 900, 25);
      await advanceNoiseUntil(() => session.isReady(), 10_000, 50);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);

  it("an answered arm retires its policy - the next arm starts from its own arguments", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 8_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(3);
      // First arm: immediate-redial policy, and the relay ANSWERS it.
      const pingsBefore = relay.pingCount;
      session.wake("app-resumed", {
        timeoutMs: 3_000,
        immediateRedialOnFailure: true,
      });
      await vi.waitFor(
        () => expect(relay.pingCount).toBe(pingsBefore + 1),
        WAIT,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      // Second arm, after the answer: NO immediate-redial policy, and this
      // one fails. If retirement leaked the first arm's policy, the redial
      // would land inside the rung's jittered floor - the exact leak the
      // raise-only alternative to arm-scoped ownership would have had.
      relay.answerPings = false;
      session.wake("app-resumed-again", {
        timeoutMs: 250,
        immediateRedialOnFailure: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(relay.openBearers).toHaveLength(3);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 8_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(4);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
    }
  }, 15_000);

  it("an ordinary server drop while the arm is unanswered inherits its immediate-redial policy", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 8_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(3);
      relay.answerPings = false;
      session.wake("app-resumed", {
        timeoutMs: 3_000,
        immediateRedialOnFailure: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(redials.pulls()).toEqual([]);
      // The socket dies with an ORDINARY close (1006 server-drop), before
      // the arm's own deadline. That close is negative wake-probe evidence
      // all the same - the user is still watching - so it inherits the arm's
      // policy rather than being reserved for the synthetic timeout tuple:
      // its escalated rung is pulled to zero, and the fourth open is that
      // dial.
      relay.dropCurrentConnection();
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "wake-probe-failed", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(4), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 15_000); /**
   * A one-method registry for the `sendUnary` case below, which needs a
   * real dispatchable method rather than the suite's empty registries.
   */
  function statusRpcRegistry(): VersionedRpcRegistry {
    const statusContract = defineRpcContract({
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 } as const,
      requestSchema: z.object({}),
      responseSchema: z.object({ ready: z.boolean() }),
    });
    return defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
      "host.status": {
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: statusContract, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });
  }

  it("a request merely ARRIVING during backoff does not collapse it", async () => {
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
    relay.unaryResult = { ready: true };
    const lease = new MutableBearerLease("token", "user-1");
    // Three failed opens leave the armed backoff on the 4s step (2-4s once
    // jitter is applied), which is far longer than a collapsed redial.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      rpcRegistry: statusRpcRegistry(),
    });
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(3), {
        timeout: 8_000,
        interval: 50,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));

      // Demand alone earns nothing. The call parks on the attempt the
      // backoff already owns; it does NOT hurry it. If arriving were enough,
      // ambient polling reads would collapse the long tiers continuously and
      // an unavailable host would be dialed in a loop.
      const pending = session.sendUnary(
        "host.status",
        {},
        null,
        null,
        null,
        undefined,
        false,
        null,
      );
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      // A collapse would have dialed by now (its draw tops out at 1s); the
      // jittered 4s tier cannot have fired this early.
      expect(relay.openBearers).toHaveLength(3);

      await expect(pending).resolves.toEqual({ ready: true });
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
    }
  }, 15_000);

  it("does not forgive the failure streak until the connection has SURVIVED", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Three failures escalate to the 8s step, then the session goes ready.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 12_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(4);

      // Lose the connection well inside the proving dwell. Reaching ready
      // was not evidence this connection WORKS - a socket that opens and
      // dies seconds later reaches that boundary every time - so the streak
      // must still be at its escalated tier.
      session.requestSessionReconnect("forced-drop");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      // Forgiving at the boundary would have armed a fresh sub-second
      // backoff and redialed inside this window; the escalated tier (4-8s
      // jittered) cannot have.
      expect(relay.openBearers).toHaveLength(4);

      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 10_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(5);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
    }
  }, 25_000);

  /**
   * The two dwell cases below install fake timers BEFORE the session starts,
   * and that ordering is the whole test.
   *
   * A fake-timer implementation does not adopt timers already scheduled
   * against the real one, so switching over after the session has settled
   * leaves the dwell timer running natively: `advanceTimersByTime` cannot fire
   * it, and `clearTimeout` against it cannot be observed. Both cases then pass
   * or fail for reasons unrelated to what they assert - the cancellation case
   * in particular would pass whether or not the detach clears anything, which
   * is the one outcome a regression must never have.
   *
   * `shouldAdvanceTime` keeps the clock moving on its own, so the real Noise
   * handshake this harness performs still completes while the dwell stays
   * under the test's control.
   */
  function useDwellControlledTimers(): void {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  }
  it("cancels the pardon when the host leg detaches during the dwell", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    useDwellControlledTimers();
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 12_000,
        interval: 50,
      });

      // The host's uplink goes away. This is the loss that keeps its socket
      // and its Noise session, so nothing tears the connection down - yet
      // the mux is carrying nothing and `isReady` says so. A dwell that ran
      // to completion through this would pardon a streak on the strength of
      // a connection that spent the whole window dead.
      relay.sendHostAttachment("host_detached");
      expect(session.isReady()).toBe(false);
      // Fires the dwell timer for real if the detach left it armed - which
      // is what makes this a regression rather than a formality.
      vi.advanceTimersByTime(RECONNECT_STABLE_RESET_MS + 1_000);

      session.requestSessionReconnect("forced-drop");
      // Still escalated: a pardoned streak would have redialed well inside
      // this window, and the escalated tier cannot.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(relay.openBearers).toHaveLength(4);
    } finally {
      session.close();
      vi.useRealTimers();
    }
  }, 25_000);

  it("RemoteStreamClient.reconnectAll wakes its OWN session and no other", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Three failed opens escalate the armed backoff to the 4s step.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    const wakeSpy = vi.spyOn(session, "wake");
    // Built over an acquired view, as production does, so this also covers
    // the view's ownership guard: a client whose consumer has released must
    // not be able to hurry a session it no longer holds.
    const identity: RemoteSessionIdentity = {
      hostId: "host-reconnect-all-sweep",
      userId: "user-1",
      hostPublicKey: staticKeyHex("reconnect-all-sweep"),
      hostPqPublicKey: null,
      relayAttachUrl: "wss://relay.test/attach",
      authRecovery: "revalidate",
      authEpoch: "epoch-1",
      openAuth: "session-grant-or-sign-in",
      localGeneration: "",
    };
    const view = acquireRemoteSession(
      identity,
      { proactiveWakeEligible: true },
      () => session,
    );
    const streamClient = new RemoteStreamClient(view);
    try {
      view.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(3), {
        timeout: 8_000,
        interval: 50,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The client answers for its OWN session and nothing else - a session
      // in backoff is not ready, whatever any other cached session for the
      // host may be doing.
      expect(streamClient.isReady()).toBe(false);
      streamClient.reconnectAll("wake-resume", {
        probeFirst: true,
        wakeProbe: null,
      });
      expect(wakeSpy).toHaveBeenCalledWith("wake-resume", null);
      // Behaviourally: the collapsed sub-second redial, far sooner than the
      // escalated 4s tier (2-4s jittered) would have allowed.
      await vi.waitFor(() => expect(view.isReady()).toBe(true), {
        timeout: 1_800,
        interval: 50,
      });
      expect(streamClient.isReady()).toBe(true);
      expect(relay.openBearers).toHaveLength(4);

      // Released: the client is now a stale callback, and its reconnect must
      // stop reaching the session.
      view.close();
      const wakesBeforeRelease = wakeSpy.mock.calls.length;
      streamClient.reconnectAll("stale-callback", {
        probeFirst: true,
        wakeProbe: null,
      });
      expect(wakeSpy.mock.calls).toHaveLength(wakesBeforeRelease);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      wakeSpy.mockRestore();
    }
  }, 15_000);
});

describe("RemoteSession forceReconnect", () => {
  it("drops a ready session's socket and redials with no backoff wait", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const session = buildSession(relay, lease, null);
    let readinessLost = 0;
    session.subscribeReadinessLost(() => {
      readinessLost += 1;
    });
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.openBearers).toHaveLength(1);
      session.forceReconnect("user-retry");
      // The drop is synchronous and the redial immediate - no probe window,
      // no backoff draw. A `wake` on the same healthy session provably dials
      // nothing (see the wake suite); this MUST dial, that is the contract
      // difference.
      expect(redials.pulls()).toEqual([{ reason: "user-retry", armedMs: 0 }]);
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(readinessLost).toBeGreaterThanOrEqual(1);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 10_000);

  it("tells no stream of a backoff for the immediate redial of a ready session still on a positive rung", async ({
    signal,
    onTestFinished,
  }) => {
    let closeSession: (() => void) | null = null;
    let finishNoise: (() => Promise<void>) | null = null;
    // Registered first, so it runs before the next test however this one ends.
    onTestFinished(async () => {
      closeSession?.();
      await finishNoise?.();
    });
    finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const lease = new MutableBearerLease("token", "user-1");
    // The first two opens fail and escalate the rung; the third is admitted,
    // and the session is lost again before its stable dwell resets the rung.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const live = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      streamRegistry: cursorStreamRegistry,
    });
    closeSession = () => {
      live.close();
    };
    const stream = live.subscribe("cursor.subscribe", { cursor: null });
    if (!signalsBackoff(stream)) throw new Error("a stream tells of backoff");
    let backoffs = 0;
    stream.onBackoffEntered(() => {
      backoffs += 1;
    });
    live.start();
    await advanceNoiseUntil(() => live.isReady(), 8_000, 50);
    expect(relay.openBearers).toHaveLength(3);
    const backoffsBeforeForce = backoffs;

    live.forceReconnect("user-retry");

    // The fake clock stays where it is, so a redial that waited out any
    // backoff rung never opens and the test ends at its timeout, whose abort
    // ends this loop.
    while (relay.openBearers.length < 4) {
      signal.throwIfAborted();
      await advanceNoiseClock(0);
    }
    expect(relay.openBearers).toHaveLength(4);
    expect(backoffs).toBe(backoffsBeforeForce);
  }, 15_000);

  it("tells no stream of a backoff for the spread first redial after a drop", async () => {
    const finishNoise = beginFakeNoiseClock();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const lease = new MutableBearerLease("token", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      streamRegistry: cursorStreamRegistry,
    });
    const stream = session.subscribe("cursor.subscribe", { cursor: null });
    if (!signalsBackoff(stream)) throw new Error("a stream tells of backoff");
    let backoffs = 0;
    stream.onBackoffEntered(() => {
      backoffs += 1;
    });
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 8_000, 50);
      relay.dropCurrentConnection();
      await advanceNoiseUntil(() => relay.openBearers.length === 2, 900, 25);
      expect(backoffs).toBe(0);
    } finally {
      session.close();
      randomSpy.mockRestore();
      await finishNoise();
    }
  }, 15_000);

  it("tells no stream of a backoff for the immediate redial a failed wake probe earns a ready session still on a positive rung", async () => {
    const finishNoise = beginFakeNoiseClock();
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const lease = new MutableBearerLease("token", "user-1");
    // Two failed opens leave the rung positive when the third is admitted, and
    // the stable dwell cannot reset it before the probe fails.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      streamRegistry: cursorStreamRegistry,
    });
    const stream = session.subscribe("cursor.subscribe", { cursor: null });
    if (!signalsBackoff(stream)) throw new Error("a stream tells of backoff");
    let backoffs = 0;
    stream.onBackoffEntered(() => {
      backoffs += 1;
    });
    try {
      session.start();
      await advanceNoiseUntil(() => session.isReady(), 8_000, 50);
      expect(relay.openBearers).toHaveLength(3);
      const backoffsBeforeProbe = backoffs;
      relay.answerPings = false;

      session.wake("app-resumed", {
        timeoutMs: 250,
        immediateRedialOnFailure: true,
      });

      // The probe fails at its deadline and its redial is due at once: the
      // fourth open inside 900 ms is only reachable with the rung skipped.
      await advanceNoiseUntil(() => relay.openBearers.length === 4, 900, 25);
      expect(backoffs).toBe(backoffsBeforeProbe);
    } finally {
      session.close();
      await finishNoise();
    }
  }, 15_000);

  it("pulls a pending escalated backoff to NOW - faster than a wake's jittered collapse can", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Three failed opens escalate the armed backoff to the 4s step.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 3
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    // Pinned jitter makes the escalated rung exact, so its timer is known.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const redials = watchRedialsNow();
    const clears = vi.spyOn(globalThis, "clearTimeout");
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(3), {
        timeout: 8_000,
        interval: 50,
      });
      const rung2 = jitteredBackoffFor(
        2,
        RECONNECT_INITIAL_BACKOFF_MS,
        RECONNECT_MAX_BACKOFF_MS,
        () => 0.5,
      );
      const armed = vi.mocked(setTimeout).mock;
      await vi.waitFor(
        () => expect(armed.calls.map((call) => call[1])).toContain(rung2),
        WAIT,
      );
      const escalated =
        armed.results[armed.calls.map((call) => call[1]).lastIndexOf(rung2)]
          ?.value;
      session.forceReconnect("network-path-changed");
      // A wake's collapse draws a jittered delay; the forced redial is not a
      // draw at all. In the force's own turn the escalated wait is cancelled
      // and a 0ms one armed in its place, so the fourth open is that dial.
      expect(clears.mock.calls.map((call) => call[0])).toContain(escalated);
      expect(redials.pulls()).toEqual([
        { reason: "network-path-changed", armedMs: 0 },
      ]);
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(4), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      clears.mockRestore();
      redials.restore();
      randomSpy.mockRestore();
    }
  }, 15_000);

  it("is a no-op on a closed session - it neither throws nor dials", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.decideOpen = () => ({
      kind: "fatal",
      details: {
        code: "INCOMPATIBLE",
        reason: "manifest mismatch",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
      const dialsBefore = relay.openBearers.length;
      expect(() => session.forceReconnect("user-retry")).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(relay.openBearers).toHaveLength(dialsBefore);
      expect(session.isClosed()).toBe(true);
    } finally {
      session.close();
    }
  }, 10_000);

  it("a force during an in-flight attach is retained and spent on THAT attempt's failure", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex === 0
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      // The iOS-unfreeze ordering: the resume/network event runs while the
      // pre-suspend attach is still nominally in flight. The force can
      // neither drop (nothing attached) nor hurry it - but it must not
      // evaporate either.
      session.forceReconnect("network-path-changed");
      expect(redials.pulls()).toEqual([]);
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      // The stalled attempt fails; without the retained intent the loss
      // would wait the first rung. The retained force pulls exactly that wait
      // to zero, and the second open is that dial.
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "pending-forced-redial", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 10_000);

  it("without a force, the same stalled-attach failure waits its rung - the discriminating arm", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex === 0
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      await new Promise((resolve) => setTimeout(resolve, 250));
      // Still one open: a never-ready session's first failure arms the
      // jittered initial rung (floor 500ms), which the forced arm above
      // provably beat.
      expect(relay.openBearers).toHaveLength(1);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
    }
  }, 10_000);

  it("a force during a stalled GRANT mint is spent when that pre-dial path fails - not only the loss funnel", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // A grant provider the test releases by hand: first mint hangs until
    // released and then FAILS (the pre-dial lander that schedules its
    // reconnect directly, without ever reaching the connection-loss funnel);
    // every later mint succeeds.
    let releaseFirstMint = (): void => undefined;
    const firstMint = new Promise<void>((resolve) => {
      releaseFirstMint = resolve;
    });
    let mintIndex = 0;
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      grantProvider: async () => {
        mintIndex += 1;
        if (mintIndex === 1) {
          await firstMint;
          return {
            kind: "unavailable" as const,
            detail: "authn 503",
            context: "",
          };
        }
        return {
          kind: "ok" as const,
          grant: { grant: "grant-jws", expiresInSeconds: 300 },
        };
      },
    });
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(mintIndex).toBe(1), WAIT);
      // The demand lands while the mint is still in flight - same iOS
      // ordering as the stalled-attach case, different failure lander.
      session.forceReconnect("network-path-changed");
      releaseFirstMint();
      // The failed mint arms the first rung; the retained force must pull
      // that wait to zero from THIS lander too, and the second mint is that
      // dial's.
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "pending-forced-redial", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(mintIndex).toBe(2), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 10_000);

  it("a force during a stalled PRE-SOCKET rejection (grant provider throws) is spent on that lander too", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    let releaseFirstMint = (): void => undefined;
    const firstMint = new Promise<void>((resolve) => {
      releaseFirstMint = resolve;
    });
    let mintIndex = 0;
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      grantProvider: async () => {
        mintIndex += 1;
        if (mintIndex === 1) {
          await firstMint;
          // The awaited pre-socket path REJECTS - the `beginConnectGuarded`
          // catch lander, distinct from a structured `unavailable` result.
          throw new Error("grant fetch transport failure");
        }
        return {
          kind: "ok" as const,
          grant: { grant: "grant-jws", expiresInSeconds: 300 },
        };
      },
    });
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(mintIndex).toBe(1), WAIT);
      session.forceReconnect("network-path-changed");
      releaseFirstMint();
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "pending-forced-redial", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(mintIndex).toBe(2), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 10_000);

  it("a spent force skips ONE wait without pardoning the ladder - the next failure waits its escalated rung", async () => {
    // Deterministic jitter: with `Math.random()` pinned at 0.5, the rungs
    // are exact - rung 0 waits 750ms, rung 1 waits 1500ms - so the pardoning
    // mutation cannot hide in the random tail (an un-stubbed [500ms, 1s)
    // rung-0 draw can exceed a fixed probe window and stay green).
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    // A never-ready pair: the forced attempt and the one after it both fail,
    // so the ladder is the only thing pacing the third dial.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      session.forceReconnect("network-path-changed");
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      // The forced skip: the first failure's wait is pulled to zero, and the
      // second dial is that one.
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "pending-forced-redial", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
      // Its failure was UNFORCED, and the first failure already spent attempt
      // #1 - so the wait it arms is rung 1, exact with the jitter pinned. A
      // helper that pardoned `reconnectAttempt` when spending the force would
      // arm rung 0 instead.
      const rung = (attempt: number): number =>
        jitteredBackoffFor(
          attempt,
          RECONNECT_INITIAL_BACKOFF_MS,
          RECONNECT_MAX_BACKOFF_MS,
          () => 0.5,
        );
      await vi.waitFor(
        () => expect(redials.armedAfterPull()).toContain(rung(1)),
        WAIT,
      );
      expect(redials.armedAfterPull()).not.toContain(rung(0));
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 8_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(3);
      // The only pull was the one force's: the third dial waited its rung.
      expect(redials.pulls()).toEqual([
        { reason: "pending-forced-redial", armedMs: 0 },
      ]);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      randomSpy.mockRestore();
      redials.restore();
    }
  }, 15_000);

  it("the ready boundary retires an in-flight force even when the rung it would zero is NONZERO", async () => {
    // The discriminating order for the ready-boundary clear: the trivially
    // green version drops a rung-0 session, where a stale surviving intent
    // only zeroes a wait that was already zero. Here the reattach that gets
    // forced rides an ESCALATED ladder, reaches ready inside the survival
    // window (no forgiveness), and then drops - so a stale intent for that
    // generation would zero a deterministic 1500ms rung. Deleting the ready
    // clear turns the probe below red.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    // Two failures escalate; the third open is the forced reattach and acks.
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex < 2
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      // Let the two failures land, then stall the THIRD generation mid-open.
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), {
        timeout: 8_000,
        interval: 50,
      });
      relay.stallOpens = true;
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(3), {
        timeout: 8_000,
        interval: 50,
      });
      // Force while generation 3 is in flight with no armed timer: the
      // intent is recorded against exactly that generation.
      session.forceReconnect("network-path-changed");
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      // Generation 3 reaches ready. The ladder is NOT forgiven (survival
      // needs 30s), and the recorded force must be consumed here, unspent.
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

      // Drop inside the survival window: this loss belongs to generation 3 -
      // the very generation the stale intent (if the ready clear were
      // deleted) would match and zero.
      relay.dropCurrentConnection();
      const droppedAt = Date.now();
      // attempt=2, recovery offset 1 -> rung 1 is deterministically 1500ms.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(relay.openBearers).toHaveLength(3);
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(4), {
        timeout: 8_000,
        interval: 50,
      });
      expect(Date.now() - droppedAt).toBeGreaterThanOrEqual(1_400);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      randomSpy.mockRestore();
    }
  }, 20_000);

  it("multiple forces during one in-flight generation buy exactly one skip", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex === 0
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    const redials = watchRedialsNow();
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      session.forceReconnect("network-path-changed");
      session.forceReconnect("user-retry");
      session.forceReconnect("network-path-changed");
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      await vi.waitFor(
        () =>
          expect(redials.pulls()).toEqual([
            { reason: "pending-forced-redial", armedMs: 0 },
          ]),
        WAIT,
      );
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      // One skip, one redial - a burst of demands is not a dial storm.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(relay.openBearers).toHaveLength(2);
      expect(redials.pulls()).toEqual([
        { reason: "pending-forced-redial", armedMs: 0 },
      ]);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
      redials.restore();
    }
  }, 10_000);

  it("a force during an in-flight UNAUTHORIZED revalidation is spent on both outcome arms", async () => {
    for (const outcome of ["network-error", "rotated"] as const) {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      // First open: UNAUTHORIZED (recoverable via the revalidator); later
      // opens succeed.
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? { kind: "fatal", details: unauthorizedDetails() }
          : { kind: "ack" };
      let releaseRevalidation = (): void => undefined;
      const revalidationHeld = new Promise<void>((resolve) => {
        releaseRevalidation = resolve;
      });
      const session = buildSession(relay, lease, {
        revalidateForReconnect: async () => {
          await revalidationHeld;
          // "rotated" must present a DIFFERENT bearer than the rejected one
          // or the no-progress bound trips; rotate the lease in place.
          if (outcome === "rotated") {
            lease.rotate("token-rotated");
          }
          return outcome;
        },
      });
      const redials = watchRedialsNow();
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        // The revalidation is now in flight (the UNAUTHORIZED fatal dropped
        // the connection first). A resume/network force lands here.
        await new Promise((resolve) => setTimeout(resolve, 100));
        session.forceReconnect("network-path-changed");
        releaseRevalidation();
        // Either outcome arms its redial, and the retained force pulls that
        // wait to zero: the second open is that dial.
        await vi.waitFor(
          () =>
            expect(redials.pulls()).toEqual([
              { reason: "pending-forced-redial", armedMs: 0 },
            ]),
          WAIT,
        );
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        redials.restore();
      }
    }
  }, 20_000);
  it("a force during the handshake followed by a terminal fatal clears the intent and stays closed", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    relay.decideOpen = () => ({
      kind: "fatal",
      details: {
        code: "INCOMPATIBLE",
        reason: "manifest mismatch",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      session.forceReconnect("network-path-changed");
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
      // Terminal means every recorded demand died with the loop: no zombie
      // dial fires on the pulled-forward intent.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(relay.openBearers).toHaveLength(1);
      expect(session.isClosed()).toBe(true);
    } finally {
      session.close();
    }
  }, 10_000);

  it("reaching ready consumes an in-flight force - no later loss inherits it", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    relay.stallOpens = true;
    relay.decideOpen = (_bearer, openIndex) =>
      openIndex === 1
        ? { kind: "fatal", details: retryableDropDetails() }
        : { kind: "ack" };
    const session = buildSession(relay, lease, null);
    try {
      session.start();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
      session.forceReconnect("network-path-changed");
      relay.stallOpens = false;
      await relay.releaseStalledOpens();
      // The forced generation SUCCEEDS - the intent is satisfied and consumed.
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      // A later ordinary outage: the drop redials immediately (recovery
      // rung), that redial fails, and the NEXT wait must be the ladder's -
      // a stale surviving intent would zero it.
      relay.dropCurrentConnection();
      await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
      const failedAt = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(relay.openBearers).toHaveLength(2);
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 8_000,
        interval: 50,
      });
      expect(relay.openBearers).toHaveLength(3);
      expect(Date.now() - failedAt).toBeGreaterThanOrEqual(250);
      expect(relay.errors).toEqual([]);
    } finally {
      session.close();
    }
  }, 15_000);

  it("reports a forced drop as indeterminate, never as a host refusal", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("valid-token", "user-1");
    const recorder = new RecordingEvidence();
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      evidence: recorder,
    });
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      const refusalsBefore = recorder.callsNamed("reportDialRefusal").length;

      session.forceReconnect("user-retry");
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      expect(relay.openBearers).toHaveLength(2);

      // The teardown was OUR decision, not host evidence: it must land as
      // indeterminate and must not advance the confirmed-death streak. The
      // provenance mutation (client-initiated -> host-transport-plane) turns
      // exactly this assertion red.
      expect(
        recorder.callsNamed("reportDialIndeterminate").length,
      ).toBeGreaterThan(0);
      expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(
        refusalsBefore,
      );
    } finally {
      session.close();
    }
  }, 10_000);
});

describe("RemoteSession openAck without optionalRpc", () => {
  // The registry is module-level, so a sibling suite's successful handshake
  // would otherwise leave this host's entry populated.
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  it(
    "refuses a manifest missing the required optionalRpc rather than half-reading it",
    async () => {
      const relay = new FakeRelayHost();
      // The pre-split frame shape. `sessionManifestsSchema` requires
      // `optionalRpc`, so this is rejected at parse - it never reaches the
      // floor compat check, and the merged legacy set is never mistaken for a
      // floor. The session stays un-ready and retries rather than proceeding
      // on a manifest it did not understand.
      relay.sendOptionalRpc = false;
      const lease = new MutableBearerLease("token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(session.isReady()).toBe(false);
        expect(getNegotiatedHostMethods("host-1")).toBeNull();
        expect(session.isClosed()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("local multiplexed RemoteSession transport", () => {
  interface AdmissionFixture {
    onLocalEarlyExit?: (fields: LocalCarrierExit) => void;
    readonly admission: LocalStreamAdmission;
    readonly credentialStates: Array<{
      readonly hostId: string;
      readonly state: string;
      readonly invited: boolean;
    }>;
    readonly hosts: ReleasedHostMemory;
    readonly refusals: FatalErrorDetails[];
    readonly signIn: MutableBearerLease;
    readonly state: {
      currentUserId: string;
      endpointUrl: string;
      rowAllowsSignIn: boolean;
      isCurrent: boolean;
    };
    readonly admissions: () => number;
  }

  type AdmissionPrepareOpen = LocalSessionOptions<
    VersionedRpcRegistry,
    typeof cursorStreamRegistry
  >["prepareOpen"];

  type LocalProtocolSessionOptionsInput = Omit<
    LocalSessionOptions<VersionedRpcRegistry, typeof cursorStreamRegistry>,
    "onNegotiatedMethods" | "servedStreamMajors" | "unaryResponseMs"
  >;

  function createProtocolLocalSession<
    StreamRegistry extends VersionedStreamRpcRegistry,
  >(
    options: Omit<
      LocalSessionOptions<VersionedRpcRegistry, StreamRegistry>,
      "onNegotiatedMethods" | "servedStreamMajors" | "unaryResponseMs"
    >,
  ): ProtocolRemoteSession<VersionedRpcRegistry, StreamRegistry> {
    return new ProtocolRemoteSession({
      ...options,
      onNegotiatedMethods: null,
      servedStreamMajors: SERVES_EVERY_INSTALLED_MAJOR,
      unaryResponseMs: UNARY_RESPONSE_TIMEOUT_MS,
    });
  }

  function createAdmissionFixture(): AdmissionFixture {
    const state = {
      currentUserId: "user-1",
      endpointUrl: "wss://localhost:43127/stream",
      rowAllowsSignIn: true,
      isCurrent: true,
    };
    const hosts = createReleasedHostMemory();
    hosts.observeInstance("host-1", "process-one");
    const signIn = new MutableBearerLease(
      "person-sign-in",
      state.currentUserId,
    );
    const credentialStates: Array<{
      readonly hostId: string;
      readonly state: string;
      readonly invited: boolean;
    }> = [];
    const refusals: FatalErrorDetails[] = [];
    let admissions = 0;
    const admission = new LocalStreamAdmission({
      hostId: "host-1",
      userId: "user-1",
      endpoint: () => ({
        hostId: "host-1",
        websocketUrl: state.endpointUrl,
      }),
      bearer: () => null,
      currentUserId: () => state.currentUserId,
      released: {
        signIn: () => signIn,
        mayPresentSignIn: () => state.rowAllowsSignIn,
        recovery: null,
        hostTokenUnobtainable: (hostId) => hostId === "host-1",
        ownerSignInEligible: (hostId) => hostId === "host-1",
        heldTokenRefused: () => false,
        forgetHeldRefusal: () => undefined,
        hosts,
        ownerInvitation: {
          onCredentialState: (hostId, credentialState, invitedOwner) => {
            credentialStates.push({
              hostId,
              state: credentialState,
              invited: invitedOwner !== null,
            });
          },
        },
      },
      auth: null,
      allowAdmittedRecovery: true,
      door: {
        admitted: () => {
          admissions += 1;
          return () => {
            admissions -= 1;
          };
        },
        refused: (details) => refusals.push(details),
      },
      isCurrent: () => state.isCurrent,
    });
    return {
      admission,
      credentialStates,
      hosts,
      refusals,
      signIn,
      state,
      admissions: () => admissions,
    };
  }

  function createAdmissionSession(
    fixture: AdmissionFixture,
    relay: FakeRelayHost,
    lease: MutableBearerLease,
    webSocketFactory: IStreamWebSocketFactory,
    prepareOpen: AdmissionPrepareOpen,
  ): ProtocolRemoteSession<VersionedRpcRegistry, typeof cursorStreamRegistry> {
    return createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => fixture.state.endpointUrl,
      auth: fixture.admission.auth,
      evidence: null,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory,
      prepareOpen,
      onLegacyRequired: () => undefined,
      onHostCredentialState: (state) =>
        fixture.admission.noteCredentialState(state),
      ...(fixture.onLocalEarlyExit === undefined
        ? {}
        : { onLocalEarlyExit: fixture.onLocalEarlyExit }),
    });
  }

  function createAdmissionSocketFactory(
    onOpen: (
      socket: FakeSocket,
      open: { readonly manifest: unknown; readonly token: string },
      socketIndex: number,
    ) => void,
    onMuxMessage: (
      socket: FakeSocket,
      message: ReassembledMessage,
      socketIndex: number,
    ) => void,
    onSocketClosed: (socketIndex: number) => void,
  ): IStreamWebSocketFactory {
    let nextSocketIndex = 0;
    return {
      create: () => {
        const socketIndex = nextSocketIndex++;
        const reassembler = new ChunkReassembler(undefined);
        let hostControlSeq = 0;
        const socket = new FakeSocket(
          (data) => {
            if (typeof data === "string") {
              const open = JSON.parse(data) as {
                readonly manifest: unknown;
                readonly token: string;
              };
              onOpen(socket, open, socketIndex);
              return;
            }
            const message = reassembler.accept(decodeMuxFrame(data));
            if (message === null) return;
            if (message.type === MuxFrameType.LOCAL_PING) {
              const pong = encodeMuxFrame({
                type: MuxFrameType.LOCAL_PONG,
                streamId: SESSION_CONTROL_STREAM_ID,
                seq: hostControlSeq,
                qos: QosClass.INTERACTIVE,
                chunked: false,
                chunkFirst: false,
                chunkLast: false,
                compressed: false,
                json: null,
                binary: encodeMuxMessageBody(null, null),
              });
              hostControlSeq += 1;
              queueMicrotask(() =>
                socket.onmessage?.({ type: "binary", data: pong }),
              );
            }
            onMuxMessage(socket, message, socketIndex);
          },
          () => onSocketClosed(socketIndex),
        );
        queueMicrotask(() => socket.onopen?.({ type: "open" }));
        return socket;
      },
    };
  }

  it.each([
    "transport",
    "withdrawn",
    "withdrawn-and-closed",
    "forced",
    "ready",
  ] as const)(
    "reports the scheduled delay only for local carrier exits before readiness (%s)",
    async (stage) => {
      const fixture = createAdmissionFixture();
      const reports: LocalCarrierExit[] = [];
      let closeObservedAtReport = false;
      let liveDelaysAtReport: number[] = [];
      const timerSpy = vi.spyOn(globalThis, "setTimeout");
      const clearSpy = vi.spyOn(globalThis, "clearTimeout");
      fixture.onLocalEarlyExit = (fields) => {
        reports.push(fields);
        closeObservedAtReport = closeResolved;
        liveDelaysAtReport = timerSpy.mock.results.flatMap((result, index) => {
          if (
            result.type !== "return" ||
            clearSpy.mock.calls.some(([handle]) => handle === result.value)
          )
            return [];
          const delay = timerSpy.mock.calls[index]?.[1];
          return typeof delay === "number" ? [delay] : [];
        });
      };
      let closeResolved = false;
      const closed = Promise.withResolvers<void>();
      const opened = Promise.withResolvers<{
        readonly socket: FakeSocket;
        readonly manifest: unknown;
      }>();
      const readySubscribe = Promise.withResolvers<void>();
      const factory = createAdmissionSocketFactory(
        (socket, open) => {
          opened.resolve({ socket, manifest: open.manifest });
        },
        (_socket, message) => {
          if (message.type === MuxFrameType.SUBSCRIBE) readySubscribe.resolve();
        },
        () => {
          closeResolved = true;
          closed.resolve();
        },
      );
      const session = createAdmissionSession(
        fixture,
        new FakeRelayHost(),
        new MutableBearerLease("relay-credential", "user-1"),
        factory,
        (manifest, identity, cloudAuthorized, dialedUrl, stillCurrent) =>
          fixture.admission.prepareOpen(
            manifest,
            identity,
            cloudAuthorized,
            dialedUrl,
            stillCurrent,
          ),
      );
      const stream = new RemoteStreamClient(session).subscribe(
        "cursor.subscribe",
        { cursor: null },
      );
      try {
        if (stage === "withdrawn-and-closed") {
          if (!signalsBackoff(stream))
            throw new Error("missing backoff signal");
          stream.onBackoffEntered(() => session.close());
        }
        session.start();
        const { socket, manifest } = await opened.promise;
        if (stage === "ready") {
          socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              kind: "openAck",
              manifest,
              capabilities: [STREAM_CAPABILITY_MUX_V1],
            }),
          });
          await readySubscribe.promise;
          expect(session.isReady()).toBe(true);
        }
        if (stage === "withdrawn" || stage === "withdrawn-and-closed") {
          session.withdrawUnadmittedLeg();
          await closed.promise;
        } else if (stage === "forced") {
          session.forceReconnect("test force during open");
          socket.onclose?.({
            code: 1006,
            reason: "transport ended during forced open",
            wasClean: false,
          });
        } else {
          socket.onclose?.({
            code: 1006,
            reason: "transport ended",
            wasClean: false,
          });
        }
      } finally {
        clearSpy.mockRestore();
        timerSpy.mockRestore();
        stream.close();
        session.close();
      }
      if (stage === "ready") {
        expect(reports).toEqual([]);
        return;
      }
      if (stage === "withdrawn-and-closed") {
        expect(reports).toEqual([
          {
            attempt: 1,
            closeClass: "withdrawn",
            rung: 1,
            delayMs: 0,
            resumeTried: false,
          },
        ]);
        return;
      }
      expect(reports).toHaveLength(1);
      const [report] = reports;
      expect(report).toEqual({
        attempt: 1,
        closeClass: stage === "forced" ? "transport" : stage,
        rung: 1,
        delayMs:
          stage === "withdrawn"
            ? 1_000
            : stage === "forced"
              ? 0
              : report.delayMs,
        resumeTried: false,
      });
      if (stage === "withdrawn") {
        expect(closeObservedAtReport).toBe(true);
        expect(liveDelaysAtReport).toContain(1_000);
      } else if (stage === "forced") {
        expect(report.delayMs).toBe(0);
        expect(liveDelaysAtReport).toContain(0);
      } else {
        expect(report.delayMs).toBeGreaterThan(0);
        expect(liveDelaysAtReport).toContain(report.delayMs);
      }
    },
  );

  it.each(["closed", "terminal"] as const)(
    "reports %s once after closing, even if the observer closes again",
    async (reason) => {
      const fixture = createAdmissionFixture();
      const reports: LocalCarrierExit[] = [];
      const closedAtReport: boolean[] = [];
      fixture.onLocalEarlyExit = (fields) => {
        reports.push(fields);
        closedAtReport.push(
          session.isClosed() &&
            (reason === "closed" ||
              session.terminalFatal()?.code === "FORBIDDEN"),
        );
        if (reports.length === 1) session.close();
      };
      const opened = Promise.withResolvers<FakeSocket>();
      const factory = createAdmissionSocketFactory(
        (socket) => opened.resolve(socket),
        () => undefined,
        () => undefined,
      );
      const session = createAdmissionSession(
        fixture,
        new FakeRelayHost(),
        new MutableBearerLease("relay-credential", "user-1"),
        factory,
        (manifest, identity, cloudAuthorized, dialedUrl, stillCurrent) =>
          fixture.admission.prepareOpen(
            manifest,
            identity,
            cloudAuthorized,
            dialedUrl,
            stillCurrent,
          ),
      );
      try {
        session.start();
        const socket = await opened.promise;
        if (reason === "closed") session.close();
        else
          socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              kind: "fatalError",
              details: {
                code: "FORBIDDEN",
                reason: "not allowed",
                retryable: false,
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            }),
          });
        expect(reports).toEqual([
          {
            attempt: 1,
            closeClass: reason,
            rung: 0,
            delayMs: 0,
            resumeTried: false,
          },
        ]);
        expect(closedAtReport).toEqual([true]);
      } finally {
        session.close();
      }
    },
  );

  it("keeps the invited sign-in fingerprint after its token-expired refusal", async () => {
    const fixture = createAdmissionFixture();
    const manifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const prepare = () =>
      fixture.admission.prepareOpen(
        manifest,
        {
          ...TEST_CLIENT_IDENTITY,
          appVersion: TEST_CLIENT_IDENTITY.appVersion ?? undefined,
        },
        false,
        fixture.state.endpointUrl,
        () => true,
      );
    const probe = await prepare();
    if (probe === null) throw new Error("local probe was not prepared");
    expect(probe.frame.token).toBe(NO_HOST_TOKEN_PROBE);
    expect(
      probe.recoverFatal({
        code: "UNAUTHORIZED",
        reason: "The host invited its owner to sign in",
        doorReason: "owner_sign_in",
        retryable: false,
        incompatibleMethods: null,
        upgradeGuidance: null,
      }),
    ).toBe("immediate");

    const invited = await prepare();
    if (invited === null) throw new Error("invited sign-in was not prepared");
    expect(invited.frame.token).toBe("person-sign-in");
    invited.onWritten();
    expect(fixture.admission.auth.currentFingerprint()).toBe("person-sign-in");

    expect(
      invited.recoverFatal({
        code: "UNAUTHORIZED",
        reason: "The invited sign-in expired",
        doorReason: "token_expired",
        retryable: false,
        incompatibleMethods: null,
        upgradeGuidance: null,
      }),
    ).toBe("none");
    expect(fixture.admission.auth.currentFingerprint()).toBe("person-sign-in");
  });

  it("withholds OPEN when owner identity changes during credential preparation", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const openPreparationStarted = Promise.withResolvers<void>();
    const writeGateChecked = Promise.withResolvers<void>();
    type PreparedLocalOpen = LocalPreparedStreamOpen | null;
    const finishPreparation = Promise.withResolvers<PreparedLocalOpen>();
    const sent: Array<string | Uint8Array> = [];
    let socketCreations = 0;
    let endpoint = "wss://localhost:43127/stream";
    let accountEpoch = 1;
    let hostInstance = "host-instance-one";
    let preparedDialedUrl = "";

    const session = createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => endpoint,
      auth: {
        missingOpenAuthCause: "missing-local-host-token",
        readOpenAuth: () => ({
          bearer: "local-host-token",
          fingerprint: "local-host-token",
        }),
        readCredentialUpdateBearer: () => "local-host-token",
        currentFingerprint: () => "local-host-token",
        revalidateForReconnect: null,
      },
      evidence: null,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: {
        create: () => {
          socketCreations += 1;
          const created = new FakeSocket(
            (data) => sent.push(data),
            () => undefined,
          );
          queueMicrotask(() => created.onopen?.({ type: "open" }));
          return created;
        },
      },
      prepareOpen: async (manifest, _identity, _cloudAuthorized, dialedUrl) => {
        preparedDialedUrl = dialedUrl;
        openPreparationStarted.resolve();
        const prepared = await finishPreparation.promise;
        return prepared === null
          ? null
          : {
              frame: { ...prepared.frame, manifest },
              mayWrite: () => {
                const allowed = prepared.mayWrite();
                writeGateChecked.resolve();
                return allowed;
              },
              mayContinue: () => true,
              mayWriteCredential: () => true,
              onWritten: () => undefined,
              onAcknowledged: () => undefined,
              onEnded: () => undefined,
              recoverFatal: () => "none",
            };
      },
      onLegacyRequired: () => undefined,
      onHostCredentialState: () => undefined,
    });
    const consumer = new RemoteStreamClient(session);
    const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

    try {
      session.start();
      await openPreparationStarted.promise;
      expect(socketCreations).toBe(0);
      endpoint = "wss://localhost:43128/stream";
      accountEpoch = 2;
      hostInstance = "host-instance-two";
      finishPreparation.resolve({
        frame: {
          kind: "open",
          token: "stale-local-host-token",
          manifest: {},
          clientIdentity: {
            ...TEST_CLIENT_IDENTITY,
            appVersion: TEST_CLIENT_IDENTITY.appVersion ?? undefined,
          },
        },
        mayWrite: () =>
          endpoint === preparedDialedUrl &&
          accountEpoch === 1 &&
          hostInstance === "host-instance-one",
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      });

      await writeGateChecked.promise;
      expect(socketCreations).toBe(0);
      expect(sent).toEqual([]);
      expect(preparedDialedUrl).toBe("wss://localhost:43127/stream");
    } finally {
      stream.close();
      session.close();
    }
  });

  it.each(["legacy-openAck", "binary-before-openAck"] as const)(
    "falls back before any consumer subscription reaches the socket (%s)",
    async (switchFailure) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", "user-1");
      const sent: Array<string | Uint8Array> = [];
      let legacyRequiredCount = 0;
      let resolveLegacyRequired: () => void = () => undefined;
      const legacyRequired = new Promise<void>((resolve) => {
        resolveLegacyRequired = resolve;
      });

      const session = createProtocolLocalSession({
        ...buildSessionOptions(relay, lease, null),
        localUrl: () => "wss://localhost:43127/stream",
        auth: {
          missingOpenAuthCause: "missing-local-host-token",
          readOpenAuth: () => ({
            bearer: "local-host-token",
            fingerprint: "local-host-token",
          }),
          readCredentialUpdateBearer: () => "local-host-token",
          currentFingerprint: () => "local-host-token",
          revalidateForReconnect: null,
        },
        evidence: null,
        streamRegistry: cursorStreamRegistry,
        webSocketFactory: {
          create: () => {
            const created = new FakeSocket(
              (data) => {
                sent.push(data);
                if (typeof data === "string") {
                  const open = JSON.parse(data) as {
                    readonly manifest: unknown;
                  };
                  if (switchFailure === "binary-before-openAck") {
                    queueMicrotask(() =>
                      created.onmessage?.({
                        type: "binary",
                        data: new Uint8Array([1]),
                      }),
                    );
                  } else {
                    queueMicrotask(() =>
                      created.onmessage?.({
                        type: "text",
                        data: JSON.stringify({
                          kind: "openAck",
                          manifest: open.manifest,
                          capabilities: [],
                        }),
                      }),
                    );
                  }
                }
              },
              () => undefined,
            );
            queueMicrotask(() => created.onopen?.({ type: "open" }));
            return created;
          },
        },
        prepareOpen: async (manifest, identity) => ({
          frame: {
            kind: "open",
            token: "local-host-token",
            manifest,
            clientIdentity: identity,
            capabilities: [
              CLIENT_CAPABILITY_FINAL_STOP,
              CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1,
              CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1,
            ],
          },
          mayWrite: () => true,
          mayContinue: () => true,
          mayWriteCredential: () => true,
          onWritten: () => undefined,
          onAcknowledged: () => undefined,
          onEnded: () => undefined,
          recoverFatal: () => "none",
        }),
        onLegacyRequired: () => {
          legacyRequiredCount += 1;
          resolveLegacyRequired();
        },
        onHostCredentialState: () => undefined,
      });
      const consumer = new RemoteStreamClient(session);
      const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

      try {
        session.start();
        await legacyRequired;
        expect(legacyRequiredCount).toBe(1);
        expect(sent).toHaveLength(1);
        expect(typeof sent[0]).toBe("string");
        expect(session.isClosed()).toBe(true);
      } finally {
        stream.close();
        session.close();
      }
    },
  );

  it("immediately redials an invited owner and balances admission on write, ACK, or end", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const lifecycle: string[] = [];
    const recoveredFatals: string[] = [];
    const socketUrls: string[] = [];
    const firstAttemptEnded = Promise.withResolvers<void>();
    const subscriptionSent = Promise.withResolvers<void>();
    let openCount = 0;
    let attemptCount = 0;
    let legacyRequiredCount = 0;

    const session = createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => "wss://localhost:43127/stream",
      auth: {
        missingOpenAuthCause: "missing-local-host-token",
        readOpenAuth: () => ({
          bearer: "local-host-token",
          fingerprint: "local-host-token",
        }),
        readCredentialUpdateBearer: () => "local-host-token",
        currentFingerprint: () => "local-host-token",
        revalidateForReconnect: null,
      },
      evidence: null,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: {
        create: (url) => {
          socketUrls.push(url);
          const reassembler = new ChunkReassembler(undefined);
          let hostControlSeq = 0;
          const created = new FakeSocket(
            (data) => {
              if (typeof data === "string") {
                openCount += 1;
                const open = JSON.parse(data) as { readonly manifest: unknown };
                const response =
                  openCount === 1
                    ? {
                        kind: "fatalError",
                        details: {
                          code: "UNAUTHORIZED",
                          reason: "Invitation is still being registered",
                          incompatibleMethods: null,
                          upgradeGuidance: null,
                        },
                      }
                    : {
                        kind: "openAck",
                        manifest: open.manifest,
                        capabilities: [STREAM_CAPABILITY_MUX_V1],
                        hostCredentialState: null,
                      };
                queueMicrotask(() =>
                  created.onmessage?.({
                    type: "text",
                    data: JSON.stringify(response),
                  }),
                );
                return;
              }
              const message = reassembler.accept(decodeMuxFrame(data));
              if (message === null) return;
              if (message.type === MuxFrameType.LOCAL_PING) {
                const pong = encodeMuxFrame({
                  type: MuxFrameType.LOCAL_PONG,
                  streamId: SESSION_CONTROL_STREAM_ID,
                  seq: hostControlSeq,
                  qos: QosClass.INTERACTIVE,
                  chunked: false,
                  chunkFirst: false,
                  chunkLast: false,
                  compressed: false,
                  json: null,
                  binary: encodeMuxMessageBody(null, null),
                });
                hostControlSeq += 1;
                queueMicrotask(() =>
                  created.onmessage?.({ type: "binary", data: pong }),
                );
              }
              if (message.type === MuxFrameType.SUBSCRIBE)
                subscriptionSent.resolve();
            },
            () => undefined,
          );
          queueMicrotask(() => created.onopen?.({ type: "open" }));
          return created;
        },
      },
      prepareOpen: async (manifest, identity) => {
        attemptCount += 1;
        const attempt = attemptCount;
        return {
          frame: {
            kind: "open",
            token: "local-host-token",
            manifest,
            clientIdentity: identity,
          },
          mayWrite: () => true,
          mayContinue: () => true,
          mayWriteCredential: () => true,
          onWritten: () => lifecycle.push(`written-${attempt}`),
          onAcknowledged: () => lifecycle.push(`acknowledged-${attempt}`),
          onEnded: () => {
            lifecycle.push(`ended-${attempt}`);
            if (attempt === 1) firstAttemptEnded.resolve();
          },
          recoverFatal: (details) => {
            recoveredFatals.push(details.code);
            return attempt === 1 ? "immediate" : "none";
          },
        };
      },
      onLegacyRequired: () => {
        legacyRequiredCount += 1;
      },
      onHostCredentialState: () => undefined,
    });
    const consumer = new RemoteStreamClient(session);
    const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

    try {
      session.start();
      await firstAttemptEnded.promise;
      await subscriptionSent.promise;
      expect(session.isReady()).toBe(true);
      expect(openCount).toBe(2);
      expect(socketUrls).toHaveLength(2);
      expect(recoveredFatals).toEqual(["UNAUTHORIZED"]);
      expect(legacyRequiredCount).toBe(0);
      expect(lifecycle).toEqual([
        "written-1",
        "ended-1",
        "written-2",
        "acknowledged-2",
      ]);
    } finally {
      stream.close();
      session.close();
    }
    expect(lifecycle).toContain("ended-2");
  });

  it("uses LocalStreamAdmission for an owner invitation through the real local session", async () => {
    const fixture = createAdmissionFixture();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("relay-credential", "user-1");
    const secondOpenSent = Promise.withResolvers<{
      readonly socket: FakeSocket;
      readonly open: { readonly manifest: unknown; readonly token: string };
    }>();
    const subscriptionSent = Promise.withResolvers<void>();
    const opens: Array<{ readonly token: string }> = [];
    const webSocketFactory = createAdmissionSocketFactory(
      (socket, open, socketIndex) => {
        opens.push({ token: open.token });
        if (socketIndex === 0) {
          queueMicrotask(() =>
            socket.onmessage?.({
              type: "text",
              data: JSON.stringify({
                kind: "fatalError",
                details: {
                  code: "UNAUTHORIZED",
                  reason: "The host invited its owner to sign in",
                  doorReason: "owner_sign_in",
                  retryable: false,
                  incompatibleMethods: null,
                  upgradeGuidance: null,
                },
              }),
            }),
          );
          return;
        }
        secondOpenSent.resolve({ socket, open });
      },
      (_socket, message) => {
        if (message.type === MuxFrameType.SUBSCRIBE) subscriptionSent.resolve();
      },
      () => undefined,
    );
    const session = createAdmissionSession(
      fixture,
      relay,
      lease,
      webSocketFactory,
      (manifest, identity, cloudAuthorized, dialedUrl, stillCurrent) =>
        fixture.admission.prepareOpen(
          manifest,
          identity,
          cloudAuthorized,
          dialedUrl,
          stillCurrent,
        ),
    );
    const consumer = new RemoteStreamClient(session);
    const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

    try {
      session.start();
      const invitedOpen = await secondOpenSent.promise;
      expect(opens.map(({ token }) => token)).toEqual([
        NO_HOST_TOKEN_PROBE,
        "person-sign-in",
      ]);
      expect(fixture.hosts.invitedSignInPending("host-1")).toBe(true);
      expect(fixture.refusals).toEqual([]);

      invitedOpen.socket.onmessage?.({
        type: "text",
        data: JSON.stringify({
          kind: "openAck",
          manifest: invitedOpen.open.manifest,
          hostInstanceId: "process-one",
          capabilities: [
            STREAM_CAPABILITY_MUX_V1,
            SESSION_CAPABILITY_CREDENTIAL_UPDATE,
          ],
          hostCredentialState: "active",
        }),
      });
      await subscriptionSent.promise;

      expect(session.isReady()).toBe(true);
      expect(fixture.credentialStates).toEqual([
        { hostId: "host-1", state: "active", invited: true },
      ]);
      expect(fixture.hosts.invitedSignInPending("host-1")).toBe(false);
      expect(fixture.refusals).toEqual([]);
      expect(fixture.admissions()).toBe(1);
    } finally {
      stream.close();
      session.close();
    }
    expect(fixture.admissions()).toBe(0);
  });

  it.each(["account", "host-instance", "row"] as const)(
    "withdraws an invited OPEN when its live %s fence changes while prepared",
    async (fence) => {
      const fixture = createAdmissionFixture();
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("relay-credential", "user-1");
      const secondOpenPrepared = Promise.withResolvers<void>();
      const releaseSecondOpen = Promise.withResolvers<void>();
      const writeGuardChecked = Promise.withResolvers<void>();
      const opens: string[] = [];
      let prepareCount = 0;
      const webSocketFactory = createAdmissionSocketFactory(
        (socket, open, socketIndex) => {
          opens.push(open.token);
          if (socketIndex === 0) {
            queueMicrotask(() =>
              socket.onmessage?.({
                type: "text",
                data: JSON.stringify({
                  kind: "fatalError",
                  details: {
                    code: "UNAUTHORIZED",
                    reason: "The host invited its owner to sign in",
                    doorReason: "owner_sign_in",
                    retryable: false,
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                  },
                }),
              }),
            );
          }
        },
        () => undefined,
        () => undefined,
      );
      const session = createAdmissionSession(
        fixture,
        relay,
        lease,
        webSocketFactory,
        async (
          manifest,
          identity,
          cloudAuthorized,
          dialedUrl,
          stillCurrent,
        ) => {
          const prepared = await fixture.admission.prepareOpen(
            manifest,
            identity,
            cloudAuthorized,
            dialedUrl,
            stillCurrent,
          );
          prepareCount += 1;
          if (prepared === null || prepareCount !== 2) return prepared;
          secondOpenPrepared.resolve();
          await releaseSecondOpen.promise;
          return {
            ...prepared,
            mayWrite: () => {
              writeGuardChecked.resolve();
              return prepared.mayWrite();
            },
          };
        },
      );
      const consumer = new RemoteStreamClient(session);
      const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

      try {
        session.start();
        await secondOpenPrepared.promise;
        expect(opens).toEqual([NO_HOST_TOKEN_PROBE]);
        if (fence === "account") fixture.state.currentUserId = "user-2";
        if (fence === "host-instance")
          fixture.hosts.observeInstance("host-1", "process-two");
        if (fence === "row") fixture.state.rowAllowsSignIn = false;
        releaseSecondOpen.resolve();
        await writeGuardChecked.promise;

        expect(opens).toEqual([NO_HOST_TOKEN_PROBE]);
        expect(fixture.refusals).toEqual([]);
      } finally {
        releaseSecondOpen.resolve();
        stream.close();
        session.close();
      }
    },
  );

  it.each(["account", "host-instance", "row"] as const)(
    "withholds a queued invited credential update when its live %s fence changes",
    async (fence) => {
      const fixture = createAdmissionFixture();
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("relay-credential", "user-1");
      const secondOpenSent = Promise.withResolvers<{
        readonly socket: FakeSocket;
        readonly open: { readonly manifest: unknown; readonly token: string };
      }>();
      const subscriptionSent = Promise.withResolvers<void>();
      const socketClosed = Promise.withResolvers<void>();
      const clientFrames: ReassembledMessage[] = [];
      const openTokens: string[] = [];
      const webSocketFactory = createAdmissionSocketFactory(
        (socket, open, socketIndex) => {
          openTokens.push(open.token);
          if (socketIndex === 0) {
            queueMicrotask(() =>
              socket.onmessage?.({
                type: "text",
                data: JSON.stringify({
                  kind: "fatalError",
                  details: {
                    code: "UNAUTHORIZED",
                    reason: "The host invited its owner to sign in",
                    doorReason: "owner_sign_in",
                    retryable: false,
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                  },
                }),
              }),
            );
            return;
          }
          if (socketIndex === 1) secondOpenSent.resolve({ socket, open });
        },
        (_socket, message) => {
          clientFrames.push(message);
          if (message.type === MuxFrameType.SUBSCRIBE)
            subscriptionSent.resolve();
        },
        (socketIndex) => {
          if (socketIndex === 1) socketClosed.resolve();
        },
      );
      const session = createAdmissionSession(
        fixture,
        relay,
        lease,
        webSocketFactory,
        (manifest, identity, cloudAuthorized, dialedUrl, stillCurrent) =>
          fixture.admission.prepareOpen(
            manifest,
            identity,
            cloudAuthorized,
            dialedUrl,
            stillCurrent,
          ),
      );
      const consumer = new RemoteStreamClient(session);
      const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

      try {
        session.start();
        const invitedOpen = await secondOpenSent.promise;
        expect(openTokens).toEqual([NO_HOST_TOKEN_PROBE, "person-sign-in"]);
        invitedOpen.socket.onmessage?.({
          type: "text",
          data: JSON.stringify({
            kind: "openAck",
            manifest: invitedOpen.open.manifest,
            hostInstanceId: "process-one",
            capabilities: [
              STREAM_CAPABILITY_MUX_V1,
              SESSION_CAPABILITY_CREDENTIAL_UPDATE,
            ],
            hostCredentialState: "active",
          }),
        });
        await subscriptionSent.promise;

        fixture.signIn.rotate("person-sign-in-rotated");
        session.notifyBearerRotated();
        if (fence === "account") fixture.state.currentUserId = "user-2";
        if (fence === "host-instance")
          fixture.hosts.observeInstance("host-1", "process-two");
        if (fence === "row") fixture.state.rowAllowsSignIn = false;
        await socketClosed.promise;

        expect(
          clientFrames.some(
            (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
          ),
        ).toBe(false);
        expect(fixture.refusals).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
  );

  async function checkCredentialUpdates(early: boolean): Promise<void> {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const reassembler = new ChunkReassembler(undefined);
    const clientFrames: ReassembledMessage[] = [];
    const subscriptionSent = Promise.withResolvers<void>();
    const credentialStateSeen = Promise.withResolvers<void>();
    let pendingCredential = true;
    const states: string[] = [];
    const signIns: string[] = [];
    const changesSeen = Promise.withResolvers<void>();
    const sockets: FakeSocket[] = [];
    const tell = (socket: FakeSocket, state: string, seq: number) => {
      socket.onmessage?.({
        type: "binary",
        data: encodeMuxFrame({
          type: MuxFrameType.HOST_CREDENTIAL_STATE,
          streamId: SESSION_CONTROL_STREAM_ID,
          seq,
          qos: QosClass.INTERACTIVE,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody({ state }, null),
        }),
      });
    };
    const session = createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => "wss://localhost:43127/stream",
      auth: {
        missingOpenAuthCause: "missing-local-host-token",
        readOpenAuth: () => ({
          bearer: "local-host-token",
          fingerprint: "local-host-token",
        }),
        readCredentialUpdateBearer: () => "local-host-token",
        currentFingerprint: () => "local-host-token",
        revalidateForReconnect: null,
      },
      evidence: null,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: {
        create: () => {
          const created = new FakeSocket(
            (data) => {
              if (typeof data === "string") {
                sockets.push(created);
                const open = JSON.parse(data) as {
                  readonly manifest: unknown;
                };
                queueMicrotask(() =>
                  created.onmessage?.({
                    type: "text",
                    data: JSON.stringify({
                      kind: "openAck",
                      manifest: open.manifest,
                      capabilities: [STREAM_CAPABILITY_MUX_V1],
                      hostCredentialState: "team-unavailable",
                    }),
                  }),
                );
                return;
              }
              const frame = reassembler.accept(decodeMuxFrame(data));
              if (frame === null) return;
              clientFrames.push(frame);
              if (frame.type === MuxFrameType.LOCAL_PING) {
                if (early) {
                  queueMicrotask(() => tell(created, "needs-reauth", 0));
                  queueMicrotask(() => tell(created, "missing", 1));
                }
                queueMicrotask(() =>
                  created.onmessage?.({
                    type: "binary",
                    data: encodeMuxFrame({
                      type: MuxFrameType.LOCAL_PONG,
                      streamId: SESSION_CONTROL_STREAM_ID,
                      seq: early ? 2 : 0,
                      qos: QosClass.INTERACTIVE,
                      chunked: false,
                      chunkFirst: false,
                      chunkLast: false,
                      compressed: false,
                      json: null,
                      binary: encodeMuxMessageBody(null, null),
                    }),
                  }),
                );
              }
              if (frame.type === MuxFrameType.SUBSCRIBE)
                subscriptionSent.resolve();
            },
            () => undefined,
          );
          queueMicrotask(() => created.onopen?.({ type: "open" }));
          return created;
        },
      },
      prepareOpen: async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
      onLegacyRequired: () =>
        credentialStateSeen.reject(new Error("unexpected legacy fallback")),
      onHostCredentialState: (state, canProvision, _sessionId, signInState) => {
        signIns.push(signInState ?? state);
        states.push(`${state}:${String(canProvision)}`);
        if (state === "active") changesSeen.resolve();
        pendingCredential = false;
        credentialStateSeen.resolve();
      },
    });
    const consumer = new RemoteStreamClient(session);
    const stream = consumer.subscribe("cursor.subscribe", { cursor: null });

    try {
      session.start();
      await credentialStateSeen.promise;
      await subscriptionSent.promise;
      expect(pendingCredential).toBe(false);
      expect(states.splice(0)).toEqual([
        early ? "missing:false" : "team-unavailable:false",
      ]);
      expect(signIns).toEqual([early ? "needs-reauth" : "team-unavailable"]);
      for (const [index, state] of ["needs-reauth", "active"].entries())
        tell(sockets[0], state, index + 3);
      await changesSeen.promise;
      expect(states).toEqual(["needs-reauth:false", "active:false"]);
      expect(
        await session.pushHostCredentialProvision(
          {
            token: "held-token",
            refreshToken: "held-refresh",
            familyId: "family-1",
            provisionedAt: "2026-12-12T00:00:00.000Z",
          },
          () => true,
        ),
      ).toBe(false);
      expect(
        clientFrames.some(
          ({ type }) => type === MuxFrameType.HOST_CREDENTIAL_PROVISION,
        ),
      ).toBe(false);
      expect(session.isReady()).toBe(true);
    } finally {
      stream.close();
      session.close();
    }
  }

  it.each([false, true])(
    "delivers credential changes without provision capability (change before first pong: %s)",
    checkCredentialUpdates,
  );

  it("offers only the epic-state cursor the consumer applied before reconnect", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const sockets: FakeSocket[] = [];
    const cursorOffers: Array<{
      authorityEpoch: string;
      position: number;
    } | null> = [];
    const firstPartialSent = Promise.withResolvers<void>();
    const secondSubscribeSeen = Promise.withResolvers<void>();
    const firstSnapshotApplied = Promise.withResolvers<void>();
    const thirdSubscribeSeen = Promise.withResolvers<void>();
    const resumedApplied = Promise.withResolvers<void>();
    let appliedCursor: { authorityEpoch: string; position: number } | null =
      null;
    let subscribeCount = 0;
    const hostManifest = buildStreamManifest(hostStreamRpcRegistry, {
      "epic.state.subscribe": [1],
    });

    const session = createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => "wss://localhost:43127/stream",
      auth: {
        missingOpenAuthCause: "missing-local-host-token",
        readOpenAuth: () => ({
          bearer: "local-host-token",
          fingerprint: "local-host-token",
        }),
        readCredentialUpdateBearer: () => "local-host-token",
        currentFingerprint: () => "local-host-token",
        revalidateForReconnect: null,
      },
      evidence: null,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: {
        create: () => {
          const received = new ChunkReassembler(undefined);
          const hostSeqByStream = new Map<number, number>();
          const nextHostSeq = (streamId: number): number => {
            const seq = hostSeqByStream.get(streamId) ?? 0;
            hostSeqByStream.set(streamId, nextSeqValue(seq));
            return seq;
          };
          const sendHostMessage = (
            created: FakeSocket,
            type: MuxFrameTypeValue,
            streamId: number,
            json: Record<string, unknown> | null,
          ): void => {
            created.onmessage?.({
              type: "binary",
              data: encodeMuxFrame({
                type,
                streamId,
                seq: nextHostSeq(streamId),
                qos: QosClass.INTERACTIVE,
                chunked: false,
                chunkFirst: false,
                chunkLast: false,
                compressed: false,
                json: null,
                binary: encodeMuxMessageBody(json, null),
              }),
            });
          };
          const created = new FakeSocket(
            (data) => {
              if (typeof data === "string") {
                queueMicrotask(() =>
                  created.onmessage?.({
                    type: "text",
                    data: JSON.stringify({
                      kind: "openAck",
                      manifest: hostManifest,
                      capabilities: [STREAM_CAPABILITY_MUX_V1],
                      hostCredentialState: null,
                    }),
                  }),
                );
                return;
              }
              const message = received.accept(decodeMuxFrame(data));
              if (message === null) return;
              if (message.type === MuxFrameType.LOCAL_PING) {
                sendHostMessage(
                  created,
                  MuxFrameType.LOCAL_PONG,
                  SESSION_CONTROL_STREAM_ID,
                  null,
                );
                return;
              }
              if (message.type !== MuxFrameType.SUBSCRIBE) return;
              const parsed = z
                .object({
                  schemaVersion: z.object({ major: z.literal(1) }),
                  params: z.object({
                    resume: z
                      .object({
                        authorityEpoch: z.string(),
                        position: z.number(),
                      })
                      .nullable(),
                  }),
                })
                .parse(message.json);
              cursorOffers.push(parsed.params.resume);
              subscribeCount += 1;
              if (subscribeCount === 1) {
                const partial = new OutboundChunkSource(
                  {
                    type: MuxFrameType.STREAM_FRAME,
                    streamId: message.streamId,
                    qos: QosClass.BULK,
                    json: {
                      kind: "snapshot",
                      authorityEpoch: "epoch-1",
                      position: 7,
                      basis: "cold",
                      reconciledWithCloud: false,
                      epicMeta: {
                        revision: 0,
                        meta: {
                          title: "x".repeat(BULK_CHUNK_SIZE_BYTES * 2),
                          updatedAt: 1,
                        },
                      },
                      artifactRecords: [],
                      deletedArtifacts: [],
                      commentThreads: [],
                      hasBinaryPayload: false,
                    },
                    binary: null,
                  },
                  () => nextHostSeq(message.streamId),
                  false,
                );
                created.onmessage?.({
                  type: "binary",
                  data: encodeMuxFrame(partial.nextFrame()),
                });
                firstPartialSent.resolve();
                return;
              }
              if (subscribeCount === 2) {
                secondSubscribeSeen.resolve();
                sendHostMessage(
                  created,
                  MuxFrameType.STREAM_FRAME,
                  message.streamId,
                  {
                    kind: "snapshot",
                    authorityEpoch: "epoch-1",
                    position: 7,
                    basis: "cold",
                    reconciledWithCloud: false,
                    epicMeta: {
                      revision: 0,
                      meta: { title: "Epic", updatedAt: 1 },
                    },
                    artifactRecords: [],
                    deletedArtifacts: [],
                    commentThreads: [],
                    hasBinaryPayload: false,
                  },
                );
                return;
              }
              if (subscribeCount === 3) {
                thirdSubscribeSeen.resolve();
                sendHostMessage(
                  created,
                  MuxFrameType.STREAM_FRAME,
                  message.streamId,
                  {
                    kind: "resumed",
                    authorityEpoch: "epoch-1",
                    position: 7,
                    reconciledWithCloud: false,
                    hasBinaryPayload: false,
                  },
                );
              }
            },
            () => undefined,
          );
          sockets.push(created);
          queueMicrotask(() => created.onopen?.({ type: "open" }));
          return created;
        },
      },
      prepareOpen: async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
      onLegacyRequired: () => undefined,
      onHostCredentialState: () => undefined,
    });
    const streamClient = new RemoteStreamClient(session);
    const snapshots: number[] = [];
    const consumer = new EpicStateStreamClient({
      wsStreamClient: streamClient,
      epicId: "epic-1",
      resumeProvider: () => appliedCursor,
      callbacks: {
        onSnapshot: (frame) => {
          snapshots.push(frame.position);
          appliedCursor = {
            authorityEpoch: frame.authorityEpoch,
            position: frame.position,
          };
          firstSnapshotApplied.resolve();
        },
        onResumed: (frame) => {
          appliedCursor = {
            authorityEpoch: frame.authorityEpoch,
            position: frame.position,
          };
          resumedApplied.resolve();
        },
        onDelta: () => undefined,
        onTrustChanged: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    try {
      await firstPartialSent.promise;
      expect(snapshots).toEqual([]);
      session.forceReconnect("drop-mid-snapshot");
      await secondSubscribeSeen.promise;
      await firstSnapshotApplied.promise;
      expect(cursorOffers).toEqual([null, null]);
      expect(snapshots).toEqual([7]);

      session.forceReconnect("resume-applied-cursor");
      await thirdSubscribeSeen.promise;
      await resumedApplied.promise;
      expect(cursorOffers).toEqual([
        null,
        null,
        { authorityEpoch: "epoch-1", position: 7 },
      ]);
      expect(snapshots).toEqual([7]);
      expect(sockets).toHaveLength(3);
    } finally {
      consumer.close();
      streamClient.close("test-finished");
      session.close();
    }
  });

  it("switches after openAck, then carries fifteen subscriptions and consumer delivery on one local socket", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const sent: Array<string | Uint8Array> = [];
    const urls: string[] = [];
    const clientFrames: ReassembledMessage[] = [];
    const clientReassembler = new ChunkReassembler(undefined);
    const subscribed: ReassembledMessage[] = [];
    const evidenceKinds: string[] = [];
    const credentialStates: string[] = [];
    const delivered: Array<{
      readonly envelope: unknown;
      readonly binary: Uint8Array | null;
    }> = [];
    const sockets: FakeSocket[] = [];
    let nextHostControlSeq = 0;
    let resolveSubscriptions: () => void = () => undefined;
    const allSubscriptions = new Promise<void>((resolve) => {
      resolveSubscriptions = resolve;
    });
    let resolveConsumerFrame: () => void = () => undefined;
    const consumerFrame = new Promise<void>((resolve) => {
      resolveConsumerFrame = resolve;
    });
    let resolveWakeProbe: () => void = () => undefined;
    const wakeProbe = new Promise<void>((resolve) => {
      resolveWakeProbe = resolve;
    });
    let resolveCredentialProvision: () => void = () => undefined;
    const credentialProvision = new Promise<void>((resolve) => {
      resolveCredentialProvision = resolve;
    });
    const localOptions: LocalProtocolSessionOptionsInput = {
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => "wss://localhost:43127/stream",
      takesOwnDeleteVerdict: true,
      showsLocalRecordStalled: true,
      auth: {
        missingOpenAuthCause: "missing-local-host-token",
        readOpenAuth: () => ({
          bearer: "local-host-token",
          fingerprint: "local-host-token",
        }),
        readCredentialUpdateBearer: () => "local-host-token",
        currentFingerprint: () => "local-host-token",
        revalidateForReconnect: null,
      },
      evidence: {
        sessionEstablished: (_hostId, _sessionId, kind) => {
          evidenceKinds.push(kind);
        },
        sessionLost: () => undefined,
        reportDialSuccess: () => undefined,
        reportDialRefusal: () => undefined,
        reportDialHostAbsent: () => undefined,
        reportHostAbsenceEnded: () => undefined,
        reportDialIndeterminate: () => undefined,
        reportRestartIntent: () => undefined,
        reportFinalStop: () => undefined,
      } satisfies ProtocolRemoteSessionEvidence<"local-ws">,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: {
        create: (url) => {
          urls.push(url);
          const created = new FakeSocket(
            (data) => {
              sent.push(data);
              if (typeof data === "string") {
                const openFrame = JSON.parse(data) as {
                  readonly manifest: unknown;
                };
                const ack = {
                  kind: "openAck",
                  manifest: openFrame.manifest,
                  hostInstanceId: "host-instance-local-test",
                  capabilities: [
                    STREAM_CAPABILITY_MUX_V1,
                    STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
                    STREAM_CAPABILITY_CREDENTIAL_UPDATE,
                  ],
                  hostCredentialState: "active",
                };
                queueMicrotask(() =>
                  created.onmessage?.({
                    type: "text",
                    data: JSON.stringify(ack),
                  }),
                );
                return;
              }
              const wireFrame = decodeMuxFrame(data);
              const frame = clientReassembler.accept(wireFrame);
              if (frame === null) return;
              clientFrames.push(frame);
              if (frame.type === MuxFrameType.LOCAL_PING) {
                const pong = encodeMuxFrame({
                  type: MuxFrameType.LOCAL_PONG,
                  streamId: SESSION_CONTROL_STREAM_ID,
                  seq: nextHostControlSeq,
                  qos: QosClass.INTERACTIVE,
                  chunked: false,
                  chunkFirst: false,
                  chunkLast: false,
                  compressed: false,
                  json: null,
                  binary: encodeMuxMessageBody(null, null),
                });
                nextHostControlSeq += 1;
                const pingCount = clientFrames.filter(
                  ({ type }) => type === MuxFrameType.LOCAL_PING,
                ).length;
                queueMicrotask(() => {
                  created.onmessage?.({ type: "binary", data: pong });
                  if (pingCount === 2) resolveWakeProbe();
                });
              }
              if (frame.type === MuxFrameType.SUBSCRIBE) {
                subscribed.push(frame);
                if (subscribed.length === 15) resolveSubscriptions();
              }
              if (frame.type === MuxFrameType.HOST_CREDENTIAL_PROVISION) {
                resolveCredentialProvision();
              }
            },
            () => undefined,
          );
          sockets.push(created);
          queueMicrotask(() => created.onopen?.({ type: "open" }));
          return created;
        },
      },
      prepareOpen: async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
      onLegacyRequired: () => undefined,
      onHostCredentialState: (state, canProvision) =>
        credentialStates.push(`${state}:${canProvision}`),
    };

    const session = createProtocolLocalSession(localOptions);
    const consumer = new RemoteStreamClient(session);
    const streams = Array.from({ length: 15 }, (_, index) =>
      consumer.subscribe("cursor.subscribe", { cursor: index }),
    );
    streams[0]?.onServerFrame((envelope, binary) => {
      delivered.push({ envelope, binary });
      resolveConsumerFrame();
    });

    try {
      session.start();
      await allSubscriptions;
      expect(session.isReady()).toBe(true);
      expect(urls).toEqual(["wss://localhost:43127/stream"]);
      expect(subscribed).toHaveLength(15);
      expect(new Set(subscribed.map(({ streamId }) => streamId)).size).toBe(15);
      expect(evidenceKinds).toEqual(["local-ws"]);
      expect(credentialStates).toEqual(["active:true"]);
      expect(clientFrames[0]).toMatchObject({
        type: MuxFrameType.LOCAL_PING,
        streamId: SESSION_CONTROL_STREAM_ID,
        json: null,
        binary: null,
      });
      const textWrites = sent.filter(
        (entry): entry is string => typeof entry === "string",
      );
      expect(textWrites).toHaveLength(1);
      const openSent = JSON.parse(textWrites[0] ?? "null") as {
        readonly kind?: unknown;
        readonly capabilities?: unknown;
      };
      expect(openSent.kind).toBe("open");
      expect(openSent.capabilities).toEqual(
        expect.arrayContaining([
          STREAM_CAPABILITY_MUX_V1,
          STREAM_CAPABILITY_HOST_CREDENTIAL_STATE_UPDATES,
          CLIENT_CAPABILITY_FINAL_STOP,
          CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1,
          CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1,
        ]),
      );
      expect(
        sent.every((entry, index) => index === 0 || typeof entry !== "string"),
      ).toBe(true);
      expect(clientFrames.every(({ type }) => type !== MuxFrameType.OPEN)).toBe(
        true,
      );

      const activeSocket = sockets[0];
      const firstSubscription = subscribed[0];
      expect(activeSocket).toBeDefined();
      expect(firstSubscription).toBeDefined();
      if (activeSocket === undefined) {
        throw new Error("local multiplexed socket was not created");
      }
      if (firstSubscription === undefined) {
        throw new Error("local subscription was not created");
      }
      activeSocket.onmessage?.({
        type: "binary",
        data: encodeMuxFrame({
          type: MuxFrameType.STREAM_FRAME,
          streamId: firstSubscription.streamId,
          seq: 0,
          qos: QosClass.INTERACTIVE,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody(
            { kind: "snapshot", hasBinaryPayload: false },
            null,
          ),
        }),
      });
      await consumerFrame;
      expect(delivered).toEqual([
        {
          envelope: { kind: "snapshot", hasBinaryPayload: false },
          binary: null,
        },
      ]);
      const sentBeforeOversizedProvision = sent.length;
      expect(
        await session.pushHostCredentialProvision(
          {
            token: "x".repeat(BULK_CHUNK_SIZE_BYTES),
            refreshToken: "oversized-refresh",
            familyId: "family-oversized",
            provisionedAt: "2026-12-12T00:00:00.000Z",
          },
          () => true,
        ),
      ).toBe(false);
      expect(sent).toHaveLength(sentBeforeOversizedProvision);
      expect(
        await session.pushHostCredentialProvision(
          {
            token: "delegated-token",
            refreshToken: "delegated-refresh",
            familyId: "family-1",
            provisionedAt: "2026-12-12T00:00:00.000Z",
          },
          () => true,
        ),
      ).toBe(true);
      await credentialProvision;
      expect(
        clientFrames.find(
          ({ type }) => type === MuxFrameType.HOST_CREDENTIAL_PROVISION,
        ),
      ).toMatchObject({
        type: MuxFrameType.HOST_CREDENTIAL_PROVISION,
        streamId: SESSION_CONTROL_STREAM_ID,
        json: {
          token: "delegated-token",
          refreshToken: "delegated-refresh",
          familyId: "family-1",
          provisionedAt: "2026-12-12T00:00:00.000Z",
        },
      });
      session.wake("local-wake", null);
      await wakeProbe;
      expect(session.isReady()).toBe(true);
      expect(
        clientFrames.filter(({ type }) => type === MuxFrameType.LOCAL_PING),
      ).toHaveLength(2);
      expect(sent.filter((entry) => typeof entry === "string")).toHaveLength(1);

      expect(
        await session.pushHostCredentialProvision(
          {
            token: "retired-account-token",
            refreshToken: "retired-account-refresh",
            familyId: "family-retired",
            provisionedAt: "2026-12-12T00:00:00.000Z",
          },
          () => false,
        ),
      ).toBe(false);
      expect(
        clientFrames.filter(
          ({ type }) => type === MuxFrameType.HOST_CREDENTIAL_PROVISION,
        ),
      ).toHaveLength(1);
    } finally {
      for (const stream of streams) stream.close();
      session.close();
    }
  });

  it("keeps fifteen subscriptions in each of two window sessions on one carrier per window", async () => {
    const createWindowSession = (windowIndex: number) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("token", `user-${windowIndex}`);
      const socketUrls: string[] = [];
      const subscriptions: ReassembledMessage[] = [];
      const reassembler = new ChunkReassembler(undefined);
      let controlSeq = 0;
      let resolveSubscriptions: () => void = () => undefined;
      const allSubscriptions = new Promise<void>((resolve) => {
        resolveSubscriptions = resolve;
      });
      const localOptions: LocalProtocolSessionOptionsInput = {
        ...buildSessionOptions(relay, lease, null),
        localUrl: () => "wss://localhost:43127/stream",
        auth: {
          missingOpenAuthCause: "missing-local-host-token",
          readOpenAuth: () => ({
            bearer: "local-host-token",
            fingerprint: "local-host-token",
          }),
          readCredentialUpdateBearer: () => "local-host-token",
          currentFingerprint: () => "local-host-token",
          revalidateForReconnect: null,
        },
        evidence: null,
        streamRegistry: cursorStreamRegistry,
        webSocketFactory: {
          create: (url) => {
            socketUrls.push(url);
            const created = new FakeSocket(
              (data) => {
                if (typeof data === "string") {
                  const open = JSON.parse(data) as {
                    readonly manifest: unknown;
                  };
                  queueMicrotask(() =>
                    created.onmessage?.({
                      type: "text",
                      data: JSON.stringify({
                        kind: "openAck",
                        manifest: open.manifest,
                        capabilities: [STREAM_CAPABILITY_MUX_V1],
                        hostCredentialState: null,
                      }),
                    }),
                  );
                  return;
                }
                const message = reassembler.accept(decodeMuxFrame(data));
                if (message === null) return;
                if (message.type === MuxFrameType.LOCAL_PING) {
                  const pong = encodeMuxFrame({
                    type: MuxFrameType.LOCAL_PONG,
                    streamId: SESSION_CONTROL_STREAM_ID,
                    seq: controlSeq,
                    qos: QosClass.INTERACTIVE,
                    chunked: false,
                    chunkFirst: false,
                    chunkLast: false,
                    compressed: false,
                    json: null,
                    binary: encodeMuxMessageBody(null, null),
                  });
                  controlSeq += 1;
                  queueMicrotask(() =>
                    created.onmessage?.({ type: "binary", data: pong }),
                  );
                }
                if (message.type === MuxFrameType.SUBSCRIBE) {
                  subscriptions.push(message);
                  if (subscriptions.length === 15) resolveSubscriptions();
                }
              },
              () => undefined,
            );
            queueMicrotask(() => created.onopen?.({ type: "open" }));
            return created;
          },
        },
        prepareOpen: async (manifest, identity) => ({
          frame: {
            kind: "open",
            token: "local-host-token",
            manifest,
            clientIdentity: identity,
          },
          mayWrite: () => true,
          mayContinue: () => true,
          mayWriteCredential: () => true,
          onWritten: () => undefined,
          onAcknowledged: () => undefined,
          onEnded: () => undefined,
          recoverFatal: () => "none",
        }),
        onLegacyRequired: () => undefined,
        onHostCredentialState: () => undefined,
      };
      const session = createProtocolLocalSession(localOptions);
      const consumer = new RemoteStreamClient(session);
      const streams = Array.from({ length: 15 }, (_, index) =>
        consumer.subscribe("cursor.subscribe", { cursor: index }),
      );
      session.start();
      return { session, streams, socketUrls, subscriptions, allSubscriptions };
    };

    const windows = [createWindowSession(0), createWindowSession(1)];
    try {
      await Promise.all(
        windows.map(({ allSubscriptions }) => allSubscriptions),
      );
      expect(windows.map(({ socketUrls }) => socketUrls.length)).toEqual([
        1, 1,
      ]);
      expect(windows.map(({ subscriptions }) => subscriptions.length)).toEqual([
        15, 15,
      ]);
      expect(
        windows.map(
          ({ subscriptions }) =>
            new Set(subscriptions.map(({ streamId }) => streamId)).size,
        ),
      ).toEqual([15, 15]);
    } finally {
      for (const window of windows) {
        for (const stream of window.streams) stream.close();
        window.session.close();
      }
    }
  });

  type SleepSeenFirstBy = "the keepalive" | "the wake signal";

  /** Two streams on one local connection, and two minutes of sleep. */
  async function sleepThrough(
    seenFirstBy: SleepSeenFirstBy,
    capabilities: readonly string[],
  ) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const carriers: number[] = [];
    const subscriptions: number[] = [];
    const subscribed = Promise.withResolvers<void>();
    const session = createAdmissionSession(
      createAdmissionFixture(),
      new FakeRelayHost(),
      new MutableBearerLease("token", "user-1"),
      createAdmissionSocketFactory(
        (socket, open, carrier) => {
          carriers.push(carrier);
          queueMicrotask(() =>
            socket.onmessage?.({
              type: "text",
              data: JSON.stringify({
                kind: "openAck",
                manifest: open.manifest,
                capabilities,
                hostCredentialState: null,
              }),
            }),
          );
        },
        (_socket, message) => {
          if (message.type === MuxFrameType.SUBSCRIBE) {
            subscriptions.push(message.streamId);
            if (subscriptions.length === 2) subscribed.resolve();
          }
        },
        () => undefined,
      ),
      async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
    );
    const consumer = new RemoteStreamClient(session);
    const statuses: string[] = [];
    const recoveries: string[] = [];
    const streams = [1, 2].map((cursor) => {
      const stream = consumer.subscribe("cursor.subscribe", { cursor });
      stream.onStatusChange((status) => statuses.push(status));
      return stream;
    });
    onTestFinished(() => {
      for (const stream of streams) stream.close();
      session.close();
    });

    session.start();
    await subscribed.promise;
    consumer.subscribeAvailabilityRecovered((kind) => recoveries.push(kind));
    // The wall clock moves on by two minutes and no timer fires.
    vi.setSystemTime(Date.now() + 120_000);
    if (seenFirstBy === "the wake signal") session.wake("resume", null);
    // Past the keepalive's next turn and past the wake probe's deadline.
    await vi.advanceTimersByTimeAsync(RELAY_WAKE_PROBE_TIMEOUT_MS + 1_000);
    expect(session.isReady()).toBe(true);
    return { carriers, subscriptions, statuses, recoveries };
  }

  it.each<SleepSeenFirstBy>(["the keepalive", "the wake signal"])(
    "keeps the one connection and its subscriptions through a sleep of the computer, seen first by %s, and has the app read again once",
    async (seenFirstBy) => {
      const slept = await sleepThrough(seenFirstBy, [
        STREAM_CAPABILITY_MUX_V1,
        STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP,
      ]);

      expect(slept.carriers).toEqual([0]);
      expect(slept.subscriptions).toHaveLength(2);
      expect(slept.statuses).not.toContain("reconnecting");
      expect(slept.statuses).not.toContain("closed");
      expect(slept.recoveries).toEqual(["reconnect"]);
    },
  );

  it.each<SleepSeenFirstBy>(["the keepalive", "the wake signal"])(
    "connects again through a sleep of the computer, seen first by %s, to a host that reads nothing again by itself",
    async (seenFirstBy) => {
      const slept = await sleepThrough(seenFirstBy, [STREAM_CAPABILITY_MUX_V1]);

      expect(slept.carriers).toEqual([0, 1]);
      expect(slept.subscriptions).toHaveLength(4);
      expect(slept.recoveries).toEqual(["reconnect"]);
    },
  );

  it("a local socket with surviveSleeps (readsAgainAfterSleep on) is not cut right after a wake when an outbound edit is sent", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const carriers: number[] = [];
    const subscriptions: number[] = [];
    const subscribed = Promise.withResolvers<void>();
    const editRegistry = defineVersionedStreamRpcRegistry({
      "artifact.subscribe": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: defineStreamRpcContract({
                method: "artifact.subscribe",
                schemaVersion: { major: 1, minor: 0 },
                openRequestSchema: z.object({ artifactId: z.string() }),
                serverFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
                clientFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
              }),
            },
          },
        },
      },
    });
    const fixture = createAdmissionFixture();
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("token", "user-1");
    const factory = createAdmissionSocketFactory(
      (socket, open, carrier) => {
        carriers.push(carrier);
        queueMicrotask(() =>
          socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              kind: "openAck",
              manifest: open.manifest,
              capabilities: [
                STREAM_CAPABILITY_MUX_V1,
                STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP,
              ],
              hostCredentialState: null,
            }),
          }),
        );
      },
      (_socket, message) => {
        if (message.type === MuxFrameType.SUBSCRIBE) {
          subscriptions.push(message.streamId);
          subscribed.resolve();
        }
      },
      () => undefined,
    );
    const session = createProtocolLocalSession({
      ...buildSessionOptions(relay, lease, null),
      localUrl: () => fixture.state.endpointUrl,
      auth: fixture.admission.auth,
      evidence: null,
      rpcRegistry: silenceProbeRegistry(),
      streamRegistry: editRegistry,
      livenessProbe: HOST_STATUS_LIVENESS_PROBE,
      webSocketFactory: factory,
      prepareOpen: async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => true,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
      onLegacyRequired: () => undefined,
      onHostCredentialState: (state) =>
        fixture.admission.noteCredentialState(state),
    });
    const stream = session.subscribe("artifact.subscribe", {
      artifactId: "a-1",
    });
    onTestFinished(() => {
      stream.close();
      session.close();
    });

    session.start();
    await subscribed.promise;
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

    // Two minutes of sleep, then wake with readsAgainAfterSleep active.
    vi.setSystemTime(Date.now() + 120_000);
    session.wake("resume", null);
    await vi.advanceTimersByTimeAsync(RELAY_WAKE_PROBE_TIMEOUT_MS + 1_000);
    expect(session.isReady()).toBe(true);
    expect(carriers).toEqual([0]);

    // Send an outbound edit immediately after wake: must NOT cut right after wake.
    stream.sendClientFrame(
      { kind: "applyUpdate", hasBinaryPayload: false },
      null,
    );
    await vi.advanceTimersByTimeAsync(
      SESSION_LIVENESS_PROBE_TIMEOUT_MS + 1_000,
    );
    expect(session.isReady()).toBe(true);
    expect(carriers).toEqual([0]);
  });

  /** An open stream on a local connection whose socket can refuse a message. */
  async function openLocalStream() {
    const order: string[] = [];
    const connection = {
      mayContinue: true,
      refusesMessages: false,
      refusesQuestions: false,
    };
    const message = Promise.withResolvers<void>();
    const factory = createAdmissionSocketFactory(
      (socket, open) =>
        queueMicrotask(() =>
          socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              kind: "openAck",
              manifest: open.manifest,
              capabilities: [STREAM_CAPABILITY_MUX_V1],
              hostCredentialState: null,
            }),
          }),
        ),
      (socket, received) => {
        if (received.type === MuxFrameType.SUBSCRIBE) {
          if (connection.refusesQuestions) throw new Error("socket is closing");
          order.push(`question ${JSON.stringify(received.json)}`);
          const snapshot = encodeMuxFrame({
            type: MuxFrameType.STREAM_FRAME,
            streamId: received.streamId,
            seq: 0,
            qos: QosClass.INTERACTIVE,
            chunked: false,
            chunkFirst: false,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: encodeMuxMessageBody(
              { kind: "snapshot", hasBinaryPayload: false },
              null,
            ),
          });
          queueMicrotask(() =>
            socket.onmessage?.({ type: "binary", data: snapshot }),
          );
        }
        if (received.type === MuxFrameType.STREAM_FRAME) {
          if (connection.refusesMessages) throw new Error("socket is closing");
          order.push("message");
          message.resolve();
        }
      },
      () => undefined,
    );
    const session = createAdmissionSession(
      createAdmissionFixture(),
      new FakeRelayHost(),
      new MutableBearerLease("token", "user-1"),
      factory,
      async (manifest, identity) => ({
        frame: {
          kind: "open",
          token: "local-host-token",
          manifest,
          clientIdentity: identity,
        },
        mayWrite: () => true,
        mayContinue: () => connection.mayContinue,
        mayWriteCredential: () => true,
        onWritten: () => undefined,
        onAcknowledged: () => undefined,
        onEnded: () => undefined,
        recoverFatal: () => "none",
      }),
    );
    const client = new RemoteStreamClient(session);
    const stream = client.subscribe("cursor.subscribe", { cursor: null });
    const opened = Promise.withResolvers<void>();
    const lost = Promise.withResolvers<void>();
    stream.onServerFrame(() => undefined);
    stream.onStatusChange((status) => {
      if (status === "open") opened.resolve();
      if (status !== "reconnecting") return;
      order.push("connection lost");
      lost.resolve();
    });
    onTestFinished(() => {
      stream.close();
      session.close();
    });
    session.start();
    await opened.promise;
    order.length = 0;
    return {
      order,
      connection,
      ask: (cursor: number) => client.subscribe("cursor.subscribe", { cursor }),
      send: () =>
        stream.sendClientFrame({ kind: "noop", hasBinaryPayload: false }, null),
      message: message.promise,
      lost: lost.promise,
    };
  }

  it("writes a stream's message before work its sender had already queued", async () => {
    const local = await openLocalStream();

    queueMicrotask(() => local.order.push("queued work"));
    local.send();
    local.order.push("sender returned");
    await local.message;
    await Promise.resolve();

    expect(local.order).toEqual(["message", "sender returned", "queued work"]);
  });

  it("asks all that one call asks before work it had already queued, in that order", async () => {
    const local = await openLocalStream();

    queueMicrotask(() => local.order.push("queued work"));
    local.ask(1);
    local.send();
    local.ask(2);
    local.order.push("sender returned");
    await Promise.resolve();

    expect(local.order).toEqual([
      expect.stringContaining('"cursor":1'),
      "message",
      expect.stringContaining('"cursor":2'),
      "sender returned",
      "queued work",
    ]);
  });

  it.each([
    {
      name: "the socket refuses the message",
      stop: { mayContinue: true, refusesMessages: true },
      send: "message",
    },
    {
      name: "the socket refuses the question that opens another stream",
      stop: { mayContinue: true, refusesQuestions: true },
      send: "question",
    },
    {
      name: "the connection may no longer write",
      stop: { mayContinue: false, refusesMessages: false },
      send: "message",
    },
  ])(
    "loses the connection once, and only after the sender returned, when $name",
    async ({ stop, send }) => {
      const local = await openLocalStream();

      Object.assign(local.connection, stop);
      if (send === "message") local.send();
      else local.ask(1);
      local.order.push("sender returned");
      await local.lost;
      await Promise.resolve();

      expect(local.order).toEqual(["sender returned", "connection lost"]);
    },
  );
});

describe("RemoteSession unary idempotency negotiation", () => {
  const statusContract = defineRpcContract({
    method: "host.status",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ ready: z.boolean() }),
  });
  const statusRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
      "host.status": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: statusContract,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  it("puts caller attribution on the wire when a callerAgentId is supplied", async () => {
    // Every other unary in this file passes `null`, so a transport that
    // silently dropped the field would stay green. This is the one assertion
    // that the REQUEST envelope actually carries the agent id the host-side
    // dialer attributes the call to.
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
    const lease = new MutableBearerLease("token", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      rpcRegistry: statusRegistry,
    });
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

      await session.sendUnary(
        "host.status",
        {},
        null,
        null,
        "agent-7c2c45ad",
        undefined,
        false,
        null,
      );

      expect(relay.unaryRequests).toHaveLength(1);
      expect(relay.unaryRequests[0]?.callerAgentId).toBe("agent-7c2c45ad");
    } finally {
      session.close();
    }
  });

  it.each([
    ["legacy openAck", [] as string[], null, HostTransportFailureError],
    [
      "idempotency-capable openAck",
      [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
      "requested-key",
      RetryableTransportError,
    ],
    [
      "host idempotency-capable openAck",
      [UNARY_CAPABILITY_HOST_IDEMPOTENCY_KEY],
      "requested-key",
      RetryableTransportError,
    ],
  ])(
    "%s sends the negotiated key and classifies a post-send drop consistently with local transport",
    async (_label, capabilities, expectedKey, expectedError) => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.openAckCapabilities = capabilities;
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const pending = session.sendUnary(
          "host.status",
          {},
          "requested-key",
          null,
          null,
          10_000,
          false,
          null,
        );
        const outcome = pending.then(
          () => null,
          (reason: unknown) => reason,
        );
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        expect(relay.unaryRequests[0]?.idempotencyKey).toBe(expectedKey);

        relay.dropCurrentConnection();
        const error: unknown = await outcome;
        expect(error).toBeInstanceOf(expectedError);
        if (expectedError === HostTransportFailureError) {
          expect(error).not.toBeInstanceOf(RetryableTransportError);
        }
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "refuses to dispatch a replay this connection cannot key",
    async () => {
      // The legacy arm of the matrix above proves this same openAck strips the
      // key and sends anyway. That is correct for a FIRST attempt - nothing was
      // dispatched, so an unkeyed send is a first send. It is a second
      // undeduplicated execution once an earlier attempt has gone out keyed,
      // which is exactly the state `replayMustBeKeyed` names.
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.openAckCapabilities = [];
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            "requested-key",
            null,
            null,
            10_000,
            true,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(HostTransportFailureError);
        // Ambiguous, never retryable: the attempt this one replays may already
        // have committed, so licensing a third would compound it.
        // This attempt itself sent nothing, so it does not read as reached.
        expect(error).not.toBeInstanceOf(RetryableTransportError);
        expect(mayHaveReachedHost(error)).toBe(false);
        if (!(error instanceof HostTransportFailureError)) {
          throw new Error("expected the unkeyed replay refusal");
        }
        expect(error).toBeInstanceOf(IdempotencyKeyUnsupportedError);
        expect(wasRequestNotSent(error)).toBe(true);
        expect(error.fatalDetails).not.toBeNull();
        // The refusal is the assertion. The relay auto-responds here (no
        // `skipUnaryAutoRespond`), so a dispatched frame would have RESOLVED
        // the call rather than reaching either check above - and this pins
        // that nothing reached the wire even so.
        expect(relay.unaryRequests).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession inbound bulk credit accounting (C1: per-FRAME, not per-message)", () => {
  it.each([
    {
      host: "without the paced tag",
      capabilities: [SESSION_CAPABILITY_FINE_CREDITS],
      batch: FINE_INBOUND_CREDIT_GRANT_BATCH,
    },
    {
      host: "with the paced tag",
      capabilities: [
        SESSION_CAPABILITY_FINE_CREDITS,
        SESSION_CAPABILITY_PACED_CREDITS,
      ],
      batch: PACED_INBOUND_CREDIT_GRANT_BATCH,
    },
  ])(
    "grants a host $host every $batch FRAMES - mid-transfer, before the logical STREAM_FRAME finishes reassembling",
    async ({ capabilities, batch }) => {
      // The deadlock this pins: the old code counted consumed BULK frames
      // per completed logical MESSAGE, so a single message spanning more
      // than `FINE_INBOUND_CREDIT_GRANT_BATCH` chunk frames would never itself
      // trigger a grant - the peer's send credits would run out and the
      // transfer would stall forever. Accounting per FRAME (remote-session's
      // `onData`, right after decrypt) grants mid-transfer instead.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.openAckCapabilities = capabilities;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      // Comfortably over FINE_INBOUND_CREDIT_GRANT_BATCH frames at the real
      // BULK_CHUNK_SIZE_BYTES chunk cap - a transfer the old per-MESSAGE
      // accounting would never have granted credits for mid-flight.
      const frameCount = FINE_INBOUND_CREDIT_GRANT_BATCH + 5;
      // The envelope spills into one more frame.
      const grantCount = Math.floor((frameCount + 1) / batch);
      const lastGrant = Promise.withResolvers<void>();
      let messageDelivered = false;
      stream.onServerFrame(() => {
        messageDelivered = true;
      });
      // Captured at the exact tick the FIRST credit grant lands - proves the
      // grant fires before the (much later) full-message delivery callback,
      // rather than relying on a later poll racing both events.
      let creditSeenBeforeDelivery: boolean | null = null;
      relay.onCreditGrant = () => {
        if (creditSeenBeforeDelivery === null) {
          creditSeenBeforeDelivery = !messageDelivered;
        }
        if (relay.creditGrants.length === grantCount) lastGrant.resolve();
      };
      onTestFinished(() => {
        stream.close();
        session.close();
      });
      await vi.waitFor(
        () => expect(relay.subscribeStreamIds).toHaveLength(1),
        WAIT,
      );
      const streamId = relay.subscribeStreamIds[0];

      const binary = new Uint8Array(BULK_CHUNK_SIZE_BYTES * frameCount);
      await relay.sendStreamFrame(
        streamId,
        { kind: "snapshot", hasBinaryPayload: true },
        binary,
        QosClass.BULK,
      );

      await vi.waitFor(() => expect(messageDelivered).toBe(true), WAIT);
      // Delivery can beat the last credit back to the relay.
      await lastGrant.promise;
      expect(relay.creditGrants).toEqual(
        Array.from({ length: grantCount }, () => batch),
      );
      expect(creditSeenBeforeDelivery).toBe(true);
      expect(relay.errors).toEqual([]);
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession send-window pacing is gated on the host's openAck advert", () => {
  async function openAndSendBulk(capabilities: string[]) {
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.openAckCapabilities = capabilities;
    const session = new RemoteSession({
      ...buildSessionOptions(
        relay,
        new MutableBearerLease("valid-token", "user-1"),
        null,
      ),
      streamRegistry: cursorStreamRegistry,
    });
    const stream = session.subscribe("cursor.subscribe", { cursor: null });
    await vi.waitFor(
      () => expect(relay.subscribeStreamIds).toHaveLength(1),
      WAIT,
    );
    relay.clientFrames.length = 0;
    session.sendStreamFrame(
      relay.subscribeStreamIds[0],
      { kind: "snapshot", hasBinaryPayload: true },
      new Uint8Array(BULK_CHUNK_SIZE_BYTES * 100),
    );
    return {
      bulkFrames: () =>
        relay.clientFrames.filter((f) => f.qos === QosClass.BULK).length,
      close: () => {
        stream.close();
        session.close();
      },
    };
  }

  it(
    "sends fewer frames before the first grant to a host that advertises paced credits than to one that does not",
    async () => {
      const paced = await openAndSendBulk([
        SESSION_CAPABILITY_FINE_CREDITS,
        SESSION_CAPABILITY_PACED_CREDITS,
      ]);
      const unpaced = await openAndSendBulk([SESSION_CAPABILITY_FINE_CREDITS]);
      try {
        // Neither host ever grants. The unpaced session, started second,
        // reaching its whole window is the signal that the paced one has had
        // at least as long to send.
        await vi.waitFor(
          () =>
            expect(unpaced.bulkFrames()).toBe(FINE_INITIAL_BULK_SEND_CREDITS),
          WAIT,
        );
        expect(paced.bulkFrames()).toBeGreaterThan(0);
        expect(paced.bulkFrames()).toBeLessThan(
          FINE_INITIAL_BULK_SEND_CREDITS / 2,
        );
      } finally {
        paced.close();
        unpaced.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession body compression is gated on the host's openAck advert (T5, B2)", () => {
  it(
    "no outbound frame is compressed when the host's openAck omits SESSION_CAPABILITY_BODY_COMPRESSION",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      // Explicit and empty: this host advertises nothing.
      relay.openAckCapabilities = [];
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        relay.clientFrames.length = 0;

        // Large AND highly compressible - if compression were happening at
        // all, this body would trigger it.
        const binary = new Uint8Array(BULK_CHUNK_SIZE_BYTES * 3).fill(0x41);
        session.sendStreamFrame(
          streamId,
          { kind: "snapshot", hasBinaryPayload: true },
          binary,
        );

        await vi.waitFor(
          () => expect(relay.clientFrames.length).toBeGreaterThan(1),
          WAIT,
        );
        expect(relay.clientFrames.some((f) => f.compressed)).toBe(false);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a large compressible body IS compressed once the host's openAck advertises SESSION_CAPABILITY_BODY_COMPRESSION",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.openAckCapabilities = [SESSION_CAPABILITY_BODY_COMPRESSION];
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        relay.clientFrames.length = 0;

        const binary = new Uint8Array(BULK_CHUNK_SIZE_BYTES * 3).fill(0x41);
        session.sendStreamFrame(
          streamId,
          { kind: "snapshot", hasBinaryPayload: true },
          binary,
        );

        await vi.waitFor(
          () => expect(relay.clientFrames.length).toBeGreaterThan(1),
          WAIT,
        );
        expect(relay.clientFrames.some((f) => f.compressed)).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "the `open` frame itself is never compressed, whichever way the host advertises - it is the one frame that must stay readable by a host of any vintage",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_BODY_COMPRESSION];
      // A large, highly compressible bearer token: the `open` frame's body must
      // exceed COMPRESSION_MIN_PAYLOAD_BYTES so this test actually exercises the
      // gate rather than passing merely because a small `open` body was never
      // going to be compressed either way, capability advert or not.
      const lease = new MutableBearerLease("a".repeat(8192), "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        expect(relay.clientFrames.some((f) => f.compressed)).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession concurrent inbound chunk-sequence reassembly (C3, client side)", () => {
  it(
    "reassembles several interleaved chunk sequences correctly when delivered without awaiting between wire frames",
    async () => {
      // The production `onData` handler is fire-and-forget per `onmessage`
      // call (Noise decrypt is the only await, entered synchronously in
      // arrival order - see the ORDERING INVARIANT comment above `onData`).
      // This drives several DISTINCT streams' chunk sequences interleaved
      // frame-by-frame through that same entry point, delivered in one tight
      // synchronous burst, and asserts every sequence reassembles to its own
      // stream with no cross-stream splice.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const labels = ["alpha", "beta", "gamma"] as const;
      const streams = labels.map(() =>
        session.subscribe("cursor.subscribe", { cursor: null }),
      );
      const received = new Map<number, StreamFrameEnvelope>();
      const closedLabels: string[] = [];
      streams.forEach((stream, index) => {
        stream.onServerFrame((envelope) => {
          received.set(index, envelope);
        });
        stream.onStatusChange((status) => {
          if (status === "closed") {
            closedLabels.push(labels[index]);
          }
        });
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(3),
          WAIT,
        );
        const streamIds = relay.subscribeStreamIds;

        // Three independent 3-chunk sequences, one per stream.
        const sequences = streamIds.map((streamId, index) => {
          const label = labels[index];
          const json = { kind: "snapshot", hasBinaryPayload: true, label };
          const binary = new TextEncoder().encode(
            `${label}-payload-${"x".repeat(64)}`,
          );
          const body = encodeMuxMessageBody(json, binary);
          const chunkCount = 3;
          const sliceSize = Math.ceil(body.length / chunkCount);
          const frames: EncodeMuxFrameInput[] = [];
          for (let i = 0; i < chunkCount; i += 1) {
            const start = i * sliceSize;
            const end = Math.min(start + sliceSize, body.length);
            frames.push({
              type: MuxFrameType.STREAM_FRAME,
              streamId,
              seq: i,
              qos: QosClass.INTERACTIVE,
              chunked: true,
              chunkFirst: i === 0,
              chunkLast: end >= body.length,
              compressed: false,
              json: null,
              binary: body.subarray(start, end),
            });
          }
          return { label, json, frames };
        });

        // Interleave frame-by-frame across the three sequences (alpha0,
        // beta0, gamma0, alpha1, beta1, gamma1, ...) rather than sending one
        // whole sequence before starting the next.
        const interleaved: EncodeMuxFrameInput[] = [];
        for (let i = 0; i < 3; i += 1) {
          for (const sequence of sequences) {
            interleaved.push(sequence.frames[i]);
          }
        }

        // Encrypt sequentially (the Noise send counter must be reserved in
        // this exact order for the counter sequence to stay decryptable),
        // THEN deliver every sealed frame with no await between calls.
        const sealed: Uint8Array[] = [];
        for (const frame of interleaved) {
          sealed.push(await relay.encryptFrame(frame));
        }
        for (const bytes of sealed) {
          relay.deliverToClient(bytes);
        }

        await vi.waitFor(() => expect(received.size).toBe(3), WAIT);
        sequences.forEach((sequence, index) => {
          expect(received.get(index)).toEqual(sequence.json);
        });
        expect(closedLabels).toEqual([]);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        streams.forEach((stream) => stream.close());
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/** One two-chunk stream message: enough to observe the in-flight interval. */
const buildChunkFrames = (
  streamId: number,
): [EncodeMuxFrameInput, EncodeMuxFrameInput] => {
  const json = {
    kind: "snapshot",
    hasBinaryPayload: false,
    label: `resync-${"x".repeat(256)}`,
  };
  const body = encodeMuxMessageBody(json, null);
  const split = Math.ceil(body.length / 2);
  const shared = {
    type: MuxFrameType.STREAM_FRAME,
    streamId,
    qos: QosClass.INTERACTIVE,
    chunked: true,
    compressed: false,
    json: null,
  } as const;
  return [
    {
      ...shared,
      seq: 0,
      chunkFirst: true,
      chunkLast: false,
      binary: body.subarray(0, split),
    },
    {
      ...shared,
      seq: 1,
      chunkFirst: false,
      chunkLast: true,
      binary: body.subarray(split),
    },
  ];
};

describe("RemoteSession ready boundary at the host's open-ack", () => {
  it(
    "reaches ready on the open-ack alone - a subscribed stream that has said nothing does not hold the session not-ready",
    async () => {
      // The failure this pins: readiness used to require an inbound frame from
      // EVERY live subscription. An event-only stream emits when its subject
      // changes and is otherwise silent by contract, so one quiet subscription
      // held `isReady()` false for as long as it had nothing to say - on a mux
      // that was carrying frames for everything else - and with it the session
      // announcement, availability recovery and the host's death-streak
      // clearance.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        // Not one frame is delivered on that stream, for the whole test.
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "re-reaches ready after a reconnect without the replayed stream speaking, and fires availability recovery once per boundary",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(1);

        // The reconnect a resumed device performs. The replay goes out and the
        // host has nothing to send on it - which is the ordinary case for an
        // event-only subscription, and must not be an outage.
        session.forceReconnect("test-resume");
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(2);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps the stall diagnostic as a statement about STREAMS: it names the silent one while the session reads ready",
    async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const stallArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === RESTORE_STALL_LOG_AFTER_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // Armed by the attach, not by a blocked boundary: the session is ready
        // and the diagnostic is still watching what the streams do.
        await vi.waitFor(
          () => expect(stallArms().length).toBeGreaterThan(0),
          WAIT,
        );
        const armedStall = stallArms()[stallArms().length - 1][0] as () => void;

        warnSpy.mockClear();
        armedStall();
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const line = String(warnSpy.mock.calls[0][0]);
        expect(line).toContain(
          `cursor.subscribe#${relay.subscribeStreamIds[0]}`,
        );
        // The line reports a stream, and must not restate it as a session
        // verdict - the session is ready, as the same tick proves.
        expect(line).not.toContain("not ready");
        expect(session.isReady()).toBe(true);

        // A frame ends that stream's silence, and the same callback goes quiet.
        warnSpy.mockClear();
        const [firstChunk] = buildChunkFrames(relay.subscribeStreamIds[0]);
        relay.deliverToClient(await relay.encryptFrame(firstChunk));
        await vi.waitFor(
          () => expect(session.pendingReassemblyCount).toBe(1),
          WAIT,
        );
        armedStall();
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not cross the boundary when the host leg detached before the ack landed - no announcement, no probation, no recovery",
    async () => {
      // The interleave: the host's `openAck` decrypt is awaited while relay
      // control frames dispatch synchronously, so a `host_detached` can land
      // between the ack and this crossing. Announcing there would pin the
      // host's lease `ready` and suppress its death evidence for a host whose
      // leg is gone - and publish a recovery that `isReady()` denies in the
      // same tick.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(1);

        relay.sendHostAttachment("host_detached");
        expect(session.isReady()).toBe(false);
        // The re-attach out of detached is a FULL one (the host discarded its
        // Noise state), so readiness returns through a fresh generation's ack
        // and announces exactly once more - never twice for one recovery.
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(2);
        await vi.waitFor(() => expect(relay.errors).toEqual([]), WAIT);
        expect(recoveredEvents).toBe(2);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not announce when the host leg detaches between the open frame and its ack",
    async () => {
      // The exact interleave the boundary's `hostAttached` term exists for.
      // The ack's decrypt is awaited while relay control frames dispatch
      // synchronously, so a `host_detached` can land in that window. Crossing
      // anyway would announce a live session for a host whose leg is gone -
      // and an announcement pins that host's lease `ready` and suppresses its
      // death evidence until it is retracted.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const evidence = new RecordingEvidence();
      // `handleOpenAck` publishes the host's methods to the negotiated-manifest
      // registry before anything else it does, so the registry is the
      // observable for "the ack was ACCEPTED".
      resetNegotiatedManifests();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence,
      });
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      try {
        // Freeze the attach with the `open` on the wire and no ack yet.
        relay.stallOpens = true;
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        expect(session.isReady()).toBe(false);

        // A parked request is settled by the park itself (`onHostDetached`,
        // pre-ready) with the retryable pre-send failure that names the
        // reason. Anything that RESOLVED here would mean the session had
        // dispatched work at a host that cannot receive it.
        const parked: unknown = session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );

        // The host's leg goes while the ack is still in flight.
        relay.sendHostAttachment("host_detached");
        await relay.releaseStalledOpens();
        const parkedError = await parked;
        expect(parkedError).toBeInstanceOf(RetryableTransportError);
        expect(String(parkedError)).toContain(
          "Remote host is detached from the relay",
        );

        // The ack landed on a connection whose host leg is gone and was
        // REFUSED: the phase stays `opening`, so the host's methods are not
        // published, nothing is announced, no recovery is published, and
        // readiness stays false. The park has reported exactly one no-host
        // refusal for this generation (the cadence continues from there).
        // The ack's decrypt is asynchronous and a refused ack produces nothing
        // to wait for, so the negative assertions run after a settle long
        // enough for an ACCEPTED ack to have published (an accepted empty
        // manifest records an empty set, so `null` is the refusal).
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(getNegotiatedHostMethods("host-1")).toBeNull();
        expect(session.isReady()).toBe(false);
        expect(recoveredEvents).toBe(0);
        expect(evidence.callsNamed("sessionEstablished")).toEqual([]);
        expect(
          evidence
            .callsNamed("reportDialHostAbsent")
            .map((call) => call.attemptId.replace(/^.*#/, "")),
        ).toEqual(["1-no-host-1"]);

        // The host coming back is a FULL re-attach (it discarded its Noise
        // state), and THAT crossing announces - exactly once, publishing the
        // host's methods once.
        relay.stallOpens = false;
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(getNegotiatedHostMethods("host-1")).not.toBeNull();
        expect(recoveredEvents).toBe(1);
        expect(evidence.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps the ladder reset behind the probation dwell: the boundary arms it, and only its expiry forgives the streak",
    async () => {
      // The anchor moved; the REWARD did not. Reaching ready proves a session
      // was established, not that it is healthy - so the recovery line, which
      // the dial log emits only when the ladder is actually forgiven, must
      // wait for the dwell rather than for the boundary.
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const infoSpy = vi
        .spyOn(console, "info")
        .mockImplementation(() => undefined);
      const probationArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === RECONNECT_STABLE_RESET_MS,
        );
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        // Force a real failure streak, then recover: the reattach crosses the
        // boundary and arms probation, and the streak is still unforgiven.
        relay.dropCurrentConnection();
        await vi.waitFor(() => expect(session.isReady()).toBe(false), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        await vi.waitFor(
          () => expect(probationArms().length).toBeGreaterThan(0),
          WAIT,
        );
        const armedProbation = probationArms()[
          probationArms().length - 1
        ][0] as () => void;

        infoSpy.mockClear();
        const recoveryLines = (): string[] =>
          infoSpy.mock.calls
            .map((call) => String(call[0]))
            .filter((line) => line.includes("recovered after"));
        // Ready, but the dwell has not elapsed: nothing is forgiven yet.
        expect(recoveryLines()).toEqual([]);

        // Firing the armed probation is what forgives it.
        armedProbation();
        expect(recoveryLines()).toHaveLength(1);
      } finally {
        infoSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession reassembly progress watchdog", () => {
  it(
    "reopens a stream whose transfer stops after its first chunk - stream-local, on a fresh id, with the session staying ready",
    async () => {
      // The state this pins: first-chunk evidence published ready, then no
      // further chunk ever arrives. No other deadline can see it - any
      // inbound frame clears the socket's awaiting state, and a relay that
      // keeps answering pings feeds the idle deadline forever - so the
      // watchdog's expiry is the only verdict, and it must stay stream-local.
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const watchdogArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const staleId = relay.subscribeStreamIds[0];
        const [firstChunk] = buildChunkFrames(staleId);
        relay.deliverToClient(await relay.encryptFrame(firstChunk));
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(1), WAIT);
        const dialsBefore = relay.openBearers.length;

        // Fire the armed deadline (suite idiom for long timers). The verdict:
        // abandon + tombstone the old id, CLOSE it host-side, resubscribe
        // fresh - and the SESSION stays ready throughout, because the rest of
        // the mux is provably fine.
        (watchdogArms()[0][0] as () => void)();
        expect(session.isReady()).toBe(true);
        await vi.waitFor(
          () => expect(relay.closesSent).toContain(staleId),
          WAIT,
        );
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const replacementId = relay.subscribeStreamIds[1];
        expect(replacementId).not.toBe(staleId);
        // Stream-local means NO session churn: no redial happened.
        expect(relay.openBearers).toHaveLength(dialsBefore);
        expect(
          warnSpy.mock.calls.some((call) =>
            String(call[0]).includes("no reassembly progress"),
          ),
        ).toBe(true);

        // The recovery must be a LOOP, not a single shot: the replacement
        // subscribe armed a first-evidence deadline of its own at send time,
        // so an upstream stall that answers the fresh id with NOTHING gets
        // judged again - another CLOSE, another fresh id - with the session
        // ready and free of redial churn throughout.
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(2), WAIT);
        (watchdogArms()[1][0] as () => void)();
        await vi.waitFor(
          () => expect(relay.closesSent).toContain(replacementId),
          WAIT,
        );
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(3),
          WAIT,
        );
        expect(relay.subscribeStreamIds[2]).not.toBe(staleId);
        expect(relay.subscribeStreamIds[2]).not.toBe(replacementId);
        expect(session.isReady()).toBe(true);
        expect(relay.openBearers).toHaveLength(dialsBefore);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "leaves a retryable-FATAL reopen unarmed - an event-only method is never churned through zero-evidence CLOSE/resubscribe cycles",
    async () => {
      // The first-evidence deadline's license is STALL provenance (the
      // resolver provably emitted, then stopped mid-message). A stream that
      // reaches the reopen regime through a retryable FATAL has no such
      // proof - its method may legitimately emit nothing on subscribe - so
      // its replacement subscribe must not be judged for silence, or a
      // healthy event-only stream would CLOSE/resubscribe forever.
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const watchdogArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      let delivered = 0;
      stream.onServerFrame(() => {
        delivered += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const originalId = relay.subscribeStreamIds[0];
        const [seedFirst, seedLast] = buildChunkFrames(originalId);
        relay.deliverToClient(await relay.encryptFrame(seedFirst));
        relay.deliverToClient(await relay.encryptFrame(seedLast));
        await vi.waitFor(() => expect(delivered).toBe(1), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const armsAfterDelivery = watchdogArms().length;

        // A retryable per-stream FATAL re-keys the stream and re-subscribes
        // it on the reopen backoff - a host that ANSWERS, not one that
        // stalled.
        await relay.sendStreamFatal(originalId, retryableDropDetails());
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        expect(relay.subscribeStreamIds[1]).not.toBe(originalId);
        // The replacement subscribe armed NO first-evidence deadline...
        expect(watchdogArms()).toHaveLength(armsAfterDelivery);
        // ...and firing every arm recorded so far judges nothing: no CLOSE,
        // no churned third subscribe, the quiet stream simply waits.
        for (const call of watchdogArms()) {
          (call[0] as () => void)();
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(relay.closesSent).toEqual([]);
        expect(relay.subscribeStreamIds).toHaveLength(2);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "retires the old row incomplete on a retryable-FATAL re-key, counts no reconnect on either row, and leaves the session's own reconnect counter untouched",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      expect(session.enableTrafficAccounting()).toBe(true);
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      let delivered = 0;
      stream.onServerFrame(() => {
        delivered += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const originalId = relay.subscribeStreamIds[0];
        const [seedFirst, seedLast] = buildChunkFrames(originalId);
        relay.deliverToClient(await relay.encryptFrame(seedFirst));
        relay.deliverToClient(await relay.encryptFrame(seedLast));
        await vi.waitFor(() => expect(delivered).toBe(1), WAIT);

        // A retryable per-stream FATAL re-keys the stream: the OLD id's row
        // must retire incomplete, and the replacement must open its OWN row
        // - not resume the old one.
        await relay.sendStreamFatal(originalId, retryableDropDetails());
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const replacementId = relay.subscribeStreamIds[1];
        if (replacementId === undefined) {
          throw new Error("expected the re-keyed replacement subscribe");
        }

        const snapshot = session.readTrafficSnapshot();
        if (snapshot === null) {
          throw new Error("expected traffic accounting to be enabled");
        }
        const oldRow = snapshot.streams.find(
          (row) => row.streamId === originalId,
        );
        const newRow = snapshot.streams.find(
          (row) => row.streamId === replacementId,
        );
        if (oldRow === undefined || newRow === undefined) {
          throw new Error("expected both the retired and replacement rows");
        }
        expect(oldRow.incomplete).toBe(true);
        expect(oldRow.reconnects).toBe(0);
        expect(newRow.incomplete).toBe(false);
        // A per-stream re-key is not a CONNECTION drop: the socket never
        // dropped, so the session-level reconnect counter - the one
        // `connectionLost()` alone feeds - must stay at zero.
        expect(snapshot.reconnects).toBe(0);

        const streamBytes = snapshot.streams.reduce(
          (total, row) => total + row.ciphertextBytes,
          0,
        );
        const streamFrames = snapshot.streams.reduce(
          (total, row) => total + row.frames,
          0,
        );
        expect(
          snapshot.relayTextBytes +
            snapshot.noiseHandshakeBytes +
            snapshot.unclassifiedBinaryBytes +
            streamBytes,
        ).toBe(snapshot.receivedBytes);
        expect(
          snapshot.relayTextFrames +
            snapshot.noiseHandshakeFrames +
            snapshot.unclassifiedBinaryFrames +
            streamFrames,
        ).toBe(snapshot.receivedFrames);
      } finally {
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "moves the stall license through a retryable-FATAL re-key - the verdict answers one attempt, not the stream's proven stall",
    async () => {
      // stall -> licensed replacement B -> host answers B with a retryable
      // FATAL -> replacement C. The FATAL proves attempt B was heard; it
      // says nothing about C, and the stream's stall provenance (its
      // resolver emitted, then stopped) is the stronger prior fact - so C's
      // subscribe must still carry the first-evidence deadline, and zero
      // evidence on C is judged like any other stall hop.
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const watchdogArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const originalId = relay.subscribeStreamIds[0];
        const [firstChunk] = buildChunkFrames(originalId);
        relay.deliverToClient(await relay.encryptFrame(firstChunk));
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(1), WAIT);
        const dialsBefore = relay.openBearers.length;

        // Stall verdict: original id -> licensed replacement B.
        (watchdogArms()[0][0] as () => void)();
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const idB = relay.subscribeStreamIds[1];
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(2), WAIT);

        // The host ANSWERS B with a retryable FATAL: re-key to C, license
        // moving with it - C's subscribe arms.
        await relay.sendStreamFatal(idB, retryableDropDetails());
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(3),
          WAIT,
        );
        const idC = relay.subscribeStreamIds[2];
        expect(idC).not.toBe(idB);
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(3), WAIT);

        // Zero evidence on C: judged - CLOSE(C), fresh D - session ready and
        // undialed throughout.
        (watchdogArms()[2][0] as () => void)();
        await vi.waitFor(() => expect(relay.closesSent).toContain(idC), WAIT);
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(4),
          WAIT,
        );
        expect(relay.subscribeStreamIds[3]).not.toBe(idC);
        expect(session.isReady()).toBe(true);
        expect(relay.openBearers).toHaveLength(dialsBefore);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "judges only the silent stream - a sibling's completed transfer retires its arm, and firing that stale arm is inert",
    async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const watchdogArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamA = session.subscribe("cursor.subscribe", { cursor: null });
      const streamB = session.subscribe("cursor.subscribe", { cursor: null });
      let deliveredA = 0;
      streamA.onServerFrame(() => {
        deliveredA += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [idA, idB] = relay.subscribeStreamIds;
        // A completes (arm raised by chunk 1, retired by chunk 2); B stalls
        // after its first chunk (arm stays).
        const [aFirst, aLast] = buildChunkFrames(idA);
        relay.deliverToClient(await relay.encryptFrame(aFirst));
        const [bFirst] = buildChunkFrames(idB);
        relay.deliverToClient(await relay.encryptFrame(bFirst));
        relay.deliverToClient(await relay.encryptFrame(aLast));
        await vi.waitFor(() => expect(deliveredA).toBe(1), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(2), WAIT);

        // Fire EVERY recorded arm, in order. A's is retired (its message
        // completed) and must do nothing; B's is live and must reopen B only.
        for (const call of watchdogArms()) {
          (call[0] as () => void)();
        }
        await vi.waitFor(() => expect(relay.closesSent).toContain(idB), WAIT);
        expect(relay.closesSent).not.toContain(idA);
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(3),
          WAIT,
        );
        expect(relay.subscribeStreamIds[2]).not.toBe(idA);
        expect(relay.subscribeStreamIds[2]).not.toBe(idB);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        streamA.close();
        streamB.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a forced reconnect mid-partial retires the old generation's arm - the next attach earns its own evidence and no stale verdict fires",
    async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const watchdogArms = () =>
        setTimeoutSpy.mock.calls.filter(
          (call) => call[1] === REASSEMBLY_PROGRESS_TIMEOUT_MS,
        );
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      let delivered = 0;
      stream.onServerFrame(() => {
        delivered += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        // Chunk 1 arms the watchdog mid-partial...
        const [firstChunk] = buildChunkFrames(relay.subscribeStreamIds[0]);
        relay.deliverToClient(await relay.encryptFrame(firstChunk));
        await vi.waitFor(() => expect(watchdogArms()).toHaveLength(1), WAIT);

        // ...and the forced drop retires it with the connection.
        session.forceReconnect("test-resume");
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const replayId = relay.subscribeStreamIds[1];
        const [replayFirst, replayLast] = buildChunkFrames(replayId);
        relay.deliverToClient(await relay.encryptFrame(replayFirst));
        relay.deliverToClient(await relay.encryptFrame(replayLast));
        await vi.waitFor(() => expect(delivered).toBe(1), WAIT);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // Fire every recorded arm from BOTH generations: all retired or
        // completed, so none may close a stream or force a resubscribe.
        const subscribesBefore = relay.subscribeStreamIds.length;
        for (const call of watchdogArms()) {
          (call[0] as () => void)();
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(relay.closesSent).toEqual([]);
        expect(relay.subscribeStreamIds).toHaveLength(subscribesBefore);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        setTimeoutSpy.mockRestore();
        stream.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession per-stream inbound error routing", () => {
  it(
    "fails only the corrupted stream on a chunk-sequence mismatch - the session stays ready and an untouched sibling stream keeps working",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamA = session.subscribe("cursor.subscribe", { cursor: null });
      const streamB = session.subscribe("cursor.subscribe", { cursor: null });
      let streamAClosedReason: StreamCloseReason | null = null;
      streamA.onStatusChange((status, reason) => {
        if (status === "closed") {
          streamAClosedReason = reason;
        }
      });
      let streamBDelivered: StreamFrameEnvelope | null = null;
      streamB.onServerFrame((envelope) => {
        streamBDelivered = envelope;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [streamIdA, streamIdB] = relay.subscribeStreamIds;

        // Stream A: a corrupt chunk sequence - a valid CHUNK_FIRST followed
        // by a continuation whose `seq` skips ahead (must be 1, sent as 5),
        // tripping `ChunkSequenceMismatchError` (a `ChunkReassemblyError`
        // subclass) on THIS stream only.
        const bodyA = encodeMuxMessageBody(
          { kind: "snapshot", hasBinaryPayload: true },
          new TextEncoder().encode("x".repeat(200)),
        );
        const half = Math.ceil(bodyA.length / 2);
        const firstFrame: EncodeMuxFrameInput = {
          type: MuxFrameType.STREAM_FRAME,
          streamId: streamIdA,
          seq: 0,
          qos: QosClass.INTERACTIVE,
          chunked: true,
          chunkFirst: true,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: bodyA.subarray(0, half),
        };
        const skippedFrame: EncodeMuxFrameInput = {
          type: MuxFrameType.STREAM_FRAME,
          streamId: streamIdA,
          seq: 5,
          qos: QosClass.INTERACTIVE,
          chunked: true,
          chunkFirst: false,
          chunkLast: true,
          compressed: false,
          json: null,
          binary: bodyA.subarray(half),
        };
        const sealedFirst = await relay.encryptFrame(firstFrame);
        const sealedSkipped = await relay.encryptFrame(skippedFrame);
        relay.deliverToClient(sealedFirst);
        relay.deliverToClient(sealedSkipped);

        await vi.waitFor(
          () => expect(streamAClosedReason).not.toBeNull(),
          WAIT,
        );
        expect(streamAClosedReason).toEqual({
          kind: "fatalError",
          signInVerdict: null,
          details: expect.objectContaining({
            code: "STREAM_CHUNK_REASSEMBLY_FAILED",
          }),
        });
        // The Noise decrypt succeeded - only THIS stream is condemned; the
        // session itself must not have been dropped/reconnected over it.
        expect(session.isClosed()).toBe(false);
        expect(relay.openBearers).toHaveLength(1);

        // Stream B, never touched by the corruption, still delivers a
        // perfectly normal frame afterward - proving the shared connection
        // (and this stream's own reassembly state) survived stream A's fatal
        // untouched.
        const normalEnvelope = { kind: "snapshot", hasBinaryPayload: false };
        await relay.sendStreamFrame(
          streamIdB,
          normalEnvelope,
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(streamBDelivered).not.toBeNull(), WAIT);
        expect(streamBDelivered).toEqual(normalEnvelope);
        // `isReady()` requires every LIVE subscription to have delivered at
        // least one frame (Architecture's ready-boundary evidence): stream A
        // was condemned and dropped out of `subscriptions` on its fatal, and
        // stream B just delivered its first frame above - so the boundary is
        // reached only now, which is itself further proof the connection
        // never reconnected (a reconnect would have re-armed a NEW
        // generation and required B to be resubscribed AND re-delivered).
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        streamB.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "fails only the corrupted stream on an undecodable COMPRESSED frame - a deterministic mis-encode must not become a reconnect loop",
    async () => {
      // The asymmetry this closes. `inflateFramePayload` throws
      // `MuxFrameDecodeError`, which the per-stream router did not recognise,
      // so one malformed compressed frame tore down the whole session - and a
      // peer that mis-encodes DETERMINISTICALLY then loops: drop, reconnect,
      // re-request the same body, fail again. That loop is what per-stream
      // routing exists to prevent, and it is the exact failure shape this
      // epic's ruling rules out.
      //
      // Safe to route per-stream because the fault is provably confined to one
      // stream by the time it is thrown: `decodeMuxFrame` already parsed the
      // header OUTSIDE this try (a header fault has no stream to blame and
      // stays session-fatal), the Noise decrypt already succeeded, and
      // `inflateFramePayload` is a pure per-frame function - raw deflate with
      // a fresh output buffer, holding no state across frames or streams that
      // a bad payload could poison.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamA = session.subscribe("cursor.subscribe", { cursor: null });
      const streamB = session.subscribe("cursor.subscribe", { cursor: null });
      let streamAClosedReason: StreamCloseReason | null = null;
      streamA.onStatusChange((status, reason) => {
        if (status === "closed") {
          streamAClosedReason = reason;
        }
      });
      let streamBDelivered: StreamFrameEnvelope | null = null;
      streamB.onServerFrame((envelope) => {
        streamBDelivered = envelope;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [streamIdA, streamIdB] = relay.subscribeStreamIds;

        // A frame FLAGGED compressed whose payload is not a valid deflate
        // stream: a well-formed 4-byte plaintext-length header (so it clears
        // the length and bound checks) followed by bytes `inflateSync` cannot
        // decode. This is the mis-encoding shape, not a truncation.
        const corrupt = new Uint8Array(4 + 8);
        new DataView(corrupt.buffer).setUint32(0, 64);
        corrupt.set([9, 9, 9, 9, 9, 9, 9, 9], 4);
        const corruptFrame: EncodeMuxFrameInput = {
          type: MuxFrameType.STREAM_FRAME,
          streamId: streamIdA,
          seq: 0,
          qos: QosClass.BULK,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: true,
          json: null,
          binary: corrupt,
        };
        relay.deliverToClient(await relay.encryptFrame(corruptFrame));

        await vi.waitFor(
          () => expect(streamAClosedReason).not.toBeNull(),
          WAIT,
        );
        expect(streamAClosedReason).toEqual({
          kind: "fatalError",
          signInVerdict: null,
          details: expect.objectContaining({
            code: "STREAM_BODY_DECODE_FAILED",
          }),
        });

        // The loop this prevents, asserted as the absence of a redial: the
        // session was never dropped, so the host never saw a second `open`.
        expect(session.isClosed()).toBe(false);
        expect(relay.openBearers).toHaveLength(1);

        // And the sibling stream, which shares the connection and the
        // reassembler, is untouched.
        const normalEnvelope = { kind: "snapshot", hasBinaryPayload: false };
        await relay.sendStreamFrame(
          streamIdB,
          normalEnvelope,
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(streamBDelivered).not.toBeNull(), WAIT);
        expect(streamBDelivered).toEqual(normalEnvelope);
        expect(session.isReady()).toBe(true);
        expect(relay.openBearers).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        streamB.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "fails the SESSION, not the stream, on a compressed frame that inflates past its declaration",
    async () => {
      // The other half of the asymmetry the neighbour above closes. Both
      // frames are flagged compressed and both fail to decode, but they are
      // NOT the same fault: the neighbour's payload is bytes `inflateSync`
      // cannot decode at all ("failed to inflate"), which stays per-stream.
      // This one decodes CLEANLY but produces far more plaintext than its
      // own declared length promised - the one inbound fault
      // `failStreamOnInboundError` does NOT route per-stream
      // (`MuxFrameOverExpansionError`, chunking.ts), because by the time it
      // is caught the receiver has already paid for the whole real
      // expansion once. The caller re-throws, and the inbound IIFE's
      // `.catch` sends it through `handleConnectionLost(..., "inbound-decode
      // -failed", "host-transport-plane")` - a full connection drop and
      // redial, not a per-stream fatal.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const streamA = session.subscribe("cursor.subscribe", { cursor: null });
      const streamB = session.subscribe("cursor.subscribe", { cursor: null });
      let streamAClosedReason: StreamCloseReason | null = null;
      streamA.onStatusChange((status, reason) => {
        if (status === "closed") {
          streamAClosedReason = reason;
        }
      });
      let streamBClosedReason: StreamCloseReason | null = null;
      streamB.onStatusChange((status, reason) => {
        if (status === "closed") {
          streamBClosedReason = reason;
        }
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [streamIdA] = relay.subscribeStreamIds;

        // A frame FLAGGED compressed whose declared plaintext length clears
        // BOTH bound checks in `inflateFramePayload` - well under
        // `BULK_CHUNK_SIZE_BYTES`, and strictly larger than the compressed
        // payload's own byte length, so a genuine-looking header - but whose
        // REAL inflated size is the whole megabyte of zeros this deflates:
        // ~1000x the declaration. Highly compressible input keeps the
        // compressed bytes tiny so the forged declared length can stay small
        // too; only the genuine inflate exposes the mismatch.
        const deflated = deflateSync(new Uint8Array(1024 * 1024), {
          level: 6,
        });
        const declaredPlainLength = 4 + deflated.length + 1;
        const overExpandingPayload = new Uint8Array(4 + deflated.length);
        new DataView(overExpandingPayload.buffer).setUint32(
          0,
          declaredPlainLength,
        );
        overExpandingPayload.set(deflated, 4);
        const overExpandingFrame: EncodeMuxFrameInput = {
          type: MuxFrameType.STREAM_FRAME,
          streamId: streamIdA,
          seq: 0,
          qos: QosClass.BULK,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: true,
          json: null,
          binary: overExpandingPayload,
        };
        relay.deliverToClient(await relay.encryptFrame(overExpandingFrame));

        // The connection-lost path, observed the way this suite observes it
        // elsewhere (the availability-recovered reconnect case above): a
        // redial puts a SECOND bearer on `openBearers`. Nothing routes this
        // per-stream - if this stayed at 1 the production change had
        // regressed to the neighbour's per-stream route instead.
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
        expect(relay.openGrants).toEqual(["valid-token", "valid-token"]);

        // Neither logical stream was condemned - it is the SHARED CONNECTION
        // that dropped and redialled, not stream A specifically (which is
        // what the neighbour's per-stream routing would have done instead).
        expect(streamAClosedReason).toBeNull();
        expect(streamBClosedReason).toBeNull();
        expect(session.isClosed()).toBe(false);
        expect(relay.errors).toEqual([]);
      } finally {
        streamA.close();
        streamB.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // An "over-cap sequence via a shrunk-cap reassembler" sub-case
  // (`MuxMessageSizeError` routing) is intentionally NOT covered here.
  // `RemoteSession` constructs the client-side `ActiveConnection.reassembler`
  // as a fixed `new ChunkReassembler(undefined)` (remote-session.ts) with no
  // seam for a test to inject a smaller `maxMessageBytes` cap for one session
  // under test. Exercising `MuxMessageSizeError` routing honestly would
  // require either genuinely exceeding `MAX_MUX_MESSAGE_BYTES` (512 MiB - not
  // viable in a unit test) or adding an injection seam to `RemoteSession`,
  // which this task's brief forbids touching. Skipped; flagged for whoever
  // owns that seam decision.
});

describe("RemoteSession WORKTREE_BUSY holder preservation", () => {
  const statusContract = defineRpcContract({
    method: "host.status",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ ready: z.boolean() }),
  });
  const statusRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
      "host.status": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: statusContract,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  const holders = [
    {
      ownerRef: {
        epicId: "epic-1",
        ownerKind: "chat" as const,
        ownerId: "chat-1",
      },
      holdKind: "chat-turn" as const,
      activity: "working" as const,
      label: "Chat is mid-turn",
    },
  ];

  it(
    "keeps holders on a WORKTREE_BUSY unary error",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryError = {
        code: "WORKTREE_BUSY",
        message: "in use",
        holders,
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).toMatchObject({
          code: "WORKTREE_BUSY",
          message: "in use",
        });
        expect((error as HostRpcError).holders).toEqual(holders);
      } finally {
        session.close();
      }
    },
    WAIT.timeout,
  );

  it(
    "leaves holders null when a WORKTREE_BUSY envelope omits them",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryError = {
        code: "WORKTREE_BUSY",
        message: "in use",
        holders: undefined,
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRpcError);
        expect((error as HostRpcError).holders).toBeNull();
      } finally {
        session.close();
      }
    },
    WAIT.timeout,
  );

  it(
    "rejects a WORKTREE_BUSY mux error with malformed holders promptly, keeping code/message",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryError = {
        code: "WORKTREE_BUSY",
        message: "in use",
        holders: [{ not: "a holder" }],
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).not.toBeInstanceOf(HostTransportFailureError);
        expect(error).toMatchObject({
          code: "WORKTREE_BUSY",
          message: "in use",
        });
        expect((error as HostRpcError).holders).toBeNull();
      } finally {
        session.close();
      }
    },
    WAIT.timeout,
  );

  it(
    "still accepts a non-busy mux error whose holders field is malformed",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryError = {
        code: "RPC_ERROR",
        message: "resolver failed",
        holders: [{ not: "a holder" }],
      };
      const lease = new MutableBearerLease("token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).toBeInstanceOf(HostRpcError);
        expect(error).not.toBeInstanceOf(HostTransportFailureError);
        expect(error).toMatchObject({
          code: "RPC_ERROR",
          message: "resolver failed",
        });
        expect((error as HostRpcError).holders).toBeNull();
      } finally {
        session.close();
      }
    },
    WAIT.timeout,
  );
});

describe("RemoteSession pending-unary FATAL rejection (S3)", () => {
  // A host-side per-stream FATAL for a still-pending unary request must
  // reject the caller promptly - not after the 30s unary timeout - and must
  // CLOSE the stream back to the host so it stops producing for an id this
  // side has already tombstoned. Mirrors `failStreamOnInboundError`'s
  // `rejectUnary` path, exercised here through a REAL stream-scoped FATAL
  // frame instead of a reassembly error.
  const statusContract = defineRpcContract({
    method: "host.status",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ ready: z.boolean() }),
  });
  const statusRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
      "host.status": {
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: statusContract, upgradeFromPreviousVersion: null },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  const usageSummaryContract = defineRpcContract({
    method: "host.usage.summary",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: z.object({}),
    responseSchema: z.object({ completed: z.boolean() }),
  });
  const usageSummaryRegistry: VersionedRpcRegistry =
    defineFloorAwareVersionedRpcRegistry(["host.usage.summary"] as const, {
      "host.usage.summary": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: usageSummaryContract,
              upgradeFromPreviousVersion: null,
            },
          },
          downgradePathsFromLatest: {},
        },
      },
    });

  it(
    "lets host.usage.summary answer at 45s with its extended 90s response budget",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      relay.sendOptionalRpc = true;
      relay.optionalRpcManifest = {
        "host.usage.summary": { major: 1, minor: 0 },
      };
      relay.unaryResult = { completed: true };
      relay.unaryResponseDelayMs = 45_000;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: usageSummaryRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const pending = session.sendUnary(
          "host.usage.summary",
          {},
          null,
          null,
          null,
          90_000,
          false,
          null,
        );
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(45_000);
        await expect(pending).resolves.toEqual({ completed: true });
        expect(relay.unaryResponses).toHaveLength(1);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps an ordinary remote unary on the 30s default timeout",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.unaryResult = { ready: true };
      relay.unaryResponseDelayMs = 45_000;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const pending = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        const settled = pending.then(
          () => null,
          (reason: unknown) => reason,
        );
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        const error: unknown = await settled;
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(relay.unaryResponses).toHaveLength(0);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  // The caller's response budget has to reach the remote unary TIMER, not just
  // the messenger. It used to be dropped on the reasoning that the mux session
  // owns its own response-wait semantics - so a method sized for a slow
  // host-side probe (`host.getRateLimitUsage` allows ~180s) was silently cut
  // off at the shared 30s default on every REMOTE host, while the local
  // transport honored it.
  it(
    "arms the unary timer with the CALLER's budget, not the shared default",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      // The host never answers; only the timer can settle these.
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // A budget far BELOW the 30s default, so only a timer that honors the
        // argument can fire this fast.
        const budgeted = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          60,
          false,
          null,
        );
        // The positive control: same request, no budget. If the argument were
        // still ignored, both would behave identically - and this one must NOT
        // settle inside the window, or the assertion above proves nothing.
        const defaulted = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        let defaultedSettled = false;
        void defaulted.then(
          () => {
            defaultedSettled = true;
          },
          () => {
            defaultedSettled = true;
          },
        );

        const error: unknown = await budgeted.then(
          () => null,
          (reason: unknown) => reason,
        );
        expect((error as HostRpcError).message).toContain(
          "timed out awaiting a response",
        );
        // Dispatched-but-unheard, not a delivered answer. A caller that can
        // recover from an unheard read (the rate-limit queue collects the
        // host's gauge cache shortly after) can only do so if it can TELL, and
        // a plain `HostRpcError` reads as an answer. Same line `WsRpcClient`
        // draws once the request is on the wire.
        expect(error).toBeInstanceOf(HostTransportFailureError);
        // ...but still NOT retryable: the host may already have applied it, so
        // nothing should resend on its own.
        expect(error).not.toBeInstanceOf(RetryableTransportError);
        expect(defaultedSettled).toBe(false);
      } finally {
        session.close();
      }
    },
    WAIT.timeout,
  );

  // The catalog allowance (`CATALOG_LIST_RESPONSE_TIMEOUT_MS`, 210_000 in
  // gui-app) is a budget LONGER than the shared default. The transport has to
  // keep the request pending past 30s when asked to, and still fail it at the
  // budget it was given. Driven on `host.status` because the timer is
  // method-agnostic and this fixture registers only that method.
  it(
    "keeps a request with a 210s budget pending past the 30s default, and fails it at the budget",
    async () => {
      vi.useFakeTimers();
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const startedAt = Date.now();
        const catalogBudgetMs = 210_000;
        const budgeted = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          catalogBudgetMs,
          false,
          null,
        );
        const defaulted = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        // Observe the unbudgeted rejection as it happens, not after the clock
        // has already advanced past it.
        const defaultOutcome: Promise<unknown> = defaulted.then(
          () => null,
          (reason: unknown) => reason,
        );
        let budgetedSettled = false;
        void budgeted.then(
          () => {
            budgetedSettled = true;
          },
          () => {
            budgetedSettled = true;
          },
        );

        // WebCrypto and the serial scheduler must finish sending BOTH calls
        // before the response clock jumps. Polling retains its 10s setup budget.
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(2),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(
          startedAt + UNARY_RESPONSE_TIMEOUT_MS + 1_000 - Date.now(),
        );
        const defaultError = await defaultOutcome;
        expect(String(defaultError)).toContain("timed out awaiting a response");
        // 31s in: the unbudgeted request has failed, the budgeted one has not.
        expect(budgetedSettled).toBe(false);

        // Still pending one second before its own budget: the transport
        // honours the 210s allowance, not some shorter fixed bound.
        await vi.advanceTimersByTimeAsync(
          startedAt + catalogBudgetMs - 1_000 - Date.now(),
        );
        expect(budgetedSettled).toBe(false);

        await vi.advanceTimersByTimeAsync(2_000);
        const budgetedError: unknown = await budgeted.then(
          () => null,
          (reason: unknown) => reason,
        );
        expect(String(budgetedError)).toContain(
          "timed out awaiting a response",
        );
        expect(budgetedError).toBeInstanceOf(HostTransportFailureError);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "rejects the pending sendUnary promptly with the FATAL's code, and the client CLOSEs the stream",
    async () => {
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      // The harness must NOT auto-answer this REQUEST - the whole point is
      // that the host abandons it with a stream-scoped FATAL instead.
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const pending = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.unaryRequests[0]?.streamId;
        if (streamId === undefined) {
          throw new Error("no REQUEST recorded");
        }

        await relay.sendStreamFatal(streamId, {
          code: "RPC_ERROR",
          reason: "host abandoned the request mid-flight",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });

        // Settles well inside a normal `await` - nowhere near the 30s unary
        // timeout, which this pins is NOT what settled the promise.
        const error: unknown = await pending.then(
          () => null,
          (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(HostRpcError);
        expect((error as HostRpcError).fatalDetails?.code).toBe("RPC_ERROR");

        // The client tells the host it is done with the stream - the host
        // must not keep producing/pacing for an id this side already
        // tombstoned. The host tombstoned the id itself when it sent the
        // FATAL, so its R-2 ingest DROPS this CLOSE rather than processing
        // it - the drop record is the evidence the client sent it at all.
        await vi.waitFor(
          () =>
            expect(
              relay.droppedTombstonedFrames.some(
                (frame) =>
                  frame.streamId === streamId &&
                  frame.type === MuxFrameType.CLOSE,
              ),
            ).toBe(true),
          WAIT,
        );
        // The FATAL was stream-scoped, not session-level - the session
        // itself survives untouched.
        expect(session.isClosed()).toBe(false);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession poisoned inbound on a subscription stream (S2 / S4-client)", () => {
  it(
    "fails the poisoned stream and notifies the host (S2), then refuses to resurrect an accumulator for the withheld genuine chunks (S4-client)",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      // A sibling stream, subscribed BEFORE the attack, so it can prove
      // afterward that the poisoned stream's failure stayed local to itself.
      const streamA = session.subscribe("cursor.subscribe", { cursor: null });
      const streamB = session.subscribe("cursor.subscribe", { cursor: null });
      let streamAClosedReason: StreamCloseReason | null = null;
      streamA.onStatusChange((status, reason) => {
        if (status === "closed") {
          streamAClosedReason = reason;
        }
      });
      let streamBDelivered: StreamFrameEnvelope | null = null;
      streamB.onServerFrame((envelope) => {
        streamBDelivered = envelope;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [streamIdA, streamIdB] = relay.subscribeStreamIds;

        // A genuine 3-chunk sequence for stream A. Only the FINAL chunk is
        // delivered first (adversarial reorder - the relay withholds the
        // genuine CHUNK_FIRST and middle chunk) - no CHUNK_FIRST for this
        // streamId has EVER been sent, so `accept()` throws a bare
        // `ChunkReassemblyError` (a continuation with no accumulator at
        // all), not a sequence mismatch.
        const bodyA = encodeMuxMessageBody(
          { kind: "snapshot", hasBinaryPayload: true },
          new TextEncoder().encode("y".repeat(300)),
        );
        const third = Math.ceil(bodyA.length / 3);
        const genuineFrames: EncodeMuxFrameInput[] = [
          {
            type: MuxFrameType.STREAM_FRAME,
            streamId: streamIdA,
            seq: 0,
            qos: QosClass.INTERACTIVE,
            chunked: true,
            chunkFirst: true,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: bodyA.subarray(0, third),
          },
          {
            type: MuxFrameType.STREAM_FRAME,
            streamId: streamIdA,
            seq: 1,
            qos: QosClass.INTERACTIVE,
            chunked: true,
            chunkFirst: false,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: bodyA.subarray(third, 2 * third),
          },
          {
            type: MuxFrameType.STREAM_FRAME,
            streamId: streamIdA,
            seq: 2,
            qos: QosClass.INTERACTIVE,
            chunked: true,
            chunkFirst: false,
            chunkLast: true,
            compressed: false,
            json: null,
            binary: bodyA.subarray(2 * third),
          },
        ];

        // S2: deliver ONLY the final chunk. No accumulator exists for this
        // streamId, so this trips `ChunkReassemblyError` ->
        // `failStreamOnInboundError`.
        const sealedFinal = await relay.encryptFrame(genuineFrames[2]);
        relay.deliverToClient(sealedFinal);

        await vi.waitFor(
          () => expect(streamAClosedReason).not.toBeNull(),
          WAIT,
        );
        expect(streamAClosedReason).toEqual({
          kind: "fatalError",
          signInVerdict: null,
          details: expect.objectContaining({
            code: "STREAM_CHUNK_REASSEMBLY_FAILED",
          }),
        });
        // The failure is communicated to the host, not silently local-only:
        // the client CLOSEs the stream it just condemned.
        await vi.waitFor(
          () => expect(relay.closesSent).toContain(streamIdA),
          WAIT,
        );
        expect(session.pendingReassemblyCount).toBe(0);
        expect(session.isClosed()).toBe(false);

        // S4-client: the relay now delivers the withheld GENUINE start-chunk
        // and middle chunk for the SAME (now-tombstoned) streamId. Pre-R-2
        // this would call `reassembler.accept()` before ever checking
        // whether the streamId already failed, starting a fresh,
        // uncollectable accumulator.
        const closesBeforeReplay = relay.closesSent.length;
        const sealedFirst = await relay.encryptFrame(genuineFrames[0]);
        const sealedMiddle = await relay.encryptFrame(genuineFrames[1]);
        relay.deliverToClient(sealedFirst);
        relay.deliverToClient(sealedMiddle);
        // Give the fire-and-forget `onData` handler a tick to run.
        await Promise.resolve();
        await Promise.resolve();

        // No accumulator got created, and no duplicate CLOSE was sent - the
        // frames were dropped outright as tombstoned.
        expect(session.pendingReassemblyCount).toBe(0);
        expect(relay.closesSent.length).toBe(closesBeforeReplay);
        // The session survived untouched - not force-closed over a single
        // condemned stream.
        expect(session.isClosed()).toBe(false);

        // A sibling stream, subscribed before the attack, still works.
        const normalEnvelope = { kind: "snapshot", hasBinaryPayload: false };
        await relay.sendStreamFrame(
          streamIdB,
          normalEnvelope,
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(streamBDelivered).not.toBeNull(), WAIT);
        expect(streamBDelivered).toEqual(normalEnvelope);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        streamB.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession evidence classification (redesign P1.3 invariant 5)", () => {
  it(
    "an unavailable attach-grant mint (signed out / revoked / authn 5xx) reports exactly one indeterminate, never a refusal",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        grantProvider: () =>
          Promise.resolve({
            kind: "unavailable" as const,
            detail: "authn answered HTTP 500",
            context: "",
          }),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(recorder.calls.length).toBeGreaterThan(0),
          WAIT,
        );

        const indeterminates = recorder.callsNamed("reportDialIndeterminate");
        expect(indeterminates).toHaveLength(1);
        expect(indeterminates[0].hostId).toBe("host-1");
        expect(indeterminates[0].transportKind).toBe("remote-relay");
        // The classification rule's whole point: a credential/authn-plane
        // failure must never be counted as a refusal, or one authn outage
        // would reach the confirmed-death streak on every remote host at
        // once and fail the whole fleet over (module header, transport
        // -evidence.ts).
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a withheld attach reports no outcome at all and asks again after its backoff",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const askedAgain = Promise.withResolvers<void>();
      let asks = 0;
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        grantProvider: () => {
          asks += 1;
          if (asks === 1)
            return Promise.resolve({
              kind: "withheld" as const,
              detail: "host identity unavailable",
            });
          askedAgain.resolve();
          return new Promise<never>(() => undefined);
        },
        evidence: recorder,
      });
      try {
        session.start();
        await askedAgain.promise;

        expect(recorder.calls).toEqual([]);
        expect(relay.attachGrants).toEqual([]);
        expect(session.isClosed()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "an attach whose host identity stops being admitted after its first message is built opens no socket and reports nothing, and the next attach dials",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      let checks = 0;
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        identityAdmitted: () => (checks += 1) > 1,
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        expect(relay.attachGrants).toEqual(["grant-jws"]);
        expect(
          recorder.calls.filter(
            (call) =>
              call.method === "reportDialIndeterminate" ||
              call.method === "reportDialRefusal" ||
              call.method === "reportDialTimeout" ||
              call.method === "reportDialHostAbsent",
          ),
        ).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession evidence retraction on terminal-fatal (redesign P1.3)", () => {
  it(
    "a session that reached ready and then goes terminal-fatal still retracts through sessionLost, and a fresh session's connection-loss refusal is not suppressed afterward",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const established = recorder.callsNamed("sessionEstablished");
        expect(established).toHaveLength(1);
        const announcedSessionId = established[0].sessionId;

        // Drive a genuine terminal-fatal (not a plain drop): a session-level
        // FATAL whose code is neither `retryable` nor `UNAUTHORIZED` stays
        // terminal via `goTerminalFatal`, exactly like the existing
        // "terminal close notification" describe block above.
        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: "INCOMPATIBLE",
          reason: "manifest mismatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);

        const lost = recorder.callsNamed("sessionLost");
        expect(lost).toHaveLength(1);
        expect(lost[0].sessionId).toBe(announcedSessionId);
        expect(lost[0].hostId).toBe("host-1");

        // A fresh session/generation for the SAME host must still be able to
        // produce refusal evidence afterward - proving `teardownConnection`'s
        // retraction really ran and left no phantom "still live" session
        // suppressing later death evidence for this host (module header,
        // `announcedSessionId`).
        const deadFactory: IStreamWebSocketFactory = {
          create: (): StreamWebSocketLike => {
            const socket = new FakeSocket(
              () => undefined,
              () => undefined,
            );
            queueMicrotask(() => {
              socket.onclose?.({ code: 1006, reason: "", wasClean: false });
            });
            return socket;
          },
        };
        const freshSession = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          webSocketFactory: deadFactory,
          evidence: recorder,
        });
        try {
          freshSession.start();
          await vi.waitFor(
            () =>
              expect(
                recorder.callsNamed("reportDialRefusal").length,
              ).toBeGreaterThan(0),
            WAIT,
          );
          const freshRefusals = recorder.callsNamed("reportDialRefusal");
          expect(freshRefusals).toHaveLength(1);
          expect(freshRefusals[0].hostId).toBe("host-1");
        } finally {
          freshSession.close();
        }
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession connection-loss attempt id is distinct from its generation's success id (redesign P1.3)", () => {
  it(
    "the connection-loss refusal after a ready boundary uses a suffixed id, not the dial-success attempt id",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const successes = recorder.callsNamed("reportDialSuccess");
        expect(successes).toHaveLength(1);
        const successAttemptId = successes[0].attemptId;

        relay.dropCurrentConnection();
        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialRefusal").length,
            ).toBeGreaterThan(0),
          WAIT,
        );

        const refusals = recorder.callsNamed("reportDialRefusal");
        expect(refusals).toHaveLength(1);
        const lostAttemptId = refusals[0].attemptId;
        // Not deduped away: reusing the generation's own dial-success id
        // here would collide with the authority's per-attempt-id dedup and
        // swallow the very first refusal after a live session died.
        expect(lostAttemptId).not.toBe(successAttemptId);
        expect(lostAttemptId).toBe(`${successAttemptId}-lost`);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession restart tombstone forwarding (P1.4 / D5 / M1)", () => {
  it(
    "a session-level FATAL carrying restartIntent + retryable:true reports exactly one reportRestartIntent with the right hostId/tombstoneId/expiresAt, and the session reconnects instead of going terminal",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: HOST_RESTARTING_FATAL_CODE,
          reason: "The host is restarting and expects to be back shortly",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
          restartIntent: {
            tombstoneId: "tombstone-c1",
            expiresAt: 1_700_000_000_000,
          },
        });

        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportRestartIntent").length,
            ).toBeGreaterThan(0),
          WAIT,
        );
        const tombstones = recorder.callsNamed("reportRestartIntent");
        expect(tombstones).toHaveLength(1);
        expect(tombstones[0].hostId).toBe("host-1");
        expect(tombstones[0].tombstoneId).toBe("tombstone-c1");
        expect(tombstones[0].expiresAt).toBe(1_700_000_000_000);

        // The session must NOT go terminal - it reconnects, exactly like any
        // other retryable session-fatal.
        expect(session.isClosed()).toBe(false);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each(["update", undefined] as const)(
    "marks existing ready waiters only for update cause %s",
    async (cause) => {
      const relay = new FakeRelayHost();
      relay.stallOpens = true;
      relay.decideOpen = () => ({
        kind: "fatal",
        details: {
          code: HOST_RESTARTING_FATAL_CODE,
          reason: "The host is restarting for an update",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
          restartIntent: {
            tombstoneId: "tombstone-update-waiters",
            expiresAt: null,
            cause,
          },
        },
      });
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      let session: RemoteSession<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      > | null = null;
      let observerWaiter: Promise<unknown> | null = null;
      recorder.onRestartIntent = () => {
        const currentSession = session;
        if (currentSession === null) {
          throw new Error("restart observer ran before session construction");
        }
        observerWaiter = currentSession
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (cause: unknown) => cause,
          );
      };
      session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openGrants).toHaveLength(1), WAIT);

        const waitingPick = session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (cause: unknown) => cause,
          );

        await relay.releaseStalledOpens();
        const waitingError = await waitingPick;
        const observerPromise = observerWaiter;
        expect(observerPromise).not.toBeNull();
        if (observerPromise === null) return;
        const observerError = await observerPromise;

        expect(waitingError).toBeInstanceOf(RetryableTransportError);
        expect(observerError).toBeInstanceOf(RetryableTransportError);
        expect(wasUpdateRestartRefusedBeforeEntry(waitingError)).toBe(
          cause === "update",
        );
        expect(wasUpdateRestartRefusedBeforeEntry(observerError)).toBe(false);
        expect(relay.unaryRequests).toHaveLength(0);
        expect(recorder.callsNamed("reportRestartIntent")).toHaveLength(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a session-level FATAL with NO restartIntent produces zero reportRestartIntent calls - old-host compat",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: "SOME_TRANSIENT_CODE",
          reason: "a transient host-side rejection carrying no tombstone",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        });

        // Positive control in the SAME test: the retryable path DOES still
        // run and produce its ordinary loss evidence, so the absence of a
        // tombstone report below is not because nothing happened at all.
        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialRefusal").length,
            ).toBeGreaterThan(0),
          WAIT,
        );
        expect(recorder.callsNamed("reportRestartIntent")).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "the tombstone report does not replace the ordinary connection-loss evidence - both are present, in order",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: HOST_RESTARTING_FATAL_CODE,
          reason: "restarting",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
          restartIntent: { tombstoneId: "tombstone-c3", expiresAt: null },
        });

        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialRefusal").length,
            ).toBeGreaterThan(0),
          WAIT,
        );

        const restartIntentIndex = recorder.calls.findIndex(
          (call) => call.method === "reportRestartIntent",
        );
        const dialRefusalIndex = recorder.calls.findIndex(
          (call) => call.method === "reportDialRefusal",
        );
        expect(restartIntentIndex).toBeGreaterThanOrEqual(0);
        expect(dialRefusalIndex).toBeGreaterThanOrEqual(0);
        // Two honest reports, not one that tries to mean both: the tombstone
        // is filed before the funnel retracts liveness and reports the loss.
        expect(restartIntentIndex).toBeLessThan(dialRefusalIndex);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a FATAL carrying restartIntent with retryable absent still reports the tombstone - every arm reports it, not only the retryable one",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, {
          code: "INCOMPATIBLE",
          reason: "manifest mismatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
          restartIntent: { tombstoneId: "tombstone-c4", expiresAt: null },
        });

        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);

        const tombstones = recorder.callsNamed("reportRestartIntent");
        expect(tombstones).toHaveLength(1);
        expect(tombstones[0].tombstoneId).toBe("tombstone-c4");
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession F7: a caller-requested reconnect is self-evidence, not host evidence", () => {
  it(
    "a caller-requested reconnect (LogicalStream.requestReconnect -> requestSessionReconnect) reports reportDialIndeterminate, NOT reportDialRefusal",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // `RemoteSession.requestSessionReconnect` is the exact
        // `LogicalStreamPort` member `LogicalStream.requestReconnect()`
        // delegates to in production (see `logical-stream.ts`); calling it
        // directly here avoids simulating a full subscribe/restore cycle
        // through the fake relay while still driving the SAME funnel arm.
        session.requestSessionReconnect("caller-requested-reconnect");

        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialIndeterminate").length,
            ).toBeGreaterThan(0),
          WAIT,
        );
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a genuine relay-socket close still reports reportDialRefusal - the control arm proving the caller-requested test above was not bought by a silenced funnel",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        relay.dropCurrentConnection();

        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialRefusal").length,
            ).toBeGreaterThan(0),
          WAIT,
        );
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(1);
        expect(recorder.callsNamed("reportDialIndeterminate")).toHaveLength(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "the missing-bearer path reports indeterminate - credential plane, never dialed the host",
    async () => {
      const relay = new FakeRelayHost();
      // Empty from the start: every attach attempt fails to present a
      // bearer at `sendOpenFrame`, so this drives the SAME `not-host-evidence`
      // funnel arm without needing a mid-session credential drop.
      const lease = new MutableBearerLease("", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(
          () =>
            expect(
              recorder.callsNamed("reportDialIndeterminate").length,
            ).toBeGreaterThan(0),
          WAIT,
        );
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(session.isReady()).toBe(false);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession reconnect backoff ladder (T5, B6)", () => {
  // These assertions bound EXACT rung delays, so the equal jitter every
  // non-immediate rung carries is pinned to its ceiling (factor 1.0 = the
  // un-jittered base). The jitter's own behaviour is covered by the wake and
  // escalation suites, which assert ranges against real randomness.
  let jitterPin: MockInstance<() => number>;
  beforeEach(() => {
    jitterPin = vi.spyOn(Math, "random").mockReturnValue(1);
  });
  afterEach(() => {
    jitterPin.mockRestore();
  });

  /** A socket factory whose every dial fails immediately (a dead relay hostname) - drives the ladder without ever needing a real handshake. */
  function alwaysFailFactory(onCreate: () => void): IStreamWebSocketFactory {
    return {
      create: (): StreamWebSocketLike => {
        onCreate();
        const socket = new FakeSocket(
          () => undefined,
          () => undefined,
        );
        Promise.resolve().then(() => {
          socket.onclose?.({ code: 1006, reason: "", wasClean: false });
        });
        return socket;
      },
    };
  }

  it("after a session has reached ready, the next drop redials within the first spread and only THEN climbs the ladder", async () => {
    // REAL timers, deliberately: `beginConnect` runs a genuine WebCrypto
    // key generation (`NoiseChannel.begin`) before it ever reaches the
    // socket factory, and that operation does not resolve under
    // `vi.useFakeTimers()` (confirmed empirically - the very first dial
    // attempt never landed even after advancing 130s of fake time). The
    // doubling-and-cap ARITHMETIC is already proven in isolation by
    // `backoff.test.ts`; this test's job is only to prove RemoteSession
    // wires `reconnectAttempt` through that formula, including the first
    // recovery's spread - so it observes the first two real rungs, not the
    // full climb to the 30s cap.
    //
    // The session MUST reach ready before the measured drop, and that is
    // the whole point rather than setup noise: the spread first redial is a
    // RECOVERY affordance, gated on `hasReachedReadyOnce`. A session that
    // has never connected deliberately keeps the original ladder, because
    // its retries are evidence about host liveness and doubling their rate
    // would hammer a host that is legitimately down.
    jitterPin.mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("valid-token", "user-1");
    let firstDialTaken = false;
    const redialTimestamps: number[] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    // The delays armed since the drop (or the previous redial), one list per
    // redial. Asserted where the timer is armed: a wall-clock gap between two
    // dials is measured on a different clock than the one the timer runs on.
    const armedBeforeRedial: (number | undefined)[][] = [];
    let armedSince = 0;
    const succeedOnceThenFail: IStreamWebSocketFactory = {
      create: (url: string, priority: DialPriority): StreamWebSocketLike => {
        if (!firstDialTaken) {
          firstDialTaken = true;
          return relay.factory.create(url, priority);
        }
        redialTimestamps.push(Date.now());
        armedBeforeRedial.push(
          setTimeoutSpy.mock.calls.slice(armedSince).map((call) => call[1]),
        );
        armedSince = setTimeoutSpy.mock.calls.length;
        const socket = new FakeSocket(
          () => undefined,
          () => undefined,
        );
        Promise.resolve().then(() => {
          socket.onclose?.({ code: 1006, reason: "", wasClean: false });
        });
        return socket;
      },
    };
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      webSocketFactory: succeedOnceThenFail,
    });
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 10_000,
        interval: 20,
      });

      // Marked at the drop: the ready boundary armed a 30s probation timer,
      // which is not the reconnect timer under test.
      setTimeoutSpy.mockClear();
      armedSince = 0;
      relay.dropCurrentConnection();
      await vi.waitFor(
        () => expect(redialTimestamps.length).toBeGreaterThanOrEqual(2),
        { timeout: 8_000, interval: 20 },
      );

      // The first redial draws from the spread and does not wait the backoff.
      expect(armedBeforeRedial[0]).toContain(RECONNECT_FIRST_SPREAD_MS / 2);
      expect(armedBeforeRedial[0]).not.toContain(RECONNECT_INITIAL_BACKOFF_MS);
      // Rung 1: the initial backoff with its equal jitter (half fixed, half
      // drawn), exactly once, so the spread does not leak into later rungs.
      expect(
        armedBeforeRedial[1].filter(
          (delay) => delay === RECONNECT_INITIAL_BACKOFF_MS * 0.75,
        ),
      ).toHaveLength(1);
    } finally {
      session.close();
      setTimeoutSpy.mockRestore();
    }
  }, 12_000);

  it("a session that has NEVER reached ready keeps the original ladder - its first failure waits the initial backoff, not the first spread", async () => {
    // The other half of the gate, and the one with real consequences: a
    // never-connected session's retries feed the host-liveness evidence
    // machinery, so granting them the immediate rung would both hammer a
    // host that is legitimately down and accelerate the death-streak logic
    // that reads those attempts. Two evidence-classification tests in this
    // file fail if this regresses, which is the coupling that makes this
    // behaviour load-bearing rather than cosmetic.
    //
    // The delay is asserted where it is ARMED, not measured between two dials:
    // Node arms a timer from libuv's cached loop time, which can be several
    // milliseconds staler than a `Date.now()` stamped in the dial hook, so a
    // correct 1000ms timer can fire 999ms or less after the previous stamp. The
    // armed delay is the same number the timer was given, and no tolerance
    // constant is needed.
    // Half jitter, so the initial backoff (750ms) and a first spread (500ms)
    // are different numbers.
    jitterPin.mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("valid-token", "user-1");
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    // The delays armed since the previous dial, one list per dial.
    const armedBeforeDial: (number | undefined)[][] = [];
    let armedSince = 0;
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      webSocketFactory: alwaysFailFactory(() => {
        armedBeforeDial.push(
          setTimeoutSpy.mock.calls.slice(armedSince).map((call) => call[1]),
        );
        armedSince = setTimeoutSpy.mock.calls.length;
      }),
    });
    try {
      session.start();
      await vi.waitFor(
        () => expect(armedBeforeDial.length).toBeGreaterThanOrEqual(2),
        { timeout: 8_000, interval: 20 },
      );
      // The premise: a zero initial backoff would leave nothing to tell apart.
      expect(RECONNECT_INITIAL_BACKOFF_MS).toBeGreaterThan(0);
      // Between dial 1 and dial 2 the reconnect timer was armed with the
      // initial backoff, exactly once.
      expect(
        armedBeforeDial[1].filter(
          (delay) => delay === RECONNECT_INITIAL_BACKOFF_MS * 0.75,
        ),
      ).toHaveLength(1);
      // ...and no first spread sits beside it: the first failure of a
      // never-ready session does not take the recovery redial.
      expect(armedBeforeDial[1]).not.toContain(RECONNECT_FIRST_SPREAD_MS / 2);
    } finally {
      session.close();
      setTimeoutSpy.mockRestore();
    }
  }, 10_000);
  it("the ladder resets to rung 0 only after RECONNECT_STABLE_RESET_MS of sustained ready - a session that already climbed the ladder once and drops again soon after reaching ready does NOT get rung 0 a second time", async () => {
    // The flapping case, stated explicitly and set up honestly: rung 0 is
    // legitimately available to a session's very FIRST-ever failure (that
    // is the whole point of the feature), so proving the ladder does NOT
    // reset on a quick re-drop requires this session to have already
    // consumed rung 0 once, via one real failure, BEFORE it ever reaches
    // ready. Only then does a second drop shortly after ready expose
    // whether the reset is real or premature.
    jitterPin.mockReturnValue(0.5);
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("valid-token", "user-1");
    let failuresLeft = 1;
    const flakyFactory: IStreamWebSocketFactory = {
      create: (url: string, priority: DialPriority): StreamWebSocketLike => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          const socket = new FakeSocket(
            () => undefined,
            () => undefined,
          );
          Promise.resolve().then(() => {
            socket.onclose?.({ code: 1006, reason: "", wasClean: false });
          });
          return socket;
        }
        return relay.factory.create(url, priority);
      },
    };
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      webSocketFactory: flakyFactory,
    });
    try {
      session.start();
      // The one prior failure resolves and redials (rung 0),
      // which this time succeeds via the real relay factory.
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 10_000,
        interval: 20,
      });
      expect(failuresLeft).toBe(0);

      // Comfortably short of RECONNECT_STABLE_RESET_MS: the ladder reset
      // timer has not fired yet when the connection drops again.
      expect(RECONNECT_STABLE_RESET_MS).toBeGreaterThan(300);

      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      relay.dropCurrentConnection();
      await vi.waitFor(() => expect(setTimeoutSpy).toHaveBeenCalled(), {
        timeout: 2_000,
        interval: 20,
      });

      // This session already spent rung 0 on its first-ever failure, so
      // this second, post-ready drop must continue the ladder rather than
      // restart it - or a host that accepts and immediately drops
      // sessions gets hammered at the fastest rung forever.
      expect(setTimeoutSpy).toHaveBeenCalledWith(
        expect.any(Function),
        RECONNECT_INITIAL_BACKOFF_MS * 0.75,
      );
      expect(setTimeoutSpy).not.toHaveBeenCalledWith(
        expect.any(Function),
        RECONNECT_FIRST_SPREAD_MS / 2,
      );
      setTimeoutSpy.mockRestore();
    } finally {
      session.close();
    }
  }, 12_000);

  it("connection loss cancels the pending stable-reset timer", async () => {
    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("valid-token", "user-1");
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const session = new RemoteSession(buildSessionOptions(relay, lease, null));
    try {
      session.start();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), {
        timeout: 10_000,
        interval: 20,
      });

      // Identify the EXACT timer handle `armStableResetTimer` scheduled at
      // the ready boundary (its delay is the unique fingerprint), so this
      // test proves the SPECIFIC timer was cancelled - not merely that
      // *some* `clearTimeout` call happened to fire around the same time.
      const stableResetCallIndexes = setTimeoutSpy.mock.calls
        .map((call, index) =>
          call[1] === RECONNECT_STABLE_RESET_MS ? index : -1,
        )
        .filter((index) => index >= 0);
      // `RECONNECT_MAX_BACKOFF_MS` is also 30_000, so a second match would
      // mean this test is about to fingerprint the backoff handle instead.
      // Safe today only because the session reaches ready on the first dial
      // and no capped backoff timer exists; an edit that adds a prior failure
      // to the setup would silently select the wrong one, and the assertion
      // would then pass or fail for a reason unrelated to its name.
      expect(stableResetCallIndexes).toHaveLength(1);
      const stableResetHandle =
        setTimeoutSpy.mock.results[stableResetCallIndexes[0]].value;

      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      relay.dropCurrentConnection();
      await vi.waitFor(() => expect(clearTimeoutSpy).toHaveBeenCalled(), {
        timeout: 2_000,
        interval: 20,
      });

      expect(clearTimeoutSpy).toHaveBeenCalledWith(stableResetHandle);
      clearTimeoutSpy.mockRestore();
    } finally {
      session.close();
      setTimeoutSpy.mockRestore();
    }
  }, 10_000);
});

describe("RemoteSession per-stream retryable FATAL recovery", () => {
  // `retryable` has to mean the same thing on both transports. On the local
  // socket a retryable close is followed by the session's own reconnect, which
  // re-subscribes the stream; here the stream used to be disposed and dropped
  // from `subscriptions` with nothing left to revive it. Consumers read only
  // the flag, so they silenced their error UI for a stream that was in fact
  // permanently dead - strictly worse than the visible failure it replaced.
  it(
    "re-subscribes the stream instead of disposing it, and reports reconnecting rather than closed",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      let framesDelivered = 0;
      stream.onServerFrame(() => {
        framesDelivered += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];

        await relay.sendStreamFatal(streamId, {
          code: "EPIC_INIT_FAILED",
          reason: "cloud unreachable while opening",
          retryable: true,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });

        // The recovery is a real re-subscribe on the wire, not merely a status
        // the client invented for itself. With the fake enforcing the host's
        // R-2 ingest drop, a re-subscribe of the tombstoned id would never
        // even be recorded here - so reaching length 2 already proves the
        // re-open rode an id the host will answer.
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds.length).toBeGreaterThan(1),
          WAIT,
        );
        expect(statuses).toContain("reconnecting");
        expect(statuses).not.toContain("closed");
        // The verdict killed the old id on both peers, so the re-open must
        // ride a FRESH one - `config.ts`: stream ids are never reused within
        // a session.
        expect(relay.subscribeStreamIds[1]).not.toBe(streamId);

        await relay.sendStreamFrame(
          relay.subscribeStreamIds[relay.subscribeStreamIds.length - 1],
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(framesDelivered).toBe(1), WAIT);
        // Delivering a frame transitions the stream back to open.
        expect(statuses[statuses.length - 1]).toBe("open");
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // The other direction, so the recovery cannot swallow a real verdict: an
  // adjudicated fatal must still end the stream terminally.
  it(
    "still disposes the stream terminally when the FATAL is not retryable",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];

        await relay.sendStreamFatal(streamId, unauthorizedDetails());

        await vi.waitFor(() => expect(statuses).toContain("closed"), WAIT);
        // No re-subscribe was ever issued for it.
        expect(relay.subscribeStreamIds).toHaveLength(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  interface RecordedTransition {
    readonly status: string;
    readonly reason: StreamCloseReason | null;
    readonly retryCause: FatalErrorDetails | null;
  }

  // A chat session's lifecycle refusal from a host released before those
  // codes were flagged: no `retryable`. The local socket reconnects on it, so
  // this transport must too, or a Try again pressed mid-open still goes
  // terminal on every remote host.
  it.each([SESSION_NOT_READY_FATAL_CODE, SESSION_CLOSED_FATAL_CODE])(
    "re-subscribes a chat.subscribe stream the host refused with %s and no `retryable`, handing the details on as the retry cause",
    async (code) => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        hostStreamRpcRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: hostStreamRpcRegistry,
      });
      const stream = session.subscribe("chat.subscribe", {
        epicId: "epic-1",
        chatId: "chat-1",
      });
      const transitions: RecordedTransition[] = [];
      stream.onStatusChange((status, reason, retryCause) => {
        transitions.push({ status, reason, retryCause });
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        const details: FatalErrorDetails = {
          code,
          reason: `${code}: Chat session is not ready`,
          incompatibleMethods: null,
          upgradeGuidance: null,
        };

        await relay.sendStreamFatal(streamId, details);

        // A real re-subscribe on a fresh id, as for any retryable fatal.
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds.length).toBeGreaterThan(1),
          WAIT,
        );
        expect(relay.subscribeStreamIds[1]).not.toBe(streamId);
        expect(
          transitions.map((transition) => transition.status),
        ).not.toContain("closed");
        expect(
          transitions.filter(
            (transition) => transition.status === "reconnecting",
          ),
        ).toEqual([
          { status: "reconnecting", reason: null, retryCause: details },
        ]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps a lifecycle code terminal on a method other than chat.subscribe",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const transitions: RecordedTransition[] = [];
      stream.onStatusChange((status, reason, retryCause) => {
        transitions.push({ status, reason, retryCause });
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const details: FatalErrorDetails = {
          code: SESSION_NOT_READY_FATAL_CODE,
          reason: "SESSION_NOT_READY: not a chat session",
          incompatibleMethods: null,
          upgradeGuidance: null,
        };

        await relay.sendStreamFatal(relay.subscribeStreamIds[0], details);

        await vi.waitFor(
          () =>
            expect(
              transitions.map((transition) => transition.status),
            ).toContain("closed"),
          WAIT,
        );
        expect(transitions.at(-1)).toEqual({
          status: "closed",
          reason: { kind: "fatalError", signInVerdict: null, details },
          retryCause: null,
        });
        expect(relay.subscribeStreamIds).toHaveLength(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // Parity with the local socket, where each stream's own socket carries a
  // retryable session-level fatal: here one session fatal reconnects every
  // stream, and each of them is told why.
  it(
    "hands a retryable SESSION fatal to every live stream as its retry cause",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      // TWO streams, because "every live stream" is the claim: with one, an
      // implementation that hands the cause to whichever stream it happens to
      // reach first passes unchanged.
      const streams = [
        session.subscribe("cursor.subscribe", { cursor: null }),
        session.subscribe("cursor.subscribe", { cursor: null }),
      ];
      const transitionsByStream = streams.map(() => [] as RecordedTransition[]);
      streams.forEach((stream, index) => {
        stream.onStatusChange((status, reason, retryCause) => {
          transitionsByStream[index].push({ status, reason, retryCause });
        });
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const before = transitionsByStream.map(
          (transitions) => transitions.length,
        );
        const details: FatalErrorDetails = {
          code: "SOME_TRANSIENT_CODE",
          reason: "a transient host-side rejection",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        };

        await relay.sendStreamFatal(SESSION_CONTROL_STREAM_ID, details);

        const since = (index: number): RecordedTransition[] =>
          transitionsByStream[index].slice(before[index]);
        await vi.waitFor(
          () =>
            expect(
              streams.map((_stream, index) =>
                since(index)
                  .map((transition) => transition.status)
                  .includes("reconnecting"),
              ),
            ).toEqual([true, true]),
          WAIT,
        );
        // Each stream is told once, and told WHY - not just moved.
        expect(
          streams.map((_stream, index) =>
            since(index).filter(
              (transition) => transition.status === "reconnecting",
            ),
          ),
        ).toEqual([
          [{ status: "reconnecting", reason: null, retryCause: details }],
          [{ status: "reconnecting", reason: null, retryCause: details }],
        ]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // The interleaving the per-stream timer alone cannot cover: the session
  // drops DURING the reopen backoff. The re-dial clears every pending
  // per-stream timer and the next openAck replays the subscription itself -
  // and the replay must carry the FRESH id the fatal re-keyed the stream to,
  // because the old id is tombstoned on the client (`handleRelayFrame` would
  // discard every frame it earned) even though the new host session would
  // happily answer it.
  it(
    "recovers a retryable-fatal stream when the session reconnects during the reopen backoff",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      let framesDelivered = 0;
      stream.onServerFrame(() => {
        framesDelivered += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];

        await relay.sendStreamFatal(streamId, {
          code: "EPIC_INIT_FAILED",
          reason: "cloud unreachable while opening",
          retryable: true,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        // The fatal must be PROCESSED (tombstone set, reopen scheduled) before
        // the drop, or the drop can outrun the frame and the test exercises a
        // plain reconnect instead of the fatal-then-drop interleaving. The
        // first `reconnecting` can only come from the fatal handler here - no
        // drop has happened yet.
        await vi.waitFor(
          () => expect(statuses).toContain("reconnecting"),
          WAIT,
        );
        // Kill the socket before the 1s reopen backoff can fire, so recovery
        // has to ride the session-level handshake replay, not the timer.
        relay.dropCurrentConnection();

        await vi.waitFor(
          () => expect(relay.subscribeStreamIds.length).toBeGreaterThan(1),
          WAIT,
        );
        // The replay rides the re-keyed id, not the tombstoned one.
        expect(relay.subscribeStreamIds[1]).not.toBe(streamId);
        await relay.sendStreamFrame(
          relay.subscribeStreamIds[relay.subscribeStreamIds.length - 1],
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(framesDelivered).toBe(1), WAIT);
        expect(statuses[statuses.length - 1]).toBe("open");
        expect(statuses).not.toContain("closed");
        // The drop cleared the pending per-stream reopen, so the handshake
        // replay is the ONLY re-subscribe - a surviving timer would have sent
        // a duplicate SUBSCRIBE for a stream that already recovered.
        expect(relay.subscribeStreamIds).toHaveLength(2);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // One broken resolver must not make the whole remote host look unavailable.
  // The ready boundary waits for every subscribed id to earn a frame, and a
  // stream in its private retryable-FATAL loop can never earn one - so before
  // the exemption, `isReady()` stayed false forever, the session was never
  // announced, availability recovery never fired, and the reconnect backoff
  // never reset, while every other stream exchanged frames on a healthy mux.
  it(
    "reaches the ready boundary while one stream is stuck in its retryable-FATAL loop",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      let recoveredEvents = 0;
      session.subscribeAvailabilityRecovered(() => {
        recoveredEvents += 1;
      });
      const healthy = session.subscribe("cursor.subscribe", { cursor: null });
      // The broken stream: subscribed like any other; the retryable verdict
      // below is what parks it in its private reopen loop.
      session.subscribe("cursor.subscribe", { cursor: null });
      let healthyFrames = 0;
      healthy.onServerFrame(() => {
        healthyFrames += 1;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const [healthyId, brokenId] = relay.subscribeStreamIds;

        // The healthy stream earns its frame; the broken one gets the
        // retryable verdict that re-keys it and parks it on the reopen
        // backoff - the loop this layer deliberately lets run forever.
        await relay.sendStreamFrame(
          healthyId,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        await relay.sendStreamFatal(brokenId, {
          code: "EPIC_INIT_FAILED",
          reason: "cloud unreachable while opening",
          retryable: true,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });

        await vi.waitFor(() => expect(healthyFrames).toBe(1), WAIT);
        // The boundary completes despite the retry-looping stream: the
        // session is ready and the recovery edge (the only automatic signal
        // that un-strands pre-dial query errors) has fired.
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recoveredEvents).toBe(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // The retry-state ledger has to empty on EVERY terminal path. A delivered
  // frame clears it, a non-retryable FATAL clears it, a caller close clears
  // it - but a HOST close of a reopened stream that had not yet earned its
  // first frame did not, and in this long-lived shared session those entries
  // accumulated per short-lived stream forever.
  it(
    "clears the per-stream retry state when the host CLOSEs a reopened stream before its first frame",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];

        await relay.sendStreamFatal(streamId, {
          code: "EPIC_INIT_FAILED",
          reason: "cloud unreachable while opening",
          retryable: true,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        // The reopen rides a fresh id (the verdict tombstoned the old one).
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds.length).toBeGreaterThan(1),
          WAIT,
        );
        const reopenedId =
          relay.subscribeStreamIds[relay.subscribeStreamIds.length - 1];
        expect(reopenedId).not.toBe(streamId);
        // The retry loop is live: an attempt is on the books awaiting the
        // first frame that would clear it.
        expect(session.streamReopenStateForTests().attempts).toBe(1);

        // The host ends the reopened stream normally BEFORE any frame - the
        // one terminal path that leaked the entry.
        await relay.sendStreamClose(reopenedId, "resolver finished");
        await vi.waitFor(() => expect(statuses).toContain("closed"), WAIT);
        expect(session.streamReopenStateForTests()).toEqual({
          timers: 0,
          attempts: 0,
          capacityStreaks: 0,
        });
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  // A capacity FATAL puts a stream in the re-open regime with an entry in
  // BOTH ledgers; every later way a stream ends must empty them.
  const CAPACITY_FATAL: FatalErrorDetails = {
    code: "EPIC_NOT_FOUND",
    reason: "pool replica at capacity",
    retryable: true,
    taskUnavailable: "capacity",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
  const noReopenState = { timers: 0, attempts: 0, capacityStreaks: 0 };

  it(
    "clears the per-stream retry state when an inbound frame of the reopened stream fails",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await relay.sendStreamFatal(
          relay.subscribeStreamIds[0],
          CAPACITY_FATAL,
        );
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds.length).toBeGreaterThan(1),
          WAIT,
        );
        const reopenedId =
          relay.subscribeStreamIds[relay.subscribeStreamIds.length - 1];
        expect(session.streamReopenStateForTests()).toEqual({
          timers: 0,
          attempts: 1,
          capacityStreaks: 1,
        });

        // A final chunk with no CHUNK_FIRST before it: the reassembler
        // rejects it and the session fails this stream alone.
        const orphanFinalChunk = await relay.encryptFrame({
          type: MuxFrameType.STREAM_FRAME,
          streamId: reopenedId,
          seq: 2,
          qos: QosClass.INTERACTIVE,
          chunked: true,
          chunkFirst: false,
          chunkLast: true,
          compressed: false,
          json: null,
          binary: new Uint8Array([1, 2, 3]),
        });
        relay.deliverToClient(orphanFinalChunk);
        await vi.waitFor(() => expect(statuses).toContain("closed"), WAIT);

        expect(session.streamReopenStateForTests()).toEqual(noReopenState);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "clears the per-stream retry state when a redial finds a host without tunnel streams",
    async () => {
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_TUNNEL_STREAMS];
      const tunnelStreamRegistry = defineVersionedStreamRpcRegistry({
        "loopbackTunnel.openForSession": {
          1: {
            latestMinor: 0,
            versions: { 0: { contract: loopbackTunnelOpenForSessionV10 } },
          },
        },
      });
      relay.streamManifest = buildStreamManifest(
        tunnelStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: tunnelStreamRegistry,
      });
      const stream = session.subscribe("loopbackTunnel.openForSession", {
        port: 3000,
        address: "localhost",
      });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await relay.sendStreamFatal(
          relay.subscribeStreamIds[0],
          CAPACITY_FATAL,
        );
        await vi.waitFor(
          () =>
            expect(session.streamReopenStateForTests()).toMatchObject({
              attempts: 1,
              capacityStreaks: 1,
            }),
          WAIT,
        );

        // The host the session redials no longer advertises tunnel streams.
        relay.openAckCapabilities = [];
        relay.dropCurrentConnection();
        await vi.waitFor(() => expect(statuses).toContain("closed"), WAIT);

        expect(session.streamReopenStateForTests()).toEqual(noReopenState);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "clears the per-stream retry state when a redial finds a host that no longer serves the stream's method",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      const statuses: string[] = [];
      stream.onStatusChange((status) => {
        statuses.push(status);
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await relay.sendStreamFatal(
          relay.subscribeStreamIds[0],
          CAPACITY_FATAL,
        );
        await vi.waitFor(
          () =>
            expect(session.streamReopenStateForTests()).toMatchObject({
              attempts: 1,
              capacityStreaks: 1,
            }),
          WAIT,
        );

        relay.streamManifest = {};
        relay.dropCurrentConnection();
        await vi.waitFor(() => expect(statuses).toContain("closed"), WAIT);

        expect(session.streamReopenStateForTests()).toEqual(noReopenState);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  async function measureCapacityFatalReopenDelays(
    fatals: readonly FatalErrorDetails[],
    signal: AbortSignal,
    stableMsBeforeFatal: ReadonlyMap<number, number>,
  ): Promise<number[]> {
    const finishNoise = beginFakeNoiseClock();
    const jitterPin = vi.spyOn(Math, "random").mockReturnValue(1);
    const relay = new FakeRelayHost();
    relay.streamManifest = buildStreamManifest(
      cursorStreamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const lease = new MutableBearerLease("valid-token", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      streamRegistry: cursorStreamRegistry,
    });
    const stream = session.subscribe("cursor.subscribe", { cursor: null });
    if (!signalsBackoff(stream)) {
      throw new Error("expected RemoteSession stream to signal backoff");
    }
    let framesDelivered = 0;
    stream.onServerFrame(() => {
      framesDelivered += 1;
    });
    let backoffs = 0;
    stream.onBackoffEntered(() => {
      backoffs += 1;
    });
    const settleUntil = async (condition: () => boolean): Promise<void> => {
      while (!condition()) {
        signal.throwIfAborted();
        await advanceNoiseClock(0);
      }
    };
    try {
      await settleUntil(() => relay.subscribeStreamIds.length === 1);
      const delays: number[] = [];
      for (const fatal of fatals) {
        const streamId =
          relay.subscribeStreamIds[relay.subscribeStreamIds.length - 1];
        const expectedFrames = framesDelivered + 1;
        await relay.sendStreamFrame(
          streamId,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        await settleUntil(() => framesDelivered === expectedFrames);

        const stableMs = stableMsBeforeFatal.get(delays.length) ?? 0;
        for (let elapsed = 0; elapsed < stableMs; elapsed += 1000) {
          signal.throwIfAborted();
          await advanceNoiseClock(1000);
        }

        const expectedBackoffs = backoffs + 1;
        const expectedSubscribes = relay.subscribeStreamIds.length + 1;
        await relay.sendStreamFatal(streamId, fatal);
        await settleUntil(() => backoffs === expectedBackoffs);

        const armedAt = Date.now();
        while (relay.subscribeStreamIds.length < expectedSubscribes) {
          signal.throwIfAborted();
          await advanceNoiseClock(50);
        }
        delays.push(Date.now() - armedAt);
      }
      expect(relay.errors).toEqual([]);
      return delays;
    } finally {
      stream.close();
      session.close();
      jitterPin.mockRestore();
      await finishNoise();
    }
  }

  it(
    "climbs the per-stream reopen backoff across consecutive capacity fatals even when frames arrive in between",
    async ({ signal }) => {
      const delays = await measureCapacityFatalReopenDelays(
        [CAPACITY_FATAL, CAPACITY_FATAL, CAPACITY_FATAL],
        signal,
        new Map(),
      );

      expect(delays).toEqual([
        RECONNECT_INITIAL_BACKOFF_MS,
        RECONNECT_INITIAL_BACKOFF_MS * 2,
        RECONNECT_INITIAL_BACKOFF_MS * 4,
      ]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "starts a new capacity streak once the re-opened stream stayed subscribed past the stable reset",
    async ({ signal }) => {
      const delays = await measureCapacityFatalReopenDelays(
        [CAPACITY_FATAL, CAPACITY_FATAL, CAPACITY_FATAL, CAPACITY_FATAL],
        signal,
        new Map([[3, RECONNECT_STABLE_RESET_MS + 1000]]),
      );

      expect(delays).toEqual([
        RECONNECT_INITIAL_BACKOFF_MS,
        RECONNECT_INITIAL_BACKOFF_MS * 2,
        RECONNECT_INITIAL_BACKOFF_MS * 4,
        RECONNECT_INITIAL_BACKOFF_MS,
      ]);
    },
    TEST_BUDGET_MS,
  );

  it(
    "resets the capacity backoff climb when a non-capacity retryable fatal lands in between",
    async ({ signal }) => {
      const nonCapacityFatal: FatalErrorDetails = {
        code: "EPIC_INIT_FAILED",
        reason: "cloud unreachable while opening",
        retryable: true,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      const delays = await measureCapacityFatalReopenDelays(
        [CAPACITY_FATAL, CAPACITY_FATAL, nonCapacityFatal, CAPACITY_FATAL],
        signal,
        new Map(),
      );

      expect(delays).toEqual([
        RECONNECT_INITIAL_BACKOFF_MS,
        RECONNECT_INITIAL_BACKOFF_MS * 2,
        RECONNECT_INITIAL_BACKOFF_MS,
        RECONNECT_INITIAL_BACKOFF_MS,
      ]);
    },
    TEST_BUDGET_MS,
  );
});

/**
 * Clock-skew park on the RELAY transport (Clock-skew detection and self-healing
 * recovery, §2 — extended to remote sessions).
 *
 * A wrong wall clock is a property of the MACHINE, so a user whose clock is
 * hours off wedges identically against a remote host: authn (correct clock)
 * keeps answering "valid" while the host keeps FATAL-ing the same bearer, and
 * the no-progress bound walks the session terminal. The remote user is also the
 * one least able to guess why — hence the same park here.
 *
 * One structural difference from the local transport, and it is the reason
 * there is a single park site rather than two: this session has no pre-dial
 * expiry gate, so it always spends one full attach+reject round trip before the
 * verdict is consulted.
 */
describe("RemoteSession clock-skew park", () => {
  /**
   * A hand-driven `ServerClockSkewSignal`. The transport's contract is with the
   * verdict, its DIRECTION, and the recovery edge; keeping the double dumb
   * makes these tests statements about the session, not about the tracker
   * (which has its own suite).
   *
   * `skewed-ahead` is the incident: a local clock running FAST, so
   * `server − local` is NEGATIVE. `skewed-behind` is the equal-and-opposite
   * clock - just as wrong, just as banner-worthy, and incapable of being why
   * the relay rejected a bearer. The predicate is computed exactly as the real
   * tracker computes it rather than hardcoded per case, so the double cannot
   * drift from the sign convention.
   */
  function makeClockSignal(initial: "ok" | "skewed-ahead" | "skewed-behind"): {
    readonly signal: ServerClockSkewSignal;
    readonly recover: () => void;
    readonly recoverySubscribers: () => number;
  } {
    const SEVEN_HOURS_MS = 7 * 3_600_000;
    let state: ServerClockState;
    if (initial === "skewed-ahead") {
      state = { verdict: "skewed", offsetMs: -SEVEN_HOURS_MS };
    } else if (initial === "skewed-behind") {
      state = { verdict: "skewed", offsetMs: SEVEN_HOURS_MS };
    } else {
      state = { verdict: "ok", offsetMs: 0 };
    }
    const recoveryListeners = new Set<() => void>();
    return {
      recoverySubscribers: () => recoveryListeners.size,
      recover: () => {
        state = { verdict: "ok", offsetMs: 0 };
        for (const listener of [...recoveryListeners]) {
          listener();
        }
      },
      signal: {
        currentState: () => state,
        canMakeValidBearersLookExpired: () =>
          clockCanMakeValidBearersLookExpired(state),
        subscribe: () => () => undefined,
        subscribeToRecovery: (listener) => {
          recoveryListeners.add(listener);
          return () => {
            recoveryListeners.delete(listener);
          };
        },
      },
    };
  }

  /** Always UNAUTHORIZED, and a revalidator that never rotates: no progress. */
  function buildNoProgressSession(
    relay: FakeRelayHost,
    lease: MutableBearerLease,
    clock: ServerClockSkewSignal,
  ): RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry> {
    relay.decideOpen = () => ({
      kind: "fatal",
      details: unauthorizedDetails(),
    });
    return new RemoteSession({
      ...buildSessionOptions(relay, lease, {
        revalidateForReconnect: () => Promise.resolve("rotated" as const),
      }),
      clock,
    });
  }

  it(
    "parks instead of walking the no-progress bound to a terminal close",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("clock-skewed-token", "user-1");
      const clock = makeClockSignal("skewed-ahead");
      const session = buildNoProgressSession(relay, lease, clock.signal);
      try {
        session.start();
        // One attach, one rejection, one revalidation - then the park.
        await vi.waitFor(
          () => expect(clock.recoverySubscribers()).toBe(1),
          WAIT,
        );
        // Far longer than the three backoff rungs the bound would have burned.
        // A session that counted this cycle would be closed by now; a parked
        // one has not re-attached even once.
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(session.isClosed()).toBe(false);
        expect(relay.openGrants).toEqual(["clock-skewed-token"]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "releases a feed slot on adopting a clock park and requests it again on correction",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("clock-skewed-token", "user-1");
      const clock = makeClockSignal("skewed-ahead");
      relay.decideOpen = (_bearer, openIndex) =>
        openIndex === 0
          ? { kind: "fatal", details: unauthorizedDetails() }
          : { kind: "ack" };
      const dialDemand = new RemoteDialDemand();
      const leaveChat = dialDemand.retain(undefined);
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, {
          revalidateForReconnect: () => Promise.resolve("rotated" as const),
        }),
        clock: clock.signal,
        dialDemand,
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(clock.recoverySubscribers()).toBe(1),
          WAIT,
        );
        expect(session.isReady()).toBe(false);

        leaveChat();
        let held = true;
        const request = vi.fn(() => {
          held = true;
        });
        const leaveFeed = dialDemand.retain({
          read: () => (held ? "background" : "waiting"),
          subscribe: () => () => undefined,
          request,
          release: () => {
            held = false;
          },
        });
        expect(held).toBe(false);
        expect(request).not.toHaveBeenCalled();

        clock.recover();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(request).toHaveBeenCalledTimes(1);
        expect(held).toBe(false);
        leaveFeed();
        expect(relay.openGrants).toEqual([
          "clock-skewed-token",
          "clock-skewed-token",
        ]);
        // The park released its handle on the way back out.
        expect(clock.recoverySubscribers()).toBe(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "still reaches the terminal bound for a host config mismatch, which looks identical on the wire",
    async () => {
      // The reason the park keys on the tracker's verdict and never on the
      // rejection shape: a misconfigured host produces the very same
      // no-progress streak, and retrying that forever helps nobody.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("mismatched-token", "user-1");
      const clock = makeClockSignal("ok");
      const session = buildNoProgressSession(relay, lease, clock.signal);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        // The bound is what this case is about, so pin that it was actually
        // walked. Without this, an implementation that closed on the first
        // rejection - never retrying at all - would satisfy `isClosed()` and
        // read as "reached the terminal bound".
        expect(relay.openBearers).toHaveLength(3);
        expect(clock.recoverySubscribers()).toBe(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
  it(
    "does NOT park on a clock running BEHIND, and still reaches the terminal bound",
    async () => {
      // The mirror of the incident, and the failure this feature would
      // otherwise have reintroduced in the opposite direction. A SLOW clock
      // makes a bearer look more valid, never expired, and the relay validates
      // against its own clock - so it cannot be why this bearer was rejected.
      // Whatever is (host config mismatch, revocation) is exactly what the
      // bound exists to diagnose, and a remote user stranded behind "fix your
      // clock" has no way at all to discover the real cause.
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("mismatched-token", "user-1");
      const clock = makeClockSignal("skewed-behind");
      const session = buildNoProgressSession(relay, lease, clock.signal);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(clock.recoverySubscribers()).toBe(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * The remote twin of the local park's status-emit hazard. Here the external
 * callback inside the park is `reportEvidenceOutcome`, which hands control to
 * the selection authority - a component whose entire job is to react to
 * transport evidence, and which can retire this host (closing this session)
 * before the call returns.
 */
describe("RemoteSession clock-skew park re-entrancy", () => {
  it(
    "leaves NO subscription behind when the evidence sink closes the session re-entrantly",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("clock-skewed-token", "user-1");
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      const recoveryListeners = new Set<() => void>();
      const clock: ServerClockSkewSignal = {
        currentState: (): ServerClockState => ({
          verdict: "skewed",
          offsetMs: -7 * 3_600_000,
        }),
        canMakeValidBearersLookExpired: () => true,
        subscribe: () => () => undefined,
        subscribeToRecovery: (listener) => {
          recoveryListeners.add(listener);
          return () => {
            recoveryListeners.delete(listener);
          };
        },
      };
      let session: RemoteSession<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      > | null = null;
      const closingEvidence: TransportEvidenceReporter = {
        ...NO_TRANSPORT_EVIDENCE,
        reportDialIndeterminate: () => {
          session?.close();
        },
      };
      session = new RemoteSession({
        ...buildSessionOptions(relay, lease, {
          revalidateForReconnect: () => Promise.resolve("rotated" as const),
        }),
        clock,
        evidence: closingEvidence,
      });
      const live = session;
      try {
        live.start();
        // The park reports `indeterminate`, the sink closes the session inside
        // that call, and the park must still own a handle to release.
        await vi.waitFor(() => expect(live.isClosed()).toBe(true), WAIT);
        expect(recoveryListeners.size).toBe(0);
      } finally {
        live.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * The host's H11 gate (`RemoteClientSession.feedInbound`) closes the whole
 * session when an unchunked frame arrives out of sequence on its stream. A
 * stream's CLOSE is the last frame the client sends on it, and every path
 * that retires the stream's `seq` counter must therefore draw the CLOSE's
 * `seq` from the retired counter, not from a fresh one - a CLOSE at seq 0 on
 * a stream whose SUBSCRIBE already drew 0 is `SESSION_FRAME_SEQUENCE_MISMATCH`
 * on the host, which is how every remote session on mobile died on the first
 * screen change. `FakeRelayHost` enforces the same gate, so each of these
 * also proves the fake would have caught the regression.
 */
describe("RemoteSession outbound seq continuity across a stream's CLOSE (host H11 gate)", () => {
  function seqsOnStream(
    relay: FakeRelayHost,
    streamId: number,
  ): { type: MuxFrameTypeValue; seq: number }[] {
    return relay.clientFrames
      .filter((frame) => frame.streamId === streamId)
      .map((frame) => ({ type: frame.type, seq: frame.seq }));
  }

  it(
    "a caller close sends its CLOSE at the seq after the SUBSCRIBE",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        stream.close();
        // The host HANDLED the CLOSE (it is in `closesSent`, past the seq
        // gate) - not merely that the client put one on the wire.
        await vi.waitFor(
          () => expect(relay.closesSent).toContain(streamId),
          WAIT,
        );
        expect(seqsOnStream(relay, streamId)).toEqual([
          { type: MuxFrameType.SUBSCRIBE, seq: 0 },
          { type: MuxFrameType.CLOSE, seq: 1 },
        ]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "a unary that times out sends its CLOSE at the seq after the REQUEST",
    async () => {
      const statusContract = defineRpcContract({
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 } as const,
        requestSchema: z.object({}),
        responseSchema: z.object({ ready: z.boolean() }),
      });
      const statusRegistry: VersionedRpcRegistry =
        defineFloorAwareVersionedRpcRegistry(["host.status"] as const, {
          "host.status": {
            1: {
              latestMinor: 0,
              versions: {
                0: {
                  contract: statusContract,
                  upgradeFromPreviousVersion: null,
                },
              },
              downgradePathsFromLatest: {},
            },
          },
        });
      const relay = new FakeRelayHost();
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
      relay.skipUnaryAutoRespond = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: statusRegistry,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const pending = session.sendUnary(
          "host.status",
          {},
          null,
          null,
          null,
          60,
          false,
          null,
        );
        await expect(pending).rejects.toBeInstanceOf(HostRpcError);
        await vi.waitFor(
          () => expect(relay.unaryRequests).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.unaryRequests[0].streamId;
        await vi.waitFor(
          () => expect(relay.closesSent).toContain(streamId),
          WAIT,
        );
        expect(seqsOnStream(relay, streamId)).toEqual([
          { type: MuxFrameType.REQUEST, seq: 0 },
          { type: MuxFrameType.CLOSE, seq: 1 },
        ]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession outbound seq continuity across a client-detected inbound failure (host H11 gate)", () => {
  it(
    "a stream failed on inbound reassembly sends its CLOSE at the seq after the SUBSCRIBE",
    async () => {
      // The fifth retire site, and the one a source-order reading misses:
      // `failStreamOnInboundError` enqueued the CLOSE ABOVE its delete, but
      // the seq is drawn when the scheduler pulls - after every synchronous
      // line of the method - so the CLOSE still left at seq 0. Unlike a
      // host-sent FATAL, the host has NOT tombstoned this stream (the fault
      // was detected here), so this CLOSE reaches its seq gate for real.
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const faulted = session.subscribe("cursor.subscribe", { cursor: null });
      let fatalCode: string | null = null;
      faulted.onStatusChange((_status, reason) => {
        if (reason?.kind === "fatalError") {
          fatalCode = reason.details.code;
        }
      });
      // The sibling whose outbound keeps the pump busy. It needs one delivered
      // server frame to reach `open`, which is what `sendClientFrame` gates on.
      const sibling = session.subscribe("cursor.subscribe", { cursor: null });
      sibling.onServerFrame(() => undefined);
      let siblingOpen = false;
      sibling.onStatusChange((status) => {
        if (status === "open") {
          siblingOpen = true;
        }
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(2),
          WAIT,
        );
        const faultedId = relay.subscribeStreamIds[0];
        const siblingId = relay.subscribeStreamIds[1];
        await relay.sendStreamFrame(
          siblingId,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        await vi.waitFor(() => expect(siblingOpen).toBe(true), WAIT);
        // A continuation chunk with no start in flight: a per-stream
        // reassembly fault the client attributes to `faulted`. Sealed ahead
        // so the two sends below share one synchronous tick.
        const [, continuation] = buildChunkFrames(faultedId);
        const sealedFault = await relay.encryptFrame(continuation);

        // The interleaving that made the old code wrong ONLY here: a 3-chunk
        // client message on the sibling puts the pump mid-`await write` when
        // the fault lands, so the CLOSE cannot draw its seq synchronously at
        // enqueue and instead draws it when the pump comes back - after every
        // line of `failStreamOnInboundError` has run. With an idle pump the
        // old source order happened to work, which is why a single-stream
        // version of this test stayed green against the bug.
        sibling.sendClientFrame(
          { kind: "snapshot", hasBinaryPayload: true },
          new Uint8Array(3 * BULK_CHUNK_SIZE_BYTES),
        );
        relay.deliverToClient(sealedFault);

        await vi.waitFor(
          () => expect(relay.closesSent).toContain(faultedId),
          WAIT,
        );
        expect(fatalCode).toBe("STREAM_CHUNK_REASSEMBLY_FAILED");
        expect(
          relay.clientFrames
            .filter((frame) => frame.streamId === faultedId)
            .map((frame) => ({ type: frame.type, seq: frame.seq })),
        ).toEqual([
          { type: MuxFrameType.SUBSCRIBE, seq: 0 },
          { type: MuxFrameType.CLOSE, seq: 1 },
        ]);
        // Stream-local verdict: the sibling is untouched and nobody redialed.
        expect(siblingOpen).toBe(true);
        expect(relay.openBearers).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * `handleOpenAck`'s doc comment (remote-session.ts:2680-2697) names the
 * hazard: re-opening a subscription is what makes the host construct and
 * start a resolver, under whatever verdict the `open` payload asserted. A
 * verdict that moves during the handshake window (after `open` is on the
 * wire, before `openAck` arrives) had its own `notifyCloudVerdictChanged`
 * push dropped by the `phase !== "ready"` gate, so the reconciliation has to
 * run BEFORE the restore loop, not after it - a correction that rides the
 * same batch as the restore arrives once every multiplexed stream has
 * already been told to start.
 *
 * The finding is about ORDER, not existence: a pin that only asserts "a
 * CLOUD_VERDICT_UPDATE frame went out" would stay green even if the order
 * were flipped back to the wrong cut (`ae907dff6`'s own commit message
 * describes exactly that wrong cut on this carrier). This pin asserts the
 * ordering directly.
 */
describe("RemoteSession cloud verdict wire (lane 5, F1: opening-phase drop, mux carrier)", () => {
  it(
    "a verdict demotion landing during the opening phase reconciles BEFORE the restored subscription's SUBSCRIBE frame",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.openAckCapabilities = [SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE];
      const lease = new MutableBearerLease("valid-token", "user-1");
      const verdict = { value: true };
      // Demote from inside `decideOpen`: by the time the relay decides how to
      // answer, the client's `open` frame (carrying the pre-demotion `true`)
      // is already on the wire - this is the opening-phase window itself, not
      // a demotion before or after it.
      relay.decideOpen = () => {
        verdict.value = false;
        return { kind: "ack" };
      };
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
        cloudAuthorized: () => verdict.value,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      void stream;
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const types = relay.clientFrames.map((frame) => frame.type);
        const verdictIndex = types.indexOf(MuxFrameType.CLOUD_VERDICT_UPDATE);
        const subscribeIndex = types.indexOf(MuxFrameType.SUBSCRIBE);
        expect(verdictIndex).toBeGreaterThanOrEqual(0);
        expect(verdictIndex).toBeLessThan(subscribeIndex);
        expect(relay.cloudVerdictUpdates).toEqual([false]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "positive control: an unchanged verdict sends no reconciliation frame at all",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.openAckCapabilities = [SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE];
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
        cloudAuthorized: () => true,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      void stream;
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const types = relay.clientFrames.map((frame) => frame.type);
        expect(types).not.toContain(MuxFrameType.CLOUD_VERDICT_UPDATE);
        expect(relay.cloudVerdictUpdates).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession host token replaced during the opening phase", () => {
  it(
    "sends the replaced host token once, before the restored subscription's SUBSCRIBE frame",
    async () => {
      const finishNoise = beginFakeNoiseClock();
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const hostToken = new MutableBearerLease("host-token-1", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, hostToken, null),
        streamRegistry: cursorStreamRegistry,
      });
      // Replaced with the `open` already on the wire. The transport's token
      // listener notifies then, while the session is still opening.
      relay.decideOpen = () => {
        hostToken.rotate("host-token-2");
        session.notifyBearerRotated();
        return { kind: "ack" };
      };
      // Registered with the runner, so a wait that never ends still releases
      // what this case opened before the next test runs.
      onTestFinished(async () => {
        session.close();
        await finishNoise();
      });
      const cursor = session.subscribe("cursor.subscribe", { cursor: null });
      await relay.received.next(subscribeOf(cursor));
      // A later replacement bounds the wait: a second copy of the first
      // would be on the wire ahead of it.
      hostToken.rotate("host-token-3");
      const thirdReceived = relay.received.next(
        credentialUpdateOf("host-token-3"),
      );
      session.notifyBearerRotated();
      await thirdReceived;

      expect(relay.openGrants).toEqual(["host-token-1"]);
      expect(relay.credentialUpdates).toEqual([
        { bearer: "host-token-2" },
        { bearer: "host-token-3" },
      ]);
      const types = relay.clientFrames.map((frame) => frame.type);
      expect(types.indexOf(MuxFrameType.CREDENTIAL_UPDATE)).toBeLessThan(
        types.indexOf(MuxFrameType.SUBSCRIBE),
      );
      expect(relay.errors).toEqual([]);
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession host_attached always rebuilds (D1)", () => {
  it(
    "host_attached with no prior host_detached reaches a fresh generation's ready boundary as indeterminate",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const firstSessionId =
          recorder.callsNamed("sessionEstablished")[0]?.sessionId;
        expect(firstSessionId).toBeDefined();
        expect(recorder.callsNamed("sessionLost")).toHaveLength(0);

        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(2);
        expect(
          recorder.callsNamed("sessionEstablished")[1]?.sessionId,
        ).not.toBe(firstSessionId);
        expect(recorder.callsNamed("sessionLost")).toHaveLength(1);
        expect(recorder.callsNamed("sessionLost")[0]?.sessionId).toBe(
          firstSessionId,
        );
        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "host_detached then host_attached reports the lost generation as indeterminate, never a refusal",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        relay.sendHostAttachment("host_detached");
        expect(session.isReady()).toBe(false);
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "host_attached while handshaking rebuilds immediately and never banks a handshake-timeout refusal",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      relay.stallNoiseReply = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(
          () => expect(relay.noiseInitiatorMessages).toBe(1),
          WAIT,
        );
        expect(session.isReady()).toBe(false);
        expect(relay.openBearers).toHaveLength(0);

        relay.stallNoiseReply = false;
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(NOISE_HANDSHAKE_TIMEOUT_MS + 1_000);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(session.isReady()).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "host_attached while opening and still attached rebuilds immediately",
    async () => {
      const relay = new FakeRelayHost();
      relay.stallOpens = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        expect(session.isReady()).toBe(false);

        relay.stallOpens = false;
        relay.sendHostAttachment("host_attached");
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "isSilentFor(20s) is true just before host_detached and false immediately after, on the same stale stamp",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = buildSession(relay, lease, null);
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(session.isSilentFor(SESSION_SILENCE_TIMEOUT_MS)).toBe(false);

        await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
        expect(session.isReady()).toBe(true);
        expect(session.isSilentFor(SESSION_SILENCE_TIMEOUT_MS)).toBe(true);

        relay.sendHostAttachment("host_detached");
        expect(session.isReady()).toBe(false);
        expect(session.isSilentFor(SESSION_SILENCE_TIMEOUT_MS)).toBe(false);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );
});

describe("RemoteSession opt-in traffic accounting", () => {
  it.each([
    [false, 0],
    [true, 1],
  ] as const)(
    "counts only a dropped live relay leg (opened=%s), not failed redials",
    async (opened, expectedDrops) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("fixture-bearer", "fixture-owner");
      const sockets: FakeSocket[] = [];
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        webSocketFactory: {
          create: () => {
            const socket = new FakeSocket(vi.fn(), vi.fn());
            sockets.push(socket);
            return socket;
          },
        },
      });
      expect(session.enableTrafficAccounting()).toBe(true);
      try {
        session.start();
        await vi.waitFor(() => expect(sockets).toHaveLength(1), WAIT);
        const first = sockets[0];
        if (first === undefined) throw new Error("expected the first dial");
        expect(first.onopen).not.toBeNull();
        expect(first.onerror).not.toBeNull();
        if (opened) first.onopen?.({ type: "open" });
        first.onerror?.({ message: "fixture transport failure" });
        expect(session.readTrafficSnapshot()?.reconnects).toBe(expectedDrops);
        expect(session.readTrafficSnapshot()?.receivedFrames).toBe(0);

        // A new socket must not inherit the prior leg's established state.
        await vi.waitFor(() => expect(sockets).toHaveLength(2), WAIT);
        const retry = sockets[1];
        if (retry === undefined) throw new Error("expected the retry dial");
        expect(retry.onerror).not.toBeNull();
        retry.onerror?.({ message: "fixture dial failure" });
        expect(session.readTrafficSnapshot()?.reconnects).toBe(expectedDrops);
      } finally {
        session.close();
      }
      expect(session.readTrafficSnapshot()?.reconnects).toBe(expectedDrops);
    },
    TEST_BUDGET_MS,
  );

  function createMemoryStorage(): Storage {
    const values = new Map<string, string>();
    return {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key) => values.get(key) ?? null,
      key: (index) => Array.from(values.keys()).at(index) ?? null,
      removeItem: (key) => values.delete(key),
      setItem: (key, value) => values.set(key, value),
    };
  }

  it("enables the debug reader from localStorage and stays off with both flags absent", () => {
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    vi.stubGlobal("sessionStorage", sessionStore);
    vi.stubGlobal("localStorage", localStore);

    try {
      const readerCountBefore = readRemoteTrafficDebugSnapshots().length;
      const lastCaptureSessionBefore = Math.max(
        -1,
        ...readRemoteTrafficDebugSnapshots().map((row) => row.captureSession),
      );
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("fixture-bearer", "fixture-owner");
      const makeSession = (): RemoteSession<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      > =>
        new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          streamRegistry: cursorStreamRegistry,
        });

      expect(sessionStore.getItem(REMOTE_TRAFFIC_DEBUG_STORAGE_KEY)).toBeNull();
      expect(localStore.getItem(REMOTE_TRAFFIC_DEBUG_STORAGE_KEY)).toBeNull();
      const noOptInSession = makeSession();
      try {
        expect(noOptInSession.readTrafficSnapshot()).toBeNull();
        expect(readRemoteTrafficDebugSnapshots()).toHaveLength(
          readerCountBefore,
        );
      } finally {
        noOptInSession.close();
      }

      localStore.setItem(REMOTE_TRAFFIC_DEBUG_STORAGE_KEY, "1");
      const localOptInSession = makeSession();
      try {
        expect(localOptInSession.readTrafficSnapshot()).not.toBeNull();
        const readers = readRemoteTrafficDebugSnapshots();
        expect(readers).toHaveLength(readerCountBefore + 1);
        expect(readers.at(-1)?.captureSession).toBeGreaterThan(
          lastCaptureSessionBefore,
        );
      } finally {
        localOptInSession.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("releases a closed session's debug reader and keeps live capture ids stable", () => {
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    vi.stubGlobal("sessionStorage", sessionStore);
    vi.stubGlobal("localStorage", localStore);

    const relay = new FakeRelayHost();
    const lease = new MutableBearerLease("fixture-bearer", "fixture-owner");
    const makeSession = (): RemoteSession<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    > =>
      new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
    const captureSessions = (): number[] =>
      readRemoteTrafficDebugSnapshots().map((row) => row.captureSession);

    try {
      const before = captureSessions();
      sessionStore.setItem(REMOTE_TRAFFIC_DEBUG_STORAGE_KEY, "1");
      const first = makeSession();
      const second = makeSession();
      try {
        const [firstId, secondId] = captureSessions().slice(before.length);
        expect(captureSessions()).toHaveLength(before.length + 2);

        const closedBefore = readRemoteTrafficDebugClosedSessions().sessions;
        first.close();
        // A closed session's accounting is final: its reader, and the rows it
        // pins, leave the registry, and the live session keeps the id an
        // earlier sample recorded it under.
        expect(captureSessions()).not.toContain(firstId);
        expect(captureSessions()).toEqual([...before, secondId]);
        expect(readRemoteTrafficDebugClosedSessions().sessions).toBe(
          closedBefore + 1,
        );
      } finally {
        first.close();
        second.close();
      }
      expect(captureSessions()).toEqual(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it(
    "counts the bytes of a session opened and closed between two samples, which leaves no row or id gap",
    async () => {
      const sessionStore = createMemoryStorage();
      vi.stubGlobal("sessionStorage", sessionStore);
      vi.stubGlobal("localStorage", createMemoryStorage());
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");

      try {
        const idsBefore = readRemoteTrafficDebugSnapshots().map(
          (row) => row.captureSession,
        );
        const closedBefore = readRemoteTrafficDebugClosedSessions();
        sessionStore.setItem(REMOTE_TRAFFIC_DEBUG_STORAGE_KEY, "1");
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          streamRegistry: cursorStreamRegistry,
        });
        const stream = session.subscribe("cursor.subscribe", {
          cursor: null,
        });
        let received: RemoteTrafficSnapshot | null = null;
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(1),
            WAIT,
          );
          received = session.readTrafficSnapshot();
        } finally {
          stream.close();
          session.close();
        }
        if (received === null) {
          throw new Error("expected traffic accounting to be enabled");
        }
        expect(received.receivedBytes).toBeGreaterThan(0);

        // The newest session is gone without a gap: the ids alone cannot
        // tell a sample it ever existed.
        expect(
          readRemoteTrafficDebugSnapshots().map((row) => row.captureSession),
        ).toEqual(idsBefore);
        const closed = readRemoteTrafficDebugClosedSessions();
        expect(closed.sessions).toBe(closedBefore.sessions + 1);
        expect(closed.receivedBytes).toBeGreaterThanOrEqual(
          closedBefore.receivedBytes + received.receivedBytes,
        );
        expect(closed.receivedFrames).toBeGreaterThanOrEqual(
          closedBefore.receivedFrames + received.receivedFrames,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps the accounting tracker absent while an ordinary session receives frames",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const realDateNow = Date.now.bind(Date);
      const accountingClockReads: string[] = [];
      const diagnosticClock = vi.spyOn(Date, "now").mockImplementation(() => {
        const stack = new Error().stack ?? "";
        if (stack.includes("traffic-accounting.ts")) {
          accountingClockReads.push(stack);
        }
        return realDateNow();
      });
      const accountingMethodSpies = [
        vi.spyOn(RemoteTrafficAccounting.prototype, "register"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "receiveBinary"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "receiveText"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "classifyHandshake"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "classifyMux"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "end"),
        vi.spyOn(RemoteTrafficAccounting.prototype, "connectionLost"),
      ];
      // `RelaySocket`'s dialer wires `onTextBytes` from a single ternary
      // (`session.ts` around `this.traffic === null ? undefined : (bytes) =>
      // this.traffic?.receiveText(bytes)`), so an absent tracker means the
      // handler itself is `undefined`, not merely a wired no-op - spying on
      // `RelaySocket` or on the global `TextEncoder` constructor to observe
      // that from the outside breaks real `new` construction in this
      // environment (both attempts made the session's own dial fail), so
      // this is pinned by the `receiveText` spy below instead: it is the
      // only call `onTextBytes` would ever make, and it never fires.
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: cursorStreamRegistry,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      let receivedFrames = 0;
      stream.onServerFrame(() => {
        receivedFrames += 1;
      });

      try {
        // The debug switch is the only implicit opt-in. With it off, even a
        // real handshake and repeated in-channel frames must not instantiate
        // the per-session counter or create snapshots/rows on the hot path.
        // This suite runs in Node without either browser storage, so the
        // diagnostic switch remains off. The accounting constructor's
        // `startedAt` stamp and receiveBinary's elapsed-time stamp are the only
        // accounting clock reads; asserting no accounting stack reaches Date.now
        // plus no method calls pins the disabled path.
        expect(session.readTrafficSnapshot()).toBeNull();
        expect(accountingClockReads).toEqual([]);
        session.start();
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        if (streamId === undefined) {
          throw new Error("expected the cursor subscription to open");
        }

        for (let index = 0; index < 8; index += 1) {
          await relay.sendStreamFrame(
            streamId,
            { kind: "snapshot", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
        }
        await vi.waitFor(() => expect(receivedFrames).toBe(8), WAIT);

        expect(session.readTrafficSnapshot()).toBeNull();
        for (const spy of accountingMethodSpies) {
          expect(spy).not.toHaveBeenCalled();
        }
        expect(accountingClockReads).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        for (const spy of accountingMethodSpies) spy.mockRestore();
        diagnosticClock.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * A host dialing another host constructs the protocol base class directly -
 * never the clients/shared adapter, which is client-only (bearer auth, the
 * debug-storage opt-in, negotiated-manifest recording). Traffic accounting is
 * opt-in on the base class too (b, task list item b): a host dialer that never
 * calls `enableTrafficAccounting()` must carry the same null tracker through a
 * real handshake and real frames.
 */
describe("RemoteSession host-dialer traffic accounting (protocol base class, task b)", () => {
  function hostAuth(): RemoteSessionAuth {
    return {
      missingOpenAuthCause: "missing-host-credential",
      readOpenAuth: () => ({
        bearer: "host-bearer",
        authz: null,
        fingerprint: "host-bearer",
      }),
      readCredentialUpdateBearer: () => "host-bearer",
      currentFingerprint: () => "host-bearer",
      revalidateForReconnect: null,
    };
  }

  function buildHostSession(
    relay: FakeRelayHost,
  ): InstanceType<
    typeof ProtocolRemoteSession<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >
  > {
    let nextRequestId = 0;
    return new ProtocolRemoteSession({
      hostId: "host-2",
      showsNobodySignedIn: false,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      hostStaticPqPublicKey: null,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "grant-jws", expiresInSeconds: 300 },
        }),
      auth: hostAuth(),
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: cursorStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `host-req-${(nextRequestId += 1)}`,
      // Host dialers pass null for both: no selection authority to feed, and
      // no client-side capability publication hook.
      evidence: null,
      onNegotiatedMethods: null,
      servedStreamMajors: {},
      // Host dialers pass the 330s budget, not the 30s GUI default.
      unaryResponseMs: 330_000,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
  }

  it(
    "never instantiates the accounting tracker through a real handshake and real frames, and enableTrafficAccounting() refuses once started",
    async () => {
      const relay = new FakeRelayHost();
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const session = buildHostSession(relay);

      try {
        // Never opted in: no traffic to read before this session has even
        // dialed.
        expect(session.readTrafficSnapshot()).toBeNull();

        const stream = session.subscribe("cursor.subscribe", {
          cursor: null,
        });
        let receivedFrames = 0;
        stream.onServerFrame(() => {
          receivedFrames += 1;
        });

        session.start();
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        const streamId = relay.subscribeStreamIds[0];
        if (streamId === undefined) {
          throw new Error("expected the cursor subscription to open");
        }

        for (let index = 0; index < 4; index += 1) {
          await relay.sendStreamFrame(
            streamId,
            { kind: "snapshot", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
        }
        await vi.waitFor(() => expect(receivedFrames).toBe(4), WAIT);

        // Real frames arrived on a real, started session - still null.
        expect(session.readTrafficSnapshot()).toBeNull();

        // Opting in AFTER start() is refused: `enableTrafficAccounting()`
        // only succeeds from the idle phase (session.ts, "Public surface").
        expect(session.enableTrafficAccounting()).toBe(false);
        expect(session.readTrafficSnapshot()).toBeNull();

        stream.close();
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession probed silence verdict (D4)", () => {
  function buildProbedSession(
    relay: FakeRelayHost,
    lease: MutableBearerLease,
    recorder: RecordingEvidence,
    registry: VersionedRpcRegistry,
  ): RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry> {
    return new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      rpcRegistry: registry,
      livenessProbe: HOST_STATUS_LIVENESS_PROBE,
      evidence: recorder,
    });
  }

  it(
    "silentAfterReady: a unary times out, a host.status probe goes out, and a new generation reaches ready as session-silent indeterminate",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.silentAfterReady = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = buildProbedSession(
        relay,
        lease,
        recorder,
        silenceProbeRegistry(),
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        relay.silentAfterReady = false;

        const timedOut = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        const error = await timedOut;
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(String(error)).toContain("timed out awaiting a response");
        await vi.waitFor(
          () => expect(hostStatusRequests(relay).length).toBeGreaterThan(0),
          WAIT,
        );

        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(
          recorder.callsNamed("sessionEstablished").length,
        ).toBeGreaterThanOrEqual(2);
        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "livenessProbe: null never probes and never drops on the same silence",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.silentAfterReady = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const timedOut = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(
          UNARY_RESPONSE_TIMEOUT_MS + SESSION_LIVENESS_PROBE_TIMEOUT_MS,
        );
        const error = await timedOut;
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(hostStatusRequests(relay)).toHaveLength(0);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "a silentMethods unary times out, the host.status probe is observed and answered, and no new generation is established",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.silentMethods = new Set(["worktree.getBinding"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = buildProbedSession(
        relay,
        lease,
        recorder,
        silenceProbeRegistry(),
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const timedOut = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        const error = await timedOut;
        expect(error).toBeInstanceOf(HostTransportFailureError);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay).length).toBeGreaterThan(0),
          WAIT,
        );
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) => response.method === "host.status",
              ),
            ).toBe(true),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "a unary timeout while another stream is delivering frames raises no probe and does not rebuild",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentMethods = new Set(["worktree.getBinding"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const streamId = relay.subscribeStreamIds[0];
        const timedOut = sendBindingUnary(session);
        for (let i = 0; i < 6; i += 1) {
          await relay.sendStreamFrame(
            streamId,
            { kind: "snapshot", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.advanceTimersByTimeAsync(5_000);
        }
        const error = await timedOut;
        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(hostStatusRequests(relay)).toHaveLength(0);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "an accepted chunk then silence raises a probe from the reassembly watchdog and rebuilds when the probe is unanswered",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentAfterReady = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        relay.silentAfterReady = false;
        const staleId = relay.subscribeStreamIds[0];
        const [firstChunk] = buildChunkFrames(staleId);
        relay.deliverToClient(await relay.encryptFrame(firstChunk));
        await vi.waitFor(
          () => expect(session.pendingReassemblyCount).toBe(1),
          WAIT,
        );

        await vi.advanceTimersByTimeAsync(REASSEMBLY_PROGRESS_TIMEOUT_MS);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay).length).toBeGreaterThan(0),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(
          recorder.callsNamed("sessionEstablished").length,
        ).toBeGreaterThanOrEqual(2);
        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "a subscribe with zero frames and no unary traffic probes at 20s and rebuilds at ~25s when silentAfterReady",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentAfterReady = true;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        relay.silentAfterReady = false;

        await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay).length).toBeGreaterThan(0),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(
          recorder.callsNamed("sessionEstablished").length,
        ).toBeGreaterThanOrEqual(2);
        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "an event-only stream with default auto-answer raises exactly one probe, no reopen, and no rebuild",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) => response.method === "host.status",
              ),
            ).toBe(true),
          WAIT,
        );
        await vi.advanceTimersByTimeAsync(
          SESSION_SILENCE_TIMEOUT_MS + SESSION_LIVENESS_PROBE_TIMEOUT_MS,
        );
        expect(hostStatusRequests(relay)).toHaveLength(1);
        expect(relay.subscribeStreamIds).toHaveLength(1);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  describe("outbound STREAM_FRAME silence probe (item 3)", () => {
    const editStreamRegistry = defineVersionedStreamRpcRegistry({
      "artifact.subscribe": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: defineStreamRpcContract({
                method: "artifact.subscribe",
                schemaVersion: { major: 1, minor: 0 },
                openRequestSchema: z.object({ artifactId: z.string() }),
                serverFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
                clientFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
              }),
            },
          },
        },
      },
      "canvas.subscribe": {
        1: {
          latestMinor: 0,
          versions: {
            0: {
              contract: defineStreamRpcContract({
                method: "canvas.subscribe",
                schemaVersion: { major: 1, minor: 0 },
                openRequestSchema: z.object({ artifactId: z.string() }),
                serverFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
                clientFrameSchema: z.object({
                  kind: z.string(),
                  hasBinaryPayload: z.boolean(),
                }),
              }),
            },
          },
        },
      },
    });

    it(
      "arms 20 s silence -> 5 s liveness probe -> session-silent rebuild when an answer-owed outbound edit goes unanswered",
      async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const relay = new FakeRelayHost();
        applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
        relay.streamManifest = buildStreamManifest(
          editStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        relay.silentAfterReady = true;
        const lease = new MutableBearerLease("valid-token", "user-1");
        const recorder = new RecordingEvidence();
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          rpcRegistry: silenceProbeRegistry(),
          streamRegistry: editStreamRegistry,
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          evidence: recorder,
        });
        const stream = session.subscribe("artifact.subscribe", {
          artifactId: "doc-1",
        });
        let initialDelivered = false;
        stream.onServerFrame(() => {
          initialDelivered = true;
        });
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(1),
            WAIT,
          );
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
          // Deliver initial snapshot so firstFrameDeadline is cleared.
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "doc", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => expect(initialDelivered).toBe(true), WAIT);

          // Simulate silent drop (power cut / sleeping remote): no inbound frames at all.
          relay.silentAfterReady = false;
          stream.sendClientFrame(
            { kind: "applyUpdate", hasBinaryPayload: false },
            null,
          );

          await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS - 1);
          expect(hostStatusRequests(relay)).toHaveLength(0);

          await vi.advanceTimersByTimeAsync(1);
          await vi.waitFor(
            () => expect(hostStatusRequests(relay)).toHaveLength(1),
            WAIT,
          );

          // Probe stays unanswered through the 5 s verdict budget -> session-silent drop.
          await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
          await vi.waitFor(
            () =>
              expect(
                recorder.callsNamed("reportDialIndeterminate").length,
              ).toBeGreaterThanOrEqual(1),
            WAIT,
          );
          relay.silentAfterReady = false;
          await vi.waitFor(
            () =>
              expect(
                recorder.callsNamed("sessionEstablished").length,
              ).toBeGreaterThanOrEqual(2),
            WAIT,
          );
          expect(relay.errors).toEqual([]);
        } finally {
          stream.close();
          session.close();
          vi.useRealTimers();
        }
      },
      SILENCE_PIN_BUDGET_MS,
    );

    it(
      "does NOT arm the silence check for fire-and-forget frames that owe no answer (awareness / presence.cursor)",
      async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const relay = new FakeRelayHost();
        applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
        relay.streamManifest = buildStreamManifest(
          editStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        relay.silentAfterReady = true;
        const lease = new MutableBearerLease("valid-token", "user-1");
        const recorder = new RecordingEvidence();
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          rpcRegistry: silenceProbeRegistry(),
          streamRegistry: editStreamRegistry,
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          evidence: recorder,
        });
        const artifact = session.subscribe("artifact.subscribe", {
          artifactId: "doc-1",
        });
        const canvas = session.subscribe("canvas.subscribe", {
          artifactId: "canvas-1",
        });
        let artifactDelivered = false;
        let canvasDelivered = false;
        artifact.onServerFrame(() => {
          artifactDelivered = true;
        });
        canvas.onServerFrame(() => {
          canvasDelivered = true;
        });
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(2),
            WAIT,
          );
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "doc", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[1]!,
            { kind: "snapshot", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => {
            expect(artifactDelivered).toBe(true);
            expect(canvasDelivered).toBe(true);
          }, WAIT);

          relay.silentAfterReady = false;
          artifact.sendClientFrame(
            { kind: "awareness", hasBinaryPayload: false },
            null,
          );
          canvas.sendClientFrame(
            { kind: "presence.cursor", hasBinaryPayload: false },
            null,
          );

          await vi.advanceTimersByTimeAsync(
            SESSION_SILENCE_TIMEOUT_MS +
              SESSION_LIVENESS_PROBE_TIMEOUT_MS +
              5_000,
          );
          expect(hostStatusRequests(relay)).toHaveLength(0);
          expect(session.isReady()).toBe(true);
          expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
          expect(relay.errors).toEqual([]);
        } finally {
          artifact.close();
          canvas.close();
          session.close();
          vi.useRealTimers();
        }
      },
      SILENCE_PIN_BUDGET_MS,
    );

    it(
      "never declares a slow but living computer gone when the liveness probe succeeds",
      async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const relay = new FakeRelayHost();
        applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
        relay.streamManifest = buildStreamManifest(
          editStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        const lease = new MutableBearerLease("valid-token", "user-1");
        const recorder = new RecordingEvidence();
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          rpcRegistry: silenceProbeRegistry(),
          streamRegistry: editStreamRegistry,
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          evidence: recorder,
        });
        const stream = session.subscribe("artifact.subscribe", {
          artifactId: "doc-slow",
        });
        let initialDelivered = false;
        stream.onServerFrame(() => {
          initialDelivered = true;
        });
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(1),
            WAIT,
          );
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "doc", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => expect(initialDelivered).toBe(true), WAIT);

          // Host is slow to answer the edit, but alive and answers host.status probe.
          stream.sendClientFrame(
            { kind: "applyUpdate", hasBinaryPayload: false },
            null,
          );

          await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
          await vi.waitFor(
            () => expect(hostStatusRequests(relay)).toHaveLength(1),
            WAIT,
          );
          await vi.waitFor(
            () =>
              expect(
                relay.unaryResponses.some((r) => r.method === "host.status"),
              ).toBe(true),
            WAIT,
          );

          await vi.advanceTimersByTimeAsync(
            SESSION_LIVENESS_PROBE_TIMEOUT_MS + 5_000,
          );
          expect(session.isReady()).toBe(true);
          expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
          expect(relay.errors).toEqual([]);
        } finally {
          stream.close();
          session.close();
          vi.useRealTimers();
        }
      },
      SILENCE_PIN_BUDGET_MS,
    );

    it(
      "cancels the outbound silence deadline when the host replies on that stream",
      async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const relay = new FakeRelayHost();
        applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
        relay.streamManifest = buildStreamManifest(
          editStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        relay.silentAfterReady = true;
        const lease = new MutableBearerLease("valid-token", "user-1");
        const recorder = new RecordingEvidence();
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          rpcRegistry: silenceProbeRegistry(),
          streamRegistry: editStreamRegistry,
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          evidence: recorder,
        });
        const stream = session.subscribe("artifact.subscribe", {
          artifactId: "doc-replied",
        });
        let frames = 0;
        stream.onServerFrame(() => {
          frames += 1;
        });
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(1),
            WAIT,
          );
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "doc", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => expect(frames).toBe(1), WAIT);

          stream.sendClientFrame(
            { kind: "applyUpdate", hasBinaryPayload: false },
            null,
          );
          await vi.advanceTimersByTimeAsync(1_000);
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "doc", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => expect(frames).toBe(2), WAIT);

          // Now the stream goes quiet with nothing unanswered: no probe fires.
          relay.silentAfterReady = false;
          await vi.advanceTimersByTimeAsync(
            SESSION_SILENCE_TIMEOUT_MS +
              SESSION_LIVENESS_PROBE_TIMEOUT_MS +
              5_000,
          );
          expect(hostStatusRequests(relay)).toHaveLength(0);
          expect(session.isReady()).toBe(true);
          expect(relay.errors).toEqual([]);
        } finally {
          stream.close();
          session.close();
          vi.useRealTimers();
        }
      },
      SILENCE_PIN_BUDGET_MS,
    );

    it(
      "arms the silence probe on canvas.subscribe answer-owed edits (moveBoards) when the host goes silently quiet",
      async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const relay = new FakeRelayHost();
        applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
        relay.streamManifest = buildStreamManifest(
          editStreamRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        relay.silentAfterReady = true;
        const lease = new MutableBearerLease("valid-token", "user-1");
        const recorder = new RecordingEvidence();
        const session = new RemoteSession({
          ...buildSessionOptions(relay, lease, null),
          rpcRegistry: silenceProbeRegistry(),
          streamRegistry: editStreamRegistry,
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          evidence: recorder,
        });
        const stream = session.subscribe("canvas.subscribe", {
          artifactId: "canvas-silent",
        });
        let initialDelivered = false;
        stream.onServerFrame(() => {
          initialDelivered = true;
        });
        try {
          await vi.waitFor(
            () => expect(relay.subscribeStreamIds).toHaveLength(1),
            WAIT,
          );
          await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
          await relay.sendStreamFrame(
            relay.subscribeStreamIds[0]!,
            { kind: "snapshot", hasBinaryPayload: false },
            null,
            QosClass.INTERACTIVE,
          );
          await vi.waitFor(() => expect(initialDelivered).toBe(true), WAIT);

          relay.silentAfterReady = false;
          stream.sendClientFrame(
            { kind: "moveBoards", hasBinaryPayload: false },
            null,
          );

          await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
          await vi.waitFor(
            () => expect(hostStatusRequests(relay)).toHaveLength(1),
            WAIT,
          );
          await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
          await vi.waitFor(
            () =>
              expect(
                recorder.callsNamed("reportDialIndeterminate").length,
              ).toBeGreaterThanOrEqual(1),
            WAIT,
          );
          relay.silentAfterReady = false;
          await vi.waitFor(
            () =>
              expect(
                recorder.callsNamed("sessionEstablished").length,
              ).toBeGreaterThanOrEqual(2),
            WAIT,
          );
          expect(relay.errors).toEqual([]);
        } finally {
          stream.close();
          session.close();
          vi.useRealTimers();
        }
      },
      SILENCE_PIN_BUDGET_MS,
    );
  });

  it(
    "a probe answered with an error envelope does not rebuild, and a later candidate probes again",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.silentMethods = new Set(["worktree.getBinding"]);
      relay.unaryError = {
        code: "WORKTREE_BUSY",
        message: "busy",
        holders: undefined,
      };
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = buildProbedSession(
        relay,
        lease,
        recorder,
        silenceProbeRegistry(),
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const firstTimeout = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        expect(await firstTimeout).toBeInstanceOf(HostTransportFailureError);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) =>
                  response.method === "host.status" &&
                  response.error?.code === "WORKTREE_BUSY",
              ),
            ).toBe(true),
          WAIT,
        );
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);

        const secondTimeout = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        expect(await secondTimeout).toBeInstanceOf(HostTransportFailureError);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(2),
          WAIT,
        );
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "a registry without host.status logs that the probe could not be sent, puts no host.status on the wire, and does not rebuild",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, ["worktree.getBinding"]);
      relay.silentMethods = new Set(["worktree.getBinding"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: bindingOnlyRegistry(),
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const timedOut = sendBindingUnary(session);
        await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
        expect(await timedOut).toBeInstanceOf(HostTransportFailureError);
        await vi.waitFor(
          () =>
            expect(
              infoSpy.mock.calls.some((call) =>
                String(call[0]).includes("liveness probe could not be sent"),
              ),
            ).toBe(true),
          WAIT,
        );
        expect(hostStatusRequests(relay)).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        session.close();
        infoSpy.mockRestore();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "an unrelated in-channel frame mid-window re-arms the first-frame deadline instead of retiring it, and the deadline eventually rebuilds the session",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      // The evidence recorder cannot name a LOSS REASON, so the verdict's own
      // warning is what distinguishes "rebuilt because the session was judged
      // silent" from any other teardown that would also produce a second
      // generation.
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentMethods = new Set(["host.status"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // The subscribe's own first-frame deadline is armed for the full
        // SESSION_SILENCE_TIMEOUT_MS window. At ~T+10s, one unrelated
        // in-channel frame (an auto-answered unary, NOT the subscribed
        // stream) lands - the base at 4f7fb2927 treats that as "not silent
        // for the full window" and drops the deadline forever.
        await vi.advanceTimersByTimeAsync(10_000);
        const answered = sendBindingUnary(session);
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) => response.method === "worktree.getBinding",
              ),
            ).toBe(true),
          WAIT,
        );
        await answered;
        expect(hostStatusRequests(relay)).toHaveLength(0);

        // The original deadline fires at ~T+20s, finds only 10s of silence
        // since the frame above, and (with the fix) re-arms for the
        // remaining ~10s rather than retiring. That re-armed timer fires at
        // ~T+30s, which is now a full SESSION_SILENCE_TIMEOUT_MS after the
        // last in-channel frame, and raises the probe.
        await vi.advanceTimersByTimeAsync(20_000);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(1),
          WAIT,
        );

        const dialsBefore = relay.openBearers.length;
        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openBearers.length).toBeGreaterThan(dialsBefore);
        expect(
          recorder.callsNamed("sessionEstablished").length,
        ).toBeGreaterThanOrEqual(2);
        expect(
          recorder.callsNamed("reportDialIndeterminate").length,
        ).toBeGreaterThanOrEqual(1);
        expect(recorder.callsNamed("reportDialRefusal")).toHaveLength(0);
        expect(
          warnSpy.mock.calls.some(
            (call) =>
              String(call[0]).includes("is silent: no in-channel frame") &&
              String(call[0]).includes("unanswered liveness probe"),
          ),
        ).toBe(true);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        warnSpy.mockRestore();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "a shortfall of a few milliseconds against the full silence window still leaves the deadline re-armed and probing, not retired",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentMethods = new Set(["host.status"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        // The SMALL-SHORTFALL case. The shortfall at the first fire is this
        // 1 ms advance PLUS whatever the two `vi.waitFor` calls and the unary
        // round trip add: `vi.waitFor` advances fake time by its interval on
        // every check, and `shouldAdvanceTime` maps the round trip's real
        // WebCrypto latency into fake milliseconds. So it is a few
        // milliseconds, not exactly one, and deliberately unasserted - the
        // arm instant lives inside `handleOpenAck`'s loop and is not
        // observable from here, so pinning an exact remainder would need a
        // clock seam or a test hook in `session.ts`, which this pin is not
        // worth. What it establishes is the claim that matters and the one
        // the base tree fails: ANY positive shortfall re-arms rather than
        // retiring the deadline. The ε-sized end of that range is the case
        // production actually hit, through the open-ack stamp order.
        await vi.advanceTimersByTimeAsync(1);
        const answered = sendBindingUnary(session);
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) => response.method === "worktree.getBinding",
              ),
            ).toBe(true),
          WAIT,
        );
        await answered;

        // A few ms of real-clock drift (shouldAdvanceTime) cannot reach the
        // 20s window, so this negative is safe without asserting an exact
        // fake-time boundary.
        expect(hostStatusRequests(relay)).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS + 50);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(1),
          WAIT,
        );
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "the stream's own first frame clears a re-armed first-frame deadline - no probe follows (control, green with and without the fix)",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentMethods = new Set(["host.status"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      // A registered handler is what makes `deliverServerFrame` return
      // `true` and actually run `markStreamRestored` - the eager clear this
      // control is pinning. It also records the delivery, because the clear
      // is what this test has to wait for: `onData` stamps the in-channel
      // clock SYNCHRONOUSLY, before the decrypt, while `markStreamRestored`
      // runs only once the decrypt and decode have handed the frame to this
      // handler. Jump the 60s before that lands and the re-armed timer finds
      // the stream still unrestored, re-arms for the remainder, fires with
      // nothing left and raises a probe - a failure that says nothing about
      // what this control pins.
      let ownFrameDelivered = false;
      stream.onServerFrame(() => {
        ownFrameDelivered = true;
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const streamId = relay.subscribeStreamIds[0];

        // Drive the same re-arm as the pin above, but with the unrelated
        // frame placed LATE in the window (~T+18s): the re-armed remainder
        // is then ~18s (SESSION_SILENCE_TIMEOUT_MS minus how long we waited
        // to send it), leaving a wide margin to land the stream's own frame
        // inside it without racing the shouldAdvanceTime real-clock drift
        // this suite's other pins warn about.
        await vi.advanceTimersByTimeAsync(18_000);
        const answered = sendBindingUnary(session);
        await vi.waitFor(
          () =>
            expect(
              relay.unaryResponses.some(
                (response) => response.method === "worktree.getBinding",
              ),
            ).toBe(true),
          WAIT,
        );
        await answered;

        // Land inside the re-armed window (~T+25s, i.e. past the ~T+20s
        // first fire/re-arm but comfortably before the ~T+38s re-armed
        // fire), then deliver the SUBSCRIBED stream's own first data frame.
        await vi.advanceTimersByTimeAsync(7_000);
        await relay.sendStreamFrame(
          streamId,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
        // `sendStreamFrame` resolves at socket delivery, which is the STAMP,
        // not the clear. Wait for the handler above before moving the clock.
        await vi.waitFor(() => expect(ownFrameDelivered).toBe(true), WAIT);

        // The re-armed timer is cleared by the stream's own first frame -
        // no probe follows within a further 60s.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(hostStatusRequests(relay)).toHaveLength(0);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
      } finally {
        stream.close();
        session.close();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );

  it(
    "the verdict abandons itself when the in-channel counter moved on a different stream while the probe stayed unanswered",
    async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const relay = new FakeRelayHost();
      applySilenceFloor(relay, SILENCE_FLOOR_METHODS);
      relay.streamManifest = buildStreamManifest(
        cursorStreamRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      relay.silentMethods = new Set(["worktree.getBinding", "host.status"]);
      const lease = new MutableBearerLease("valid-token", "user-1");
      const recorder = new RecordingEvidence();
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        rpcRegistry: silenceProbeRegistry(),
        streamRegistry: cursorStreamRegistry,
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        evidence: recorder,
      });
      const stream = session.subscribe("cursor.subscribe", { cursor: null });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeStreamIds).toHaveLength(1),
          WAIT,
        );
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        const streamId = relay.subscribeStreamIds[0];

        // The subscribe's own first-frame deadline raises the candidate at
        // ~T+20s; the probe REQUEST goes out and is withheld.
        await vi.advanceTimersByTimeAsync(SESSION_SILENCE_TIMEOUT_MS);
        await vi.waitFor(
          () => expect(hostStatusRequests(relay)).toHaveLength(1),
          WAIT,
        );

        // A DIFFERENT stream (the same subscribed cursor stream, distinct
        // from the probe itself) advances the in-channel counter while the
        // probe stays unanswered.
        await relay.sendStreamFrame(
          streamId,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );

        await vi.advanceTimersByTimeAsync(SESSION_LIVENESS_PROBE_TIMEOUT_MS);
        expect(session.isReady()).toBe(true);
        expect(recorder.callsNamed("sessionEstablished")).toHaveLength(1);
        expect(relay.errors).toEqual([]);
        expect(
          infoSpy.mock.calls.some((call) =>
            String(call[0]).includes("answered during the liveness probe"),
          ),
        ).toBe(true);
      } finally {
        stream.close();
        session.close();
        infoSpy.mockRestore();
        vi.useRealTimers();
      }
    },
    SILENCE_PIN_BUDGET_MS,
  );
});

describe("RemoteSession sandbox session grant", () => {
  it(
    "opens a sandbox session with the authz v2 grant and an empty account bearer",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("user-bearer-secret", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        hostToken: () => "session-grant-jws",
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
        expect(relay.openBearers[0]).toBe("");
        expect(relay.openAuthz[0]).toEqual({
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "session-grant-jws",
        });
        expect(relay.openBearers).not.toContain("user-bearer-secret");
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession own-delete-verdict declaration", () => {
  it.each([
    {
      label:
        "lists the name on every OPEN, redials included, when the client takes it",
      options: { takesOwnDeleteVerdict: true },
      lists: true,
    },
    {
      label: "lists only final-stop when the option is absent",
      options: {},
      lists: false,
    },
    {
      label: "lists only final-stop when the option is false",
      options: { takesOwnDeleteVerdict: false },
      lists: false,
    },
  ])(
    "$label",
    async ({ options, lists }) => {
      const relay = new FakeRelayHost();
      const hostInstanceId = "00000000-0000-4000-8000-000000000124";
      relay.openAckHostInstanceId = hostInstanceId;
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        ...options,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        relay.stallOpens = true;
        const redial = relay.waitForOpenCount(2);
        await relay.sendSessionFatal({
          code: HOST_STOPPING_FATAL_CODE,
          reason: "The host is shutting down",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
          finalStop: { hostInstanceId },
        });
        await redial;

        for (const listed of relay.openCapabilities.slice(0, 2)) {
          expect(listed).toContain(CLIENT_CAPABILITY_FINAL_STOP);
          const ownDeleteVerdict = [CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1];
          expect(listed).toEqual(
            lists
              ? expect.arrayContaining(ownDeleteVerdict)
              : expect.not.arrayContaining(ownDeleteVerdict),
          );
        }
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession profile refusal codes declaration", () => {
  it.each([
    {
      label: "lists the name when the client reads the codes",
      options: { readsProfileRefusalCodes: true },
      lists: true,
    },
    { label: "omits it when the option is absent", options: {}, lists: false },
    {
      label: "omits it when the option is false",
      options: { readsProfileRefusalCodes: false },
      lists: false,
    },
  ])(
    "$label",
    async ({ options, lists }) => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        ...options,
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        const listed = relay.openCapabilities[0];
        const code = [CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1];
        expect(listed).toEqual(
          lists
            ? expect.arrayContaining(code)
            : expect.not.arrayContaining(code),
        );
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession task unavailable capability declaration", () => {
  it(
    "omits the capability from OPEN when readsTaskUnavailable is absent",
    async () => {
      const relay = new FakeRelayHost();
      const lease = new MutableBearerLease("valid-token", "user-1");
      const session = new RemoteSession(
        buildSessionOptions(relay, lease, null),
      );
      try {
        session.start();
        await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);

        expect(relay.openCapabilities).toHaveLength(1);
        expect(relay.openCapabilities[0]).toEqual(
          expect.not.arrayContaining([CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1]),
        );
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession refused OPEN and browser jar payload", () => {
  it(
    "does not put a cookie-bearing browser frame on the wire before a refused OPEN is admitted",
    async () => {
      const relay = new FakeRelayHost();
      relay.stallOpens = true;
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      const lease = new MutableBearerLease("user-bearer", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: hostStreamRpcRegistry,
      });
      const browserSessions = new BrowserSessionsStreamClient({
        wsStreamClient: new RemoteStreamClient(session),
        scope: { kind: "epic", epicId: "epic-1" },
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      const cookieValue = "cookie-value-must-not-leave-before-admission";
      const cookieDelta: BrowserSessionsClientFrame = {
        kind: "primaryProfileDelta",
        hasBinaryPayload: false,
        domain: "example.test",
        cookies: [
          {
            name: "session",
            value: cookieValue,
            domain: ".example.test",
            path: "/",
            expires: -1,
            httpOnly: true,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        removedKeys: [],
        issuedAt: 1,
        removalId: null,
        removalsOnly: false,
        justUsed: false,
      };

      try {
        session.start();
        browserSessions.sendClientFrame(cookieDelta);
        await vi.waitFor(() => expect(relay.openBearers).toEqual([""]), WAIT);

        expect(
          relay.clientFrames.some(
            (frame) => frame.type === MuxFrameType.STREAM_FRAME,
          ),
        ).toBe(false);
        expect(
          JSON.stringify(relay.clientFrames.map((frame) => frame.json)),
        ).not.toContain(cookieValue);

        await relay.releaseStalledOpens();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);

        expect(
          relay.clientFrames.some((frame) => frame.type === MuxFrameType.OPEN),
        ).toBe(true);
        expect(
          relay.clientFrames.some(
            (frame) => frame.type === MuxFrameType.STREAM_FRAME,
          ),
        ).toBe(false);
        expect(
          JSON.stringify(relay.clientFrames.map((frame) => frame.json)),
        ).not.toContain(cookieValue);
        expect(relay.errors).toEqual([]);
      } finally {
        browserSessions.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * The no-progress bound counts an UNAUTHORIZED rejection whose revalidation
 * answered "rotated" as no progress when the host token the next open will
 * present is the one just rejected. The fingerprint is that token, so an
 * unchanged one goes terminal instead of looping.
 */
describe("RemoteSession no-progress UNAUTHORIZED bound", () => {
  const ROTATED: StreamAuthRevalidator = {
    revalidateForReconnect: () => Promise.resolve("rotated" as const),
  };

  /**
   * One open past the bound (three), or a terminal close. Four, not more: the
   * reconnect backoff starts at 1 s and doubles, so a fourth open lands near
   * 7 s and a fifth would not fit the wait.
   */
  async function untilPastTheBoundOrClosed(
    relay: FakeRelayHost,
    session: RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>,
  ): Promise<void> {
    await vi.waitFor(
      () =>
        expect(session.isClosed() || relay.openBearers.length >= 4).toBe(true),
      WAIT,
    );
  }

  it(
    "a host-token session whose token is unchanged goes terminal after three rejected opens",
    async () => {
      const relay = new FakeRelayHost();
      relay.decideOpen = () => ({
        kind: "fatal",
        details: unauthorizedDetails(),
      });
      const lease = new MutableBearerLease("unchanged-bearer", "user-1");
      const session = new RemoteSession(
        buildSessionOptions(relay, lease, ROTATED),
      );
      try {
        session.start();
        await untilPastTheBoundOrClosed(relay, session);

        expect(session.isClosed()).toBe(true);
        expect(relay.openBearers).toHaveLength(3);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

/**
 * A grant provider that answers `refused` carries a typed, terminal verdict
 * from authn (a sandbox whose credits ran out): the session must end on it at
 * once, like a host fatal, and never retry, because no retry can change it.
 */
describe("RemoteSession refused attach grant", () => {
  const FROZEN_FATAL: FatalErrorDetails = {
    code: "SANDBOX_FROZEN",
    reason: "This sandbox is paused because your credits ran out.",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };

  /** A session whose provider is counted and whose relay dials are counted. */
  function buildCountedSession(
    relay: FakeRelayHost,
    provider: RemoteSessionOptions<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >["grantProvider"],
  ) {
    const counts = { provider: 0, dials: 0 };
    const lease = new MutableBearerLease("user-bearer", "user-1");
    const session = new RemoteSession({
      ...buildSessionOptions(relay, lease, null),
      grantProvider: (sequence, attempt) => {
        counts.provider += 1;
        return provider(sequence, attempt);
      },
      webSocketFactory: {
        create: (url, priority) => {
          counts.dials += 1;
          return relay.factory.create(url, priority);
        },
      },
    });
    return { session, counts };
  }

  const refusedProvider = () =>
    Promise.resolve({
      kind: "refused" as const,
      fatal: FROZEN_FATAL,
      detail:
        "authn refused the mint: the sandbox is frozen (HTTP 402 sandbox_frozen)",
      context: "",
    });

  it(
    "passes the membership retry cause to browser streams while membership grant provisioning is unavailable",
    async () => {
      const relay = new FakeRelayHost();
      const counts = { provider: 0, dials: 0 };
      const retryCause: FatalErrorDetails = {
        code: "TEAM_MEMBERSHIP_UNAVAILABLE",
        reason:
          "Membership could not be checked. Check your connection and try again.",
        retryable: true,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      const lease = new MutableBearerLease("user-bearer", "user-1");
      const session = new RemoteSession({
        ...buildSessionOptions(relay, lease, null),
        streamRegistry: hostStreamRpcRegistry,
        grantProvider: () => {
          counts.provider += 1;
          return Promise.resolve({
            kind: "unavailable" as const,
            retryCause,
            detail: "team membership could not be checked",
            context: "",
          });
        },
        webSocketFactory: {
          create: (url, priority) => {
            counts.dials += 1;
            return relay.factory.create(url, priority);
          },
        },
      });
      const transitions: Array<{
        status: string;
        retryCause: FatalErrorDetails | null;
      }> = [];
      const browserSessions = new BrowserSessionsStreamClient({
        wsStreamClient: new RemoteStreamClient(session),
        scope: { kind: "epic", epicId: "epic-1" },
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: (_status, _reason, _retryCause) => {
            transitions.push({
              status: _status,
              retryCause: _retryCause,
            });
          },
        },
      });

      try {
        session.start();
        await vi.waitFor(
          () =>
            expect(transitions).toContainEqual({
              status: "reconnecting",
              retryCause,
            }),
          WAIT,
        );
        await vi.waitFor(
          () => expect(counts.provider).toBeGreaterThanOrEqual(2),
          WAIT,
        );

        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
        expect(counts.dials).toBe(0);
        expect(relay.openBearers).toEqual([]);
      } finally {
        browserSessions.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "goes terminal at once on a refused grant, with the SANDBOX_FROZEN fatal, and reports the close once",
    async () => {
      const relay = new FakeRelayHost();
      const { session } = buildCountedSession(relay, refusedProvider);
      let closedEvents = 0;
      session.onClosed(() => {
        closedEvents += 1;
      });
      try {
        session.start();
        await vi.waitFor(() => expect(session.isClosed()).toBe(true), WAIT);
        expect(session.terminalFatal()).toEqual(FROZEN_FATAL);
        expect(closedEvents).toBe(1);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "calls the provider exactly once and opens no relay socket, even well past the first reconnect backoff",
    async () => {
      const relay = new FakeRelayHost();
      const { session, counts } = buildCountedSession(relay, refusedProvider);
      try {
        session.start();
        await vi.waitFor(() => expect(counts.provider).toBe(1), WAIT);
        // Past the first reconnect rung (jittered floor 500 ms, 1 s nominal),
        // and past the second, so a scheduled redial would have called again.
        await new Promise((resolve) => setTimeout(resolve, 2_500));

        expect(counts.provider).toBe(1);
        expect(counts.dials).toBe(0);
        expect(relay.openBearers).toEqual([]);
        expect(session.isClosed()).toBe(true);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "rejects a call parked on the session with the SANDBOX_FROZEN fatal, not as a retryable transport loss",
    async () => {
      const relay = new FakeRelayHost();
      const { session } = buildCountedSession(relay, refusedProvider);
      try {
        session.start();
        const error: unknown = await session
          .sendUnary(
            "host.status",
            {},
            null,
            null,
            null,
            undefined,
            false,
            null,
          )
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        expect(error).not.toBeNull();
        expect(error).not.toBeInstanceOf(RetryableTransportError);
        const fatal =
          error instanceof HostTransportFailureError ||
          error instanceof HostRpcError
            ? error.fatalDetails
            : null;
        expect(fatal?.code).toBe("SANDBOX_FROZEN");
        expect(relay.unaryRequests).toEqual([]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "control: a provider answering unavailable keeps the session reconnecting, calling it again and again",
    async () => {
      const relay = new FakeRelayHost();
      const { session, counts } = buildCountedSession(relay, () =>
        Promise.resolve({
          kind: "unavailable" as const,
          detail: "authn answered HTTP 503",
          context: "",
        }),
      );
      try {
        session.start();
        await vi.waitFor(
          () => expect(counts.provider).toBeGreaterThanOrEqual(2),
          WAIT,
        );

        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
        expect(counts.dials).toBe(0);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

function startSession(): {
  readonly relay: FakeRelayHost;
  readonly session: RemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >;
  readonly streamClient: RemoteStreamClient<
    VersionedRpcRegistry,
    typeof hostStreamRpcRegistry
  >;
} {
  const relay = new FakeRelayHost();
  relay.streamManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  const session = new RemoteSession({
    ...buildSessionOptions(
      relay,
      new MutableBearerLease("valid-token", "user-1"),
      null,
    ),
    streamRegistry: hostStreamRpcRegistry,
  });
  const streamClient = new RemoteStreamClient<
    VersionedRpcRegistry,
    typeof hostStreamRpcRegistry
  >(session);
  session.start();
  return { relay, session, streamClient };
}

describe("RemoteSession: visible chats on relay rebuild", () => {
  it(
    "opens both visible panes first in one turn with the same declarations and checks",
    async () => {
      const { relay, session } = startSession();
      try {
        const claims: string[] = [];
        const checks: string[] = [];
        const frames = vi.spyOn(relay.received, "arrived");
        const declarations = (): string[] =>
          frames.mock.calls
            .filter(([message]) => message.type === MuxFrameType.SUBSCRIBE)
            .map(([message]) => JSON.stringify(message));
        const chat = (chatId: string) =>
          session.subscribeWithParamsProvider(
            "chat.subscribe",
            Object.assign(() => ({ epicId: "e", chatId }), {
              claimDeclaration: () => {
                claims.push(chatId);
                return true;
              },
              declarationStillAuthorized: () => {
                checks.push(chatId);
                return true;
              },
            }),
          );
        const hidden = chat("hidden");
        const drafts = session.subscribe("drafts.subscribe", {});
        const left = chat("left");
        const other = chat("other");
        const right = chat("right");
        const readDraft = vi.fn(() => true);
        drafts.setChatVisibilityReader?.(readDraft);
        let shown = false;
        let sameTurn: string[] = [];
        const readLeft = vi.fn(() => {
          queueMicrotask(() => {
            sameTurn = claims.slice();
          });
          return shown;
        });
        left.setChatVisibilityReader?.(readLeft);
        right.setChatVisibilityReader?.(() => true);
        hidden.setChatVisibilityReader?.(() => !shown);
        await relay.received.next(subscribeOf(right));
        const initial = declarations();
        expect(initial).toHaveLength(5);
        expect(claims).toEqual(["hidden", "left", "other", "right"]);
        expect(readLeft).not.toHaveBeenCalled();
        const initialChecks = checks.splice(0);
        expect(new Set(initialChecks)).toEqual(new Set(claims));
        claims.length = 0;
        frames.mockClear();

        // Switch panes during the outage. No new subscription is needed.
        const rebuilt = relay.received.next(subscribeOf(other));
        relay.dropCurrentConnection();
        shown = true;
        await rebuilt;
        expect(readLeft).toHaveBeenCalledTimes(1);
        expect(readDraft).not.toHaveBeenCalled();
        expect(sameTurn).toEqual(["left", "right", "hidden", "other"]);
        expect(checks.sort()).toEqual(initialChecks.sort());
        expect(declarations()).toEqual([
          initial[2],
          initial[4],
          initial[0],
          initial[1],
          initial[3],
        ]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it.each(["absent", "hidden"])(
    "preserves insertion order with visibility %s",
    async (visibility) => {
      const { relay, session } = startSession();
      try {
        const a = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "a",
        });
        session.subscribe("drafts.subscribe", {});
        const b = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "b",
        });
        if (visibility === "hidden") {
          a.setChatVisibilityReader?.(() => false);
          b.setChatVisibilityReader?.(() => false);
        }
        await relay.received.next(subscribeOf(b));
        const original = relay.subscribeStreamIds.slice();
        const rebuilt = relay.received.next(subscribeOf(b));
        relay.dropCurrentConnection();
        await rebuilt;
        expect(relay.subscribeStreamIds.slice(3)).toEqual(original);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps a throwing reader in place and skips a chat closed during the scan",
    async () => {
      const { relay, session } = startSession();
      try {
        const stale = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "stale",
        });
        const closed = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "closed",
        });
        const visible = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "visible",
        });
        stale.setChatVisibilityReader?.(() => {
          throw new Error("view gone");
        });
        visible.setChatVisibilityReader?.(() => {
          closed.close();
          return true;
        });
        await relay.received.next(subscribeOf(visible));
        const [first, , last] = relay.subscribeStreamIds;
        const rebuilt = relay.received.next(subscribeOf(stale));
        relay.dropCurrentConnection();
        await rebuilt;
        expect(relay.subscribeStreamIds.slice(3)).toEqual([last, first]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "delivers a hidden approval and question after a second drop during recovery",
    async () => {
      const { relay, session } = startSession();
      try {
        const params = { epicId: "e", chatId: "hidden" };
        const hidden = session.subscribe("chat.subscribe", params);
        const visible = session.subscribe("chat.subscribe", {
          epicId: "e",
          chatId: "shown",
        });
        visible.setChatVisibilityReader?.(() => true);
        const delivered = Promise.withResolvers<void>();
        const kinds: string[] = [];
        hidden.onServerFrame((frame) => {
          kinds.push(frame.kind);
          if (frame.kind === "requestOpened") delivered.resolve();
        });
        await relay.received.next(subscribeOf(visible));
        const [behind, ahead] = relay.subscribeStreamIds;
        if (behind === undefined) throw new Error("missing hidden chat");
        const firstOpen = relay.received.next(subscribeOf(visible));
        relay.dropCurrentConnection();
        await firstOpen;
        const recovered = relay.received.next(
          (message) =>
            relay.openBearers.length === 3 && subscribeOf(hidden)(message),
        );
        relay.dropCurrentConnection();
        await recovered;
        expect(relay.subscribeStreamIds.slice(-2)).toEqual([ahead, behind]);
        const head = { ...params, hasBinaryPayload: false };
        await relay.sendStreamFrame(
          behind,
          {
            ...head,
            kind: "approvalRequested",
            approval: {
              approvalId: "a",
              toolName: "bash",
              description: "Run",
              input: null,
              requestedAt: 1000,
            },
          },
          null,
          QosClass.INTERACTIVE,
        );
        await relay.sendStreamFrame(
          behind,
          {
            ...head,
            kind: "requestOpened",
            request: {
              id: "q",
              blockId: "b",
              responders: "owner",
              settlement: null,
              kind: "input",
              payload: {
                title: "Which file?",
                fields: [
                  {
                    fieldId: "file",
                    label: "File",
                    type: "text",
                    options: [],
                    allowsCustomAnswer: true,
                    pick: null,
                  },
                ],
              },
            },
          },
          null,
          QosClass.INTERACTIVE,
        );
        await delivered.promise;
        expect(kinds).toEqual(["approvalRequested", "requestOpened"]);
      } finally {
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("RemoteSession subscription lifetime", () => {
  /** Every import start the relay received, as each one's session ids. */
  function sentSelections(relay: FakeRelayHost): string[][] {
    return relay.subscribeParams.map((params) =>
      (
        params as { selections: readonly { nativeSessionId: string }[] }
      ).selections.map((selection) => selection.nativeSessionId),
    );
  }

  const importCallbacks = {
    onStarted: () => undefined,
    onProgress: () => undefined,
    onComplete: () => undefined,
    onRunEndedUnseen: () => undefined,
    onConnectionStatus: () => undefined,
  };

  function startImport(
    streamClient: RemoteStreamClient<
      VersionedRpcRegistry,
      typeof hostStreamRpcRegistry
    >,
    nativeSessionId: string,
  ): SessionImportRunClient {
    return new SessionImportRunClient({
      wsStreamClient: streamClient,
      selections: [{ harness: "claude", nativeSessionId }],
      permissionMode: "supervised",
      callbacks: importCallbacks,
    });
  }

  /**
   * Routes the seal of the first SUBSCRIBE through `sealFirstSubscribe`, and
   * every other frame through the real seal.
   */
  function interceptFirstSubscribeSeal(
    sealFirstSubscribe: (
      seal: () => Promise<Uint8Array>,
    ) => Promise<Uint8Array>,
  ): { readonly intercepted: () => boolean; readonly restore: () => void } {
    const seal = NoiseChannel.prototype.encrypt;
    let intercepted = false;
    const spy = vi
      .spyOn(NoiseChannel.prototype, "encrypt")
      .mockImplementation(function (this: NoiseChannel, frame: Uint8Array) {
        if (!intercepted && encodedSubscribeStreamId(frame) !== null) {
          intercepted = true;
          return sealFirstSubscribe(() => seal.call(this, frame));
        }
        return seal.call(this, frame);
      });
    return { intercepted: () => intercepted, restore: () => spy.mockRestore() };
  }

  async function dropAndReconnect(
    relay: FakeRelayHost,
    session: RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>,
  ): Promise<void> {
    relay.dropCurrentConnection();
    await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
    await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
  }

  it.each(["open", "frame"])(
    "isolates a throwing browser %s handler from a sibling on the same connection",
    async (failure) => {
      const finishNoise = beginFakeNoiseClock();
      vi.spyOn(Math, "random").mockReturnValue(1);
      const { relay, session, streamClient } = startSession();
      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      onTestFinished(() => {
        session.close();
        return finishNoise();
      });
      // An older preload exposes browserView without the new registration method.
      const browserView: Record<string, () => null> = {};
      const key = "account-EXAMPLE-23";
      const handlers = {
        [key]() {
          const error = new Error("private frame text");
          error.stack +=
            "\n    at listener.js?private (https://example.test/private/client.js?secret=value:12:34)";
          throw error;
        },
      };
      const reconnects = vi.fn();
      const failedFrame = vi.fn(() => {
        if (failure === "frame") handlers[key]();
      });
      new BrowserSessionsStreamClient({
        wsStreamClient: streamClient,
        scope: { kind: "independent" },
        registerLoginRemoval: () =>
          failure === "open"
            ? browserView["registerDirectLoginRemoval"]()
            : null,
        callbacks: {
          onConnectionStatus: (status) => {
            if (status === "reconnecting") {
              reconnects();
              throw new Error("private reconnect text");
            }
          },
          onServerFrame: failedFrame,
        },
      });
      const received = vi.fn();
      const healthyStatuses: string[] = [];
      new BrowserSessionsStreamClient({
        wsStreamClient: streamClient,
        scope: { kind: "epic", epicId: "task" },
        callbacks: {
          onConnectionStatus: (status) => healthyStatuses.push(status),
          onServerFrame: received,
        },
      });
      const ids = relay.subscribeStreamIds;
      await advanceNoiseUntil(() => ids.length === 2, 1000, 10);
      const [broken, healthy] = ids;
      const frame = { kind: "snapshot", hasBinaryPayload: false, sessions: [] };
      const send = (id: number) =>
        relay.sendStreamFrame(id, frame, null, QosClass.INTERACTIVE);
      await send(healthy);
      await advanceNoiseUntil(() => received.mock.calls.length === 1, 1000, 10);
      for (const attempt of [0, 1, 2]) {
        const id = attempt === 0 ? broken : ids[attempt + 1];
        await send(id);
        await advanceNoiseClock(0);
        expect(reconnects).toHaveBeenCalledTimes(attempt + 1);
        expect(failedFrame).toHaveBeenCalledTimes(
          failure === "open" ? 0 : attempt + 1,
        );
        expect(relay.closesSent).toEqual([broken, ...ids.slice(2)]);
        await advanceNoiseClock(
          RECONNECT_INITIAL_BACKOFF_MS * 2 ** attempt - 1,
        );
        expect(ids).toHaveLength(attempt + 2);
        await advanceNoiseClock(1);
        expect(ids).toHaveLength(attempt + 3);
        expect(new Set(ids).size).toBe(ids.length);
        await send(healthy);
        await advanceNoiseClock(0);
        expect(received).toHaveBeenCalledTimes(attempt + 2);
      }
      if (failure === "frame") {
        // A handled first frame resets the ladder. A bad second frame must
        // still wait the initial delay, even on every subsequent subscription.
        for (const count of [5, 6]) {
          failedFrame.mockImplementationOnce(() => undefined);
          await send(ids[count - 1]);
          await advanceNoiseClock(0);
          expect(session.streamReopenStateForTests().attempts).toBe(0);
          await send(ids[count - 1]);
          await advanceNoiseClock(0);
          await advanceNoiseClock(RECONNECT_INITIAL_BACKOFF_MS - 1);
          expect(ids).toHaveLength(count);
          await advanceNoiseClock(1);
          expect(ids).toHaveLength(count + 1);
        }
      }
      expect(healthyStatuses).toEqual(["open"]);
      expect(relay.openBearers).toHaveLength(1);
      expect(relay.errors).toEqual([]);
      expect(log).toHaveBeenCalledTimes(failure === "frame" ? 10 : 6);
      const report = log.mock.calls.flat().join(" ");
      expect(report).toContain("browser.sessions");
      expect(report).toContain(`streamId=${broken}`);
      expect(report).not.toContain(key);
      expect(report).toMatch(/browser-sessions-stream-client\.ts:\d+:\d+/);
      if (failure === "frame") expect(report).toContain("client.js:12:34");
      for (const [message] of log.mock.calls) {
        for (const frame of String(message).split("\n").slice(1)) {
          expect(frame).toMatch(/^[\w.-]+\.[cm]?[jt]sx?:\d+:\d+$/);
        }
      }
      expect(report).not.toContain("private frame text");
      expect(report).not.toContain("private reconnect text");
    },
    TEST_BUDGET_MS,
  );

  it.each(["request in frame", "force in frame", "force in reconnecting"])(
    "leaves the reopen to the handshake after a handler triggers a full rebuild (%s)",
    async (where) => {
      const finishNoise = beginFakeNoiseClock();
      vi.spyOn(Math, "random").mockReturnValue(1);
      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const { relay, session } = startSession();
      onTestFinished(() => {
        session.close();
        return finishNoise();
      });
      const stream = session.subscribe(
        "host.notifications.cloudFeed.subscribe",
        {},
      );
      let forced = false;
      stream.onStatusChange((status) => {
        if (
          where === "force in reconnecting" &&
          status === "reconnecting" &&
          !forced
        ) {
          forced = true;
          session.forceReconnect("user-retry");
        }
      });
      const receive = vi.fn().mockImplementationOnce(() => {
        if (where === "request in frame") stream.requestReconnect();
        if (where === "force in frame") session.forceReconnect("user-retry");
        throw new Error("bad snapshot");
      });
      stream.onServerFrame(receive);
      const ids = relay.subscribeStreamIds;
      const send = (id: number) =>
        relay.sendStreamFrame(
          id,
          { kind: "snapshot", hasBinaryPayload: false },
          null,
          QosClass.INTERACTIVE,
        );
      await advanceNoiseUntil(() => ids.length === 1, 1000, 10);
      await send(ids[0]);
      await advanceNoiseUntil(() => ids.length === 2, 2000, 10);
      await send(ids[1]);
      await advanceNoiseClock(0);
      expect(receive).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledOnce();
      expect(relay.openBearers).toHaveLength(2);
      await advanceNoiseClock(RECONNECT_INITIAL_BACKOFF_MS);
      expect(ids).toHaveLength(2);
      expect(session.streamReopenStateForTests().timers).toBe(0);
      expect(relay.errors).toEqual([]);
    },
    TEST_BUDGET_MS,
  );

  it("does not arm a reopen if the owner closes from a reconnecting callback", async () => {
    const { relay, session } = startSession();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => {
      session.close();
      log.mockRestore();
    });
    const stream = session.subscribe(
      "host.notifications.cloudFeed.subscribe",
      {},
    );
    stream.onServerFrame(() => {
      throw new Error("bad snapshot");
    });
    const statuses: string[] = [];
    stream.onStatusChange((status) => {
      statuses.push(status);
      if (status === "reconnecting") stream.close();
    });
    await vi.waitFor(
      () => expect(relay.subscribeStreamIds).toHaveLength(1),
      WAIT,
    );
    await relay.sendStreamFrame(
      relay.subscribeStreamIds[0],
      { kind: "snapshot", hasBinaryPayload: false },
      null,
      QosClass.INTERACTIVE,
    );
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce(), WAIT);
    expect(statuses).toEqual(["open", "reconnecting", "closed"]);
    expect(session.streamReopenStateForTests()).toEqual({
      timers: 0,
      attempts: 0,
      capacityStreaks: 0,
    });
    expect(session.isReady()).toBe(true);
  });

  /**
   * The remote carrier reports `open` only with the host's first frame, while
   * the SUBSCRIBE went out earlier. These hosts receive the SUBSCRIBE and answer
   * nothing, then the connection drops: the host has the start request, and a
   * replay of it would start the work twice. Each case then opens a second
   * subscription of the same method after the reconnect, so every subscribe the
   * reconnect sent has reached the relay before the list is read.
   */
  it(
    "re-opens a batch delete as observe, never re-sending its start",
    async () => {
      const { relay, session, streamClient } = startSession();
      const onConnectionStatus = vi.fn();
      const batchCallbacks = {
        onTargetStarted: () => undefined,
        onTargetPhase: () => undefined,
        onTargetOutput: () => undefined,
        onTargetComplete: () => undefined,
        onTargetFailed: () => undefined,
        onCommandComplete: () => undefined,
        onCommandFailed: () => undefined,
        onBackoffEntered: () => undefined,
      };
      const batch = new WorktreeDeleteBatchStreamClient({
        wsStreamClient: streamClient,
        commandId: "6f1a6a0e-1f0f-4a1e-9f0d-1b6f0c2c9f11",
        source: "settings",
        targets: [{ worktreePath: "/wt/a", scripts: null, stopOwners: false }],
        callbacks: { ...batchCallbacks, onConnectionStatus },
      });
      try {
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        await dropAndReconnect(relay, session);
        const sentinel = new WorktreeDeleteBatchStreamClient({
          wsStreamClient: streamClient,
          commandId: "0b6b8c1e-3a4d-4f2e-8c9a-5d7e6f1a2b3c",
          source: "settings",
          targets: [
            { worktreePath: "/wt/sentinel", scripts: null, stopOwners: false },
          ],
          callbacks: { ...batchCallbacks, onConnectionStatus: () => undefined },
        });
        try {
          await vi.waitFor(
            () =>
              expect(relay.subscribeParams).toContainEqual(
                expect.objectContaining({
                  commandId: "0b6b8c1e-3a4d-4f2e-8c9a-5d7e6f1a2b3c",
                }),
              ),
            WAIT,
          );
          expect(
            relay.subscribeParams.map((params) => {
              const { mode, commandId } = params as {
                mode: string;
                commandId: string;
              };
              return { mode, commandId };
            }),
          ).toEqual([
            {
              mode: "start",
              commandId: "6f1a6a0e-1f0f-4a1e-9f0d-1b6f0c2c9f11",
            },
            {
              mode: "observe",
              commandId: "6f1a6a0e-1f0f-4a1e-9f0d-1b6f0c2c9f11",
            },
            {
              mode: "start",
              commandId: "0b6b8c1e-3a4d-4f2e-8c9a-5d7e6f1a2b3c",
            },
          ]);
          expect(onConnectionStatus).toHaveBeenCalledWith(
            expect.objectContaining({
              status: "reconnecting",
              startSent: true,
            }),
          );
        } finally {
          sentinel.close();
        }
      } finally {
        batch.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "re-opens a session import attach-only, never re-sending its selections",
    async () => {
      const { relay, session, streamClient } = startSession();
      const run = startImport(streamClient, "session-a");
      try {
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        await dropAndReconnect(relay, session);
        const sentinel = startImport(streamClient, "sentinel");
        try {
          await vi.waitFor(
            () => expect(relay.subscribeParams).toHaveLength(3),
            WAIT,
          );
          expect(sentSelections(relay)).toEqual([
            ["session-a"],
            [],
            ["sentinel"],
          ]);
        } finally {
          sentinel.close();
        }
      } finally {
        run.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "replays an import's selections whose start failed to seal, since nothing reached the host",
    async () => {
      const { relay, session, streamClient } = startSession();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      const seal = interceptFirstSubscribeSeal(() =>
        Promise.reject(new Error("seal failed")),
      );
      const run = startImport(streamClient, "session-a");
      try {
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        const sentinel = startImport(streamClient, "sentinel");
        try {
          await vi.waitFor(
            () => expect(relay.subscribeParams).toHaveLength(2),
            WAIT,
          );
          expect(seal.intercepted()).toBe(true);
          expect(sentSelections(relay)).toEqual([["session-a"], ["sentinel"]]);
        } finally {
          sentinel.close();
        }
      } finally {
        seal.restore();
        run.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "replays an import's selections whose start was still sealing when the connection went",
    async () => {
      const { relay, session, streamClient } = startSession();
      await vi.waitFor(() => expect(session.isReady()).toBe(true), WAIT);
      const gate = Promise.withResolvers<void>();
      const seal = interceptFirstSubscribeSeal(async (sealNow) => {
        await gate.promise;
        return sealNow();
      });
      const run = startImport(streamClient, "session-a");
      try {
        await vi.waitFor(() => expect(seal.intercepted()).toBe(true), WAIT);
        await dropAndReconnect(relay, session);
        await vi.waitFor(
          () => expect(relay.subscribeParams).toHaveLength(1),
          WAIT,
        );
        gate.resolve();
        const sentinel = startImport(streamClient, "sentinel");
        try {
          await vi.waitFor(
            () => expect(relay.subscribeParams).toHaveLength(2),
            WAIT,
          );
          expect(sentSelections(relay)).toEqual([["session-a"], ["sentinel"]]);
        } finally {
          sentinel.close();
        }
      } finally {
        gate.resolve();
        seal.restore();
        run.close();
        session.close();
      }
    },
    TEST_BUDGET_MS,
  );
});
