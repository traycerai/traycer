import {
  HOST_RESTARTING_FATAL_CODE,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import type { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  readDoorReason,
  type HostDoorReason,
} from "@traycer/protocol/framework/door-reason";
import type { HostInstance, ReleasedHostMemory } from "./released-sign-on";

/**
 * Keyed on the host's `doorReason`, never its `code`; nothing a host says starts
 * sign-in recovery. `session_revoked` takes the ordinary sign-out path.
 */
export type HostDoorStateKind =
  /** authn unreachable when opening, and no usable token on disk. */
  | "token-unavailable"
  /** The host keeps the connection under its outage exception. */
  | "access-check-delayed"
  | "keys-unavailable"
  | "clock-skew"
  | "token-expired"
  | "enrolment-broken"
  | "membership-removed"
  /** authn refused the token and its answer says the computer is a team's. */
  | "not-a-member"
  /** A second `not_admitted` after one fresh token, or a mint refusal that does not say "team". */
  | "not-admitted"
  | "host-claimed"
  /** A computer's remote door, while nobody is signed in on that computer. */
  | "nobody-signed-in"
  | "local-record-stalled"
  /** A host-only token refused with no `doorReason` and not retryable: an older host. */
  | "older-host"
  /** A newer host, never an older one. */
  | "unrecognised-refusal";

/**
 * Called exactly once, when a connection a host admitted leaves: its socket
 * closes or is torn down, or its session or client closes. A second call does
 * nothing.
 */
export type DoorAdmissionRelease = () => void;

/**
 * A stream's or a unary client's door: every answer names the host instance
 * its socket was dialed to. A transport reaches it only through
 * {@link instanceDoor}, so every instance it is given is current.
 */
export interface StreamDoorObserver {
  readonly admitted: (instance: HostInstance) => DoorAdmissionRelease;
  readonly refused: (
    details: FatalErrorDetails,
    instance: HostInstance,
  ) => void;
  /** An open that carried no credential was answered about provisioning: no refusal of a person, and proof that the host reads its records. */
  readonly probeAnswered?: (instance: HostInstance) => void;
}

/** One host's door: a unary call's (`doorFor`), or a remote session's. */
export interface HostDoorObserver {
  readonly admitted: () => DoorAdmissionRelease;
  readonly refused: (details: FatalErrorDetails) => void;
  /** {@link StreamDoorObserver.probeAnswered} */
  readonly probeAnswered?: () => void;
}

/**
 * The only door a transport holds. Each answer names the host instance its
 * attempt was dialed to, and an answer from an instance that is no longer
 * current reaches no door. A credit already granted is always released.
 */
export interface InstanceDoor {
  /** A stale instance is credited nothing; its release does nothing. */
  readonly admitted: (instance: HostInstance) => DoorAdmissionRelease;
  /** A stale instance's refusal raises no cover and is not reported. */
  readonly refused: (
    details: FatalErrorDetails,
    instance: HostInstance,
  ) => void;
  /** A stale instance's answer is not reported. */
  readonly probeAnswered: (instance: HostInstance) => void;
}

const NO_ADMISSION: DoorAdmissionRelease = () => {};

/**
 * Fences `door` by `memory`'s instances. It is built once, when the transport
 * is constructed. Every answer is fenced. The release that
 * `admitted` returned for a current instance is the door's own and runs
 * whatever has been observed since, so no credit outlives its connection.
 */
export function instanceDoor(
  door: StreamDoorObserver,
  memory: Pick<ReleasedHostMemory, "isCurrent">,
): InstanceDoor {
  return {
    admitted: (instance) =>
      memory.isCurrent(instance) ? door.admitted(instance) : NO_ADMISSION,
    refused: (details, instance) => {
      if (memory.isCurrent(instance)) door.refused(details, instance);
    },
    probeAnswered: (instance) => {
      if (memory.isCurrent(instance)) door.probeAnswered?.(instance);
    },
  };
}

/** A mint that cannot reach authn never reaches a host. */
export type HostDoorStateSource = "app" | "host" | "authn";

export type HostDoorStateRetry = "backoff" | "when-online" | "none";

export type HostDoorStateClears =
  | "token-obtained"
  | "renewal-succeeded"
  | "host-connects-once"
  | "clock-corrected"
  | "admin-restores-enrolment"
  | "admin-adds-back"
  | "account-switched"
  | "someone-signs-in"
  | "host-updated";

export interface HostDoorStatePolicy {
  readonly raisedBy: readonly HostDoorStateSource[];
  readonly blocks: boolean;
  readonly retry: HostDoorStateRetry;
  /** `null` where nothing the app can watch clears it. */
  readonly clears: HostDoorStateClears | null;
}

export const HOST_DOOR_STATE_POLICY: Readonly<
  Record<HostDoorStateKind, HostDoorStatePolicy>
> = {
  "token-unavailable": {
    raisedBy: ["app"],
    blocks: true,
    retry: "backoff",
    clears: "token-obtained",
  },
  "access-check-delayed": {
    raisedBy: ["app"],
    blocks: false,
    retry: "backoff",
    clears: "renewal-succeeded",
  },
  "keys-unavailable": {
    raisedBy: ["host"],
    blocks: true,
    retry: "backoff",
    clears: "host-connects-once",
  },
  "clock-skew": {
    raisedBy: ["host"],
    blocks: true,
    retry: "backoff",
    clears: "clock-corrected",
  },
  "token-expired": {
    raisedBy: ["app", "host"],
    blocks: true,
    retry: "when-online",
    clears: "token-obtained",
  },
  "enrolment-broken": {
    raisedBy: ["host"],
    blocks: true,
    retry: "backoff",
    clears: "admin-restores-enrolment",
  },
  "membership-removed": {
    raisedBy: ["host"],
    blocks: true,
    retry: "none",
    clears: "admin-adds-back",
  },
  "not-a-member": {
    raisedBy: ["authn"],
    blocks: true,
    retry: "none",
    clears: "account-switched",
  },
  "not-admitted": {
    raisedBy: ["host", "authn"],
    blocks: true,
    retry: "none",
    clears: "account-switched",
  },
  "host-claimed": {
    raisedBy: ["host"],
    blocks: true,
    retry: "none",
    clears: null,
  },
  "nobody-signed-in": {
    raisedBy: ["host"],
    blocks: true,
    // The cover offers no Retry; the session keeps its own ladder.
    retry: "none",
    clears: "someone-signs-in",
  },
  "local-record-stalled": {
    raisedBy: ["host"],
    blocks: true,
    retry: "backoff",
    clears: "host-connects-once",
  },
  "older-host": {
    raisedBy: ["host"],
    blocks: true,
    retry: "none",
    clears: "host-updated",
  },
  "unrecognised-refusal": {
    raisedBy: ["host"],
    blocks: true,
    retry: "none",
    clears: null,
  },
};

/** The state blocks and its cover offers no Retry: the host refuses this app for good. */
export function doorStateRefusesForGood(kind: HostDoorStateKind): boolean {
  const policy = HOST_DOOR_STATE_POLICY[kind];
  return policy.blocks && policy.retry === "none";
}

/** `detail` is the refusal's code and reason as sent; `null` for a state the app raised. */
export interface HostDoorState {
  readonly hostId: string;
  readonly kind: HostDoorStateKind;
  readonly detail: {
    readonly code: string;
    readonly doorReason: string | null;
  } | null;
}

const DOOR_REASON_STATES: Readonly<
  Record<HostDoorReason, HostDoorStateKind | null>
> = {
  keys_unavailable: "keys-unavailable",
  clock_skew: "clock-skew",
  enrolment_broken: "enrolment-broken",
  membership_removed: "membership-removed",
  host_claimed: "host-claimed",
  // Recovered by a fresh token.
  token_expired: null,
  not_admitted: null,
  session_revoked: null,
  // Answered by the owner's sign-in on the next dial.
  owner_sign_in: null,
  // Raised only from a computer's remote door: a host names this reason there
  // only to an open that declares CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1, which no
  // local open does, and the probe reports no refusal.
  not_provisioned: "nobody-signed-in",
  local_record_stalled: "local-record-stalled",
};

/** Availability can be reported even when the open carried only a probe. */
export function isClearingRestartRefusal(details: FatalErrorDetails): boolean {
  return (
    details.code === HOST_RESTARTING_FATAL_CODE &&
    details.retryable === true &&
    details.restartIntent === undefined &&
    (details.doorReason === undefined ||
      details.doorReason === "local_record_stalled")
  );
}

/** A local probe can also establish that a staged install no longer blocks this door. */
export function isLocalProvisioningAnswer(details: FatalErrorDetails): boolean {
  return (
    details.doorReason === "owner_sign_in" ||
    (details.doorReason === "not_provisioned" && details.retryable !== true)
  );
}

export function hostRefusalOf(error: HostRpcError): FatalErrorDetails | null {
  return error.fatalDetails ?? error.doorRefusal;
}

/** `TEAM_MEMBERSHIP_UNAVAILABLE` is not one: a host sends it only as retryable. */
const OLDER_HOST_TOKEN_REFUSALS: ReadonlySet<string> = new Set([
  "UNAUTHORIZED",
  "TEAM_MEMBERSHIP_REQUIRED",
]);

// A host's own error envelope, final rather than retryable: an answer from past its
// door. Marked on the error itself where the envelope is read, so this module holds
// no state of its own.
const HOST_ANSWER = Symbol("host-answer");

/**
 * Judged on the code as sent: the error narrows a code it does not know to
 * `RPC_ERROR`, and an older host's `TEAM_MEMBERSHIP_REQUIRED` is one.
 */
export function asHostAnswer(
  error: HostRpcError,
  wireCode: string,
): HostRpcError {
  if (!OLDER_HOST_TOKEN_REFUSALS.has(wireCode))
    Object.defineProperty(error, HOST_ANSWER, { value: true });
  return error;
}

/** The host answered the call and refused no token, so its door admitted the token. */
export function isAdmittingAnswer(error: HostRpcError): boolean {
  return HOST_ANSWER in error && hostRefusalOf(error) === null;
}

/**
 * A recognised reason raises its state alone, whatever its code and whether or
 * not it is retryable. With no reason, only a refusal of the token itself that is
 * not retryable does (an older host).
 */
export function hostDoorStateOfRefusal(
  details: FatalErrorDetails,
): HostDoorStateKind | null {
  const reason = readDoorReason(details.doorReason);
  if (reason === "absent")
    return details.retryable !== true &&
      OLDER_HOST_TOKEN_REFUSALS.has(details.code)
      ? "older-host"
      : null;
  if (reason === "unrecognised") return "unrecognised-refusal";
  return DOOR_REASON_STATES[reason];
}
