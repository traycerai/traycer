import {
  ENVIRONMENT_WRITE_STALE_CODE,
  staleWriteForCode,
  type EnvironmentStaleWrite,
} from "../../framework/environment-stale-write";
import {
  holdersRevisionWireFieldSchema,
  isRpcErrorCode,
  worktreeBusyHoldersSchema,
  type ContractForInstalledVersion,
  type InstalledSchemaVersion,
  type LatestContract,
  type MethodVersionRegistry,
  type RequestOf,
  type ResponseOf,
  type RpcErrorCode,
  type RpcErrorDetails,
  type SchemaVersion,
  type VersionedRpcRegistry,
  type WorktreeBusyHolder,
} from "../../framework/index";
import type {
  FatalErrorDetails,
  ManifestMethodEntry,
} from "../../framework/ws-protocol";

export type RequestOfMethod<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> = Registry[Method] extends MethodVersionRegistry
  ? RequestOf<LatestContract<Registry[Method]>>
  : never;

export type ResponseOfMethod<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> = Registry[Method] extends MethodVersionRegistry
  ? ResponseOf<LatestContract<Registry[Method]>>
  : never;

export type RequestOfMethodVersion<
  Registry extends MethodVersionRegistry,
  Version extends InstalledSchemaVersion<Registry>,
> = RequestOf<ContractForInstalledVersion<Registry, Version>>;

export type ResponseOfMethodVersion<
  Registry extends MethodVersionRegistry,
  Version extends InstalledSchemaVersion<Registry>,
> = ResponseOf<ContractForInstalledVersion<Registry, Version>>;

/**
 * "Method `method` must be advertised at `version` or higher, in the same
 * major." Attached to a request as `HostRequestOptions.requiredHostMethodVersion`
 * (clients/shared) and checked by both transports between `openAck` and the
 * request frame; below the floor the dispatch is refused pre-send with
 * {@link HostMethodVersionUnsatisfiedError}.
 */
export interface RequiredHostMethodVersion {
  readonly method: string;
  readonly version: SchemaVersion;
}

export interface UnaryCallerContract<
  Version extends SchemaVersion = SchemaVersion,
> {
  readonly callerVersion: Version;
  readonly fallbackWireVersions: readonly SchemaVersion[];
}

export type UnaryRequestVersionSelection =
  | RequiredHostMethodVersion
  | (UnaryCallerContract & {
      readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
    })
  | null;

/**
 * An alternate major proves its 0 floor. Higher minors require a concrete
 * advertisement. Candidate versions come from the caller, so installing a
 * bridge does not expand the versions an existing caller may send.
 */
export function selectUnaryPeerVersion(
  peer: ManifestMethodEntry | undefined,
  caller: UnaryCallerContract | undefined,
  method: string,
  requestId: string,
): SchemaVersion | HostRpcError | undefined {
  if (caller === undefined) return peer;
  const { callerVersion, fallbackWireVersions } = caller;
  if (peer !== undefined) {
    const supports = (version: SchemaVersion): boolean =>
      peer.major === version.major
        ? peer.minor >= version.minor
        : version.minor === 0 &&
          peer.supportedMajors?.includes(version.major) === true;
    if (supports(callerVersion)) return callerVersion;
    const fallback = fallbackWireVersions.find(
      (version) =>
        (version.major < callerVersion.major ||
          (version.major === callerVersion.major &&
            version.minor < callerVersion.minor)) &&
        supports(version),
    );
    if (fallback !== undefined) return fallback;
  }
  return new HostRpcError({
    code: peer === undefined ? "E_HOST_UNSUPPORTED" : "DOWNGRADE_UNSUPPORTED",
    message: `Host serves no allowed wire version for '${method}'`,
    requestId,
    method,
    fatalDetails: null,
  });
}

/**
 * Both transports require evidence of the same major and at least the
 * requested minor. An absent entry fails. Even a higher canonical major
 * cannot show which minor a downgrade to the required major would serve.
 */
export function negotiatedVersionMeetsRequirement(
  negotiated: SchemaVersion | undefined,
  requirement: RequiredHostMethodVersion,
): boolean {
  if (negotiated === undefined) return false;
  return (
    negotiated.major === requirement.version.major &&
    negotiated.minor >= requirement.version.minor
  );
}

/** Preserve the codes the compatibility probe classifies when a mux request
 * is rejected before dispatch or from a cached session verdict. Other
 * terminal codes are still transport failures on those paths. */
export function remoteTerminalRpcErrorCode(
  code: string | undefined,
): RpcErrorCode {
  return code === "INCOMPATIBLE" || code === "DOWNGRADE_UNSUPPORTED"
    ? code
    : "RPC_ERROR";
}

export class HostRpcError extends Error {
  readonly code: RpcErrorCode;
  readonly requestId: string;
  readonly method: string;
  readonly fatalDetails: FatalErrorDetails | null;
  /**
   * Typed holder inventory on `WORKTREE_BUSY` and
   * `WORKTREE_HOLDERS_CHANGED`. `null` when the envelope omitted it (old
   * host), carried a different code, or failed schema parse.
   */
  readonly holders: readonly WorktreeBusyHolder[] | null;
  /**
   * Opaque host digest of that inventory. `null` when the envelope omitted
   * it, carried a different code, or was not a non-empty string.
   */
  readonly holdersRevision: string | null;
  /**
   * Who changed the item and its current revision, on
   * `ENVIRONMENT_WRITE_STALE`. `null` on every other code, when the envelope
   * omitted it, or when it failed schema parse.
   */
  readonly staleWrite: EnvironmentStaleWrite | null;
  /** In the shape a door refusal takes; `null` on every other answer: the socket stays up. */
  readonly doorRefusal: FatalErrorDetails | null;

  constructor(details: {
    code: RpcErrorCode;
    message: string;
    requestId: string;
    method: string;
    fatalDetails: FatalErrorDetails | null;
    holders?: readonly WorktreeBusyHolder[] | null;
    holdersRevision?: string | null;
    staleWrite?: EnvironmentStaleWrite | null;
    doorRefusal?: FatalErrorDetails | null;
  }) {
    super(details.message);
    this.name = "HostRpcError";
    this.code = details.code;
    this.requestId = details.requestId;
    this.method = details.method;
    this.fatalDetails = details.fatalDetails;
    this.holders = isHolderCarryingCode(details.code)
      ? (details.holders ?? null)
      : null;
    this.holdersRevision = isHolderCarryingCode(details.code)
      ? (details.holdersRevision ?? null)
      : null;
    this.staleWrite =
      details.code === ENVIRONMENT_WRITE_STALE_CODE
        ? (details.staleWrite ?? null)
        : null;
    this.doorRefusal = details.doorRefusal ?? null;
  }

  static fromErrorDetails(
    error: RpcErrorDetails,
    requestId: string,
    method: string,
  ): HostRpcError {
    return new HostRpcError({
      code: error.code,
      message: error.message,
      requestId,
      method,
      fatalDetails: null,
      holders: holdersForBusyCode(error.code, error.holders),
      holdersRevision: holdersRevisionForBusyCode(
        error.code,
        error.holdersRevision,
      ),
      staleWrite: staleWriteForCode(error.code, error.staleWrite),
    });
  }

  static fromWireEnvelope(
    error: {
      readonly code: string;
      readonly message: string;
      readonly holders?: unknown;
      readonly holdersRevision?: unknown;
      readonly staleWrite?: unknown;
      readonly retryable?: boolean;
      readonly doorReason?: string;
    },
    requestId: string,
    method: string,
  ): HostRpcError {
    const doorReason = error.doorReason;
    return new HostRpcError({
      code: isRpcErrorCode(error.code) ? error.code : "RPC_ERROR",
      message: error.message,
      requestId,
      method,
      fatalDetails: null,
      holders: holdersForBusyCode(error.code, error.holders),
      holdersRevision: holdersRevisionForBusyCode(
        error.code,
        error.holdersRevision,
      ),
      staleWrite: staleWriteForCode(error.code, error.staleWrite),
      doorRefusal:
        doorReason === undefined
          ? null
          : {
              code: error.code,
              reason: error.message,
              incompatibleMethods: null,
              upgradeGuidance: null,
              ...(error.retryable === true ? { retryable: true } : {}),
              doorReason,
            },
    });
  }
}

/**
 * Refuse before sending when the handshake misses the requested floor.
 * A retry may reach the same incompatible host, so this `HostRpcError`
 * is non-retryable. Catch the class for method-specific messages because
 * other failures share its code.
 */
export class HostMethodVersionUnsatisfiedError extends HostRpcError {
  readonly requirement: RequiredHostMethodVersion;
  /** What the connection advertised, or `null` when it advertised nothing. */
  readonly negotiated: SchemaVersion | null;

  constructor(details: {
    requirement: RequiredHostMethodVersion;
    negotiated: SchemaVersion | undefined;
    requestId: string;
    method: string;
    hostId: string;
  }) {
    const advertised =
      details.negotiated === undefined
        ? "not advertised"
        : `${String(details.negotiated.major)}.${String(details.negotiated.minor)}`;
    super({
      code: "DOWNGRADE_UNSUPPORTED",
      message: `Host '${details.hostId}' negotiated '${details.requirement.method}' at ${advertised}, below the ${String(details.requirement.version.major)}.${String(details.requirement.version.minor)} this '${details.method}' call requires`,
      requestId: details.requestId,
      method: details.method,
      fatalDetails: null,
    });
    this.name = "HostMethodVersionUnsatisfiedError";
    this.requirement = details.requirement;
    this.negotiated = details.negotiated ?? null;
  }
}

function isHolderCarryingCode(code: string): boolean {
  return code === "WORKTREE_BUSY" || code === "WORKTREE_HOLDERS_CHANGED";
}

function holdersForBusyCode(
  code: string,
  holders: unknown,
): readonly WorktreeBusyHolder[] | null {
  if (!isHolderCarryingCode(code)) {
    return null;
  }
  if (holders === undefined || holders === null) {
    return null;
  }
  const parsed = worktreeBusyHoldersSchema.safeParse(holders);
  return parsed.success ? parsed.data : null;
}

function holdersRevisionForBusyCode(
  code: string,
  revision: unknown,
): string | null {
  if (!isHolderCarryingCode(code)) return null;
  const parsed = holdersRevisionWireFieldSchema.safeParse(revision);
  if (
    !parsed.success ||
    parsed.data === undefined ||
    parsed.data.length === 0
  ) {
    return null;
  }
  return parsed.data;
}

/** The request id a caller-closed remote session rejects its pending calls with: none was answered. */
export const SESSION_CLOSE_REQUEST_ID = "session-close";

export class HostTransportFailureError extends HostRpcError {
  constructor(details: {
    code: RpcErrorCode;
    message: string;
    requestId: string;
    method: string;
    fatalDetails: FatalErrorDetails | null;
    doorRefusal?: FatalErrorDetails | null;
  }) {
    super(details);
    this.name = "HostTransportFailureError";
  }
}

/**
 * A request that had to go out under its key was not sent, because the host on
 * this connection takes none. {@link markRequestNotSent} applies to it.
 */
export class IdempotencyKeyUnsupportedError extends HostTransportFailureError {
  constructor(details: {
    readonly requestId: string;
    readonly method: string;
  }) {
    const message = `Remote session cannot honour the idempotency key '${details.method}' requires`;
    super({
      code: "RPC_ERROR",
      message,
      requestId: details.requestId,
      method: details.method,
      fatalDetails: {
        code: "RPC_ERROR",
        reason: message,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    this.name = "IdempotencyKeyUnsupportedError";
  }
}

export class RetryableTransportError extends HostTransportFailureError {
  /**
   * True when replay depends on negotiated key deduplication. Once true,
   * `HostRequestOptions.replayMustBeKeyed` must stay set for the episode.
   * A pre-send failure or a shutdown refusal before method entry does
   * not by itself require a key, but neither clears an earlier requirement.
   * Every construction must state its grounds because
   * `false` assumed by omission would silently license exactly the unkeyed
   * replay this field exists to prevent.
   */
  readonly replaySafetyFromKey: boolean;

  constructor(details: {
    code: RpcErrorCode;
    message: string;
    requestId: string;
    method: string;
    fatalDetails: FatalErrorDetails | null;
    doorRefusal?: FatalErrorDetails | null;
    replaySafetyFromKey: boolean;
  }) {
    super(details);
    this.name = "RetryableTransportError";
    this.replaySafetyFromKey = details.replaySafetyFromKey;
  }
}

export class HostRequestAbortedError extends HostTransportFailureError {
  /**
   * Always specify whether this attempt was sent or an earlier one in the
   * episode lost its reply after dispatch. Abort stops waiting but cannot
   * recall work the host may already be running.
   */
  readonly mayHaveDispatched: boolean;

  constructor(details: {
    message: string;
    requestId: string;
    method: string;
    mayHaveDispatched: boolean;
  }) {
    super({
      code: "RPC_ERROR",
      message: details.message,
      requestId: details.requestId,
      method: details.method,
      fatalDetails: null,
    });
    this.name = "HostRequestAbortedError";
    this.mayHaveDispatched = details.mayHaveDispatched;
  }
}

/**
 * Failures whose request was already handed to a live connection when the
 * connection ended, so the host may have run it. Keyed by identity: the mark
 * changes nothing about the error a consumer receives (class, fields, name),
 * and a site that re-wraps or copies an error must carry the mark itself.
 */
const reachedHostFailures = new WeakSet<HostRpcError>();

/** A typed update refusal proving that this attempt did not enter dispatch. */
const updateRestartRefusalsBeforeEntry = new WeakSet<HostRpcError>();

export function wasUpdateRestartRefusedBeforeEntry(error: unknown): boolean {
  return (
    error instanceof HostRpcError && updateRestartRefusalsBeforeEntry.has(error)
  );
}

export function markUpdateRestartRefusedBeforeEntry<
  Failure extends HostRpcError,
>(error: Failure): Failure {
  updateRestartRefusalsBeforeEntry.add(error);
  return error;
}

/**
 * Mark failures after dispatch, including a pending close, fatal stream
 * failure or unreadable answer. They can share a class with host refusals.
 */
export function markMayHaveReachedHost(error: HostRpcError): void {
  reachedHostFailures.add(error);
}

const REQUEST_NOT_SENT = Symbol("request-not-sent");

/** Records a local decision made before this request could reach the wire. */
export function markRequestNotSent<Failure extends HostRpcError>(
  error: Failure,
): Failure {
  Object.defineProperty(error, REQUEST_NOT_SENT, { value: true });
  return error;
}

/** A later unsent attempt cannot settle an earlier attempt that may have run. */
export function wasRequestNotSent(error: HostRpcError): boolean {
  return REQUEST_NOT_SENT in error && !reachedHostFailures.has(error);
}

/**
 * Records that the attempt `error` ended wrote nothing. It speaks for that
 * attempt alone: a layer that ends an episode whose earlier attempt was sent
 * hands on an error without the mark. The same mark as
 * {@link markRequestNotSent}, so {@link mayHaveReachedHost} and
 * {@link wasRequestNotSent} cannot disagree about one failure.
 */
export function markNeverSent(error: HostRpcError): void {
  markRequestNotSent(error);
}

/**
 * A true result means the host may have run the request. Never report
 * non-execution for a non-idempotent call after uncertain dispatch.
 * This includes failures marked by markMayHaveReachedHost, dispatched
 * aborts, dropped keyed sends and unattested transport failures, even
 * from an earlier attempt.
 *
 * False alone cannot prove non-execution. It covers known pre-send failures,
 * values outside `HostRpcError` and the host's own error envelopes.
 * A method can fail partway through or finish before its result is rejected
 * or exceeds the response limit. Interpret the code using its contract.
 */
export function mayHaveReachedHost(error: unknown): boolean {
  if (!(error instanceof HostRpcError)) return false;
  if (reachedHostFailures.has(error)) return true;
  if (wasRequestNotSent(error)) return false;
  if (error instanceof HostRequestAbortedError) return error.mayHaveDispatched;
  if (error instanceof RetryableTransportError) {
    return error.replaySafetyFromKey;
  }
  return (
    error instanceof HostTransportFailureError && error.fatalDetails === null
  );
}

/**
 * Mark response-frame error envelopes by identity. Local failures before
 * or after dispatch can share the host answer's class and code.
 */
const targetAnswers = new WeakSet<HostRpcError>();

/** Records that `error` is the host's own answer to the request. */
export function markTargetAnswer(error: HostRpcError): void {
  targetAnswers.add(error);
}

/**
 * True for the host's own error envelope. A false result says nothing
 * about dispatch. A keyed resend may have run despite a local failure.
 */
export function isTargetAnswer(error: unknown): boolean {
  return error instanceof HostRpcError && targetAnswers.has(error);
}

/**
 * This attempt wrote no frame. Supply local, non-null fatal details to
 * distinguish the refusal from an unattested drop. Omit `retryable` to
 * prevent retry. If an earlier attempt was sent, the retry messenger
 * wraps this error so the episode's outcome stays uncertain.
 */
export function transportFailureBeforeSend(details: {
  readonly message: string;
  readonly requestId: string;
  readonly method: string;
}): HostTransportFailureError {
  return markRequestNotSent(
    new HostTransportFailureError({
      code: "RPC_ERROR",
      message: details.message,
      requestId: details.requestId,
      method: details.method,
      fatalDetails: {
        code: "RPC_ERROR",
        reason: details.message,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    }),
  );
}
