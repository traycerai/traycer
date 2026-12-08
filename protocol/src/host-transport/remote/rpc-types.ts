import {
  ENVIRONMENT_WRITE_STALE_CODE,
  staleWriteForCode,
  type EnvironmentStaleWrite,
} from "../../framework/environment-stale-write";
import {
  amountDueForCode,
  isAmountDueCarryingCode,
  type SandboxAmountDue,
} from "../../framework/sandbox-amount-due";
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
 * Whether a connection's advertised version for the required method clears the
 * floor. `undefined` - the host does not advertise the method at all - does
 * not, and neither does a different major: a major is a break, so "higher"
 * across one is not the same capability.
 *
 * A host whose canonical entry sits on a HIGHER major also fails, and that is
 * fail-closed rather than a gap. Such a peer may still serve the caller's
 * major through the same-major downgrade, but its manifest entry carries only
 * the canonical `{ major, minor }` - the minor it would serve on the older
 * major is not in it - so there is no evidence here that the floor is met, and
 * a floor exists precisely because guessing is what went wrong.
 *
 * Shared by both transports so the local and remote answers cannot drift.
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
  /**
   * The payer and the amount, on a `SANDBOX_FROZEN` or `SANDBOX_CREDIT_SHORT`
   * raised for unpaid sandbox usage. `null` on every other code, on those
   * codes for any other reason, when the envelope omitted it (a host before
   * the field), or when it failed schema parse.
   */
  readonly amountDue: SandboxAmountDue | null;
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
    amountDue?: SandboxAmountDue | null;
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
    this.amountDue = isAmountDueCarryingCode(details.code)
      ? (details.amountDue ?? null)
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
      amountDue: amountDueForCode(error.code, error.amountDue),
    });
  }

  static fromWireEnvelope(
    error: {
      readonly code: string;
      readonly message: string;
      readonly holders?: unknown;
      readonly holdersRevision?: unknown;
      readonly staleWrite?: unknown;
      readonly amountDue?: unknown;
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
      amountDue: amountDueForCode(error.code, error.amountDue),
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
 * A pre-send refusal: this connection's handshake does not meet the floor the
 * caller attached to the request.
 *
 * Extends `HostRpcError` so it is non-retryable by construction - the retrying
 * messenger only retries `RetryableTransportError`, and retrying is exactly
 * wrong here, since a redial reaches the same downgraded host. Callers that
 * have their own copy for this condition (`epic.listTasks`' withdrawn-verdict
 * error, the composer's inline create refusal) catch this specific type rather
 * than matching on `code`, which several unrelated paths also produce.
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

export class RetryableTransportError extends HostTransportFailureError {
  /**
   * This retryability was earned by a NEGOTIATED KEY rather than by proof that
   * nothing was dispatched.
   *
   * The two grounds are not interchangeable and the difference decides what a
   * retry is allowed to do. A pre-dispatch failure is safe to replay however
   * the next connection is configured, because the host never saw the call. A
   * post-send failure is safe only for as long as the host is deduplicating
   * the key - so a replay of one must itself be keyed, which is what
   * `HostRequestOptions.replayMustBeKeyed` carries into the next attempt.
   *
   * Defaulted nowhere: every construction states its ground, because a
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
   * Whether the request may already have reached the host before its
   * authority was aborted: the frame had been sent on this connection, or an
   * earlier attempt of the same retry episode was sent and its answer lost.
   * An abort stops the caller from WAITING for the answer; it does not recall
   * a request the host may already be running, so a caller that reports
   * outcomes must not read a dispatched abort as "nothing happened".
   *
   * Stated at every construction, never defaulted, for the reason
   * `RetryableTransportError.replaySafetyFromKey` gives.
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
 * Records that `error` ended a request that had already been sent, for the
 * failure shapes whose class alone cannot say so: a session that closes or
 * goes terminally fatal with the request pending, a corrupt or undecodable
 * answer, a per-stream fatal after the request. Each arrives as a plain
 * `HostRpcError`, the same class a host refusal arrives as.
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
 * Whether the request this failure ended may have reached the host, so the
 * host may have run it: a caller reporting the outcome of a non-idempotent
 * request must not say it was not done.
 *
 * True for a failure marked by {@link markMayHaveReachedHost}, an abort after
 * dispatch, a keyed request dropped after it was sent, and a transport failure
 * nothing attested (the ambiguous post-send drop, and every retry episode
 * whose earlier attempt was sent). It leans true wherever the transport cannot
 * attest either way.
 *
 * False means one of two things, and the second is not "did not run": the
 * transport attests the request never reached the host (a pre-send abort, an
 * unkeyed retryable failure, a failure the host attested, a refusal from
 * {@link transportFailureBeforeSend}, a failure marked by
 * {@link markNeverSent}), or the host answered with its own
 * error envelope. A host error can follow the method's run (a partial
 * failure, a result rejected after the resolver completed, a response too
 * large to send), and whether one did is the method's contract, judged by
 * the caller from the error's code; the transport cannot know. Any value
 * that is not a `HostRpcError` reads false too.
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
 * Failures that are the HOST's own answer: the error envelope of a response
 * frame, marked where the session builds it. Every other `HostRpcError` a
 * session rejects with is unmarked, whether this side raised it before
 * dispatch (a version floor it refuses, a refusal it remembers for the
 * connection, a degrade it answers locally, a request it cannot project or
 * enqueue) or the request had already been sent (an answer it could not
 * read, a fatal that ended the pending request, a post-send transport
 * failure). Many share the class, and often the code, of an answer. Keyed by
 * identity, like `reachedHostFailures`.
 */
const targetAnswers = new WeakSet<HostRpcError>();

/** Records that `error` is the host's own answer to the request. */
export function markTargetAnswer(error: HostRpcError): void {
  targetAnswers.add(error);
}

/**
 * Whether `error` is a marked response-frame error envelope: the host's own
 * answer to the request. `false` says only that it is not one - never that the
 * request was not sent; `mayHaveReachedHost` answers that. A caller that must
 * not read a failure this side met as "the host said no" - a keyed resend of a
 * request that may already have run there - asks this rather than the class or
 * the code.
 */
export function isTargetAnswer(error: unknown): boolean {
  return error instanceof HostRpcError && targetAnswers.has(error);
}

/**
 * A refusal decided before any frame of this attempt was written.
 *
 * A `HostTransportFailureError` with null `fatalDetails` reads as having
 * reached the host: that shape is the unattested post-send drop. Non-null
 * `fatalDetails` is the not-reached shape. These details are minted here,
 * not copied off a host frame, because this attempt never left and there is
 * no frame. `retryable` stays absent, so the refusal is not retried. An
 * earlier attempt of the same episode is a different error; the retry
 * messenger wraps this one when that earlier attempt was sent, and the
 * wrapper is what reads as uncertain.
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
