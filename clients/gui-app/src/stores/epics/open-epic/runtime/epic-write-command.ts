import type {
  CommandRecord,
  CommandResolution,
  CommandSendFailure,
} from "@traycer-clients/shared/replica-runtime";
import { commandOwesWork } from "@traycer-clients/shared/replica-runtime";
import type {
  ArtifactDeleteReplyExpiry,
  LaneArtifactIdentity,
  LaneReplySighting,
  WriteCommandSendContext,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

/**
 * First re-drive delay for a host that refused a write because its idempotency
 * cache was full, doubled per attempt by the queue and clamped by
 * `COMMAND_SELF_RETRY_MAX_DELAY_MS`.
 *
 * Back off while earlier commands retire and free cache entries. Give bursts
 * time to clear without polling a busy host on every tick.
 */
const COMMAND_SATURATION_RETRY_BASE_MS = 2_000;

/**
 * First re-drive delay for a write whose unary dial kept failing while this
 * epic's lanes stayed up, doubled per attempt by the queue on the same clamp.
 *
 * Start at `DEFAULT_TRANSPORT_RETRY_POLICY.maxDelayMs` (2s) to avoid restarting
 * the transport backoff. Tune failed dials independently of replay cache
 * pressure even when both delays match.
 */
const COMMAND_DIAL_RETRY_BASE_MS = 2_000;

/**
 * First re-drive delay for a lane write main held back unsent
 * ({@link LaneWriteHeldError}), doubled per attempt by the queue on the same
 * clamp. Only main hears the index lane come back, so no event on the queue's
 * side is owed. Short, because asking again reaches main and not the host.
 */
const LANE_WRITE_HELD_RETRY_BASE_MS = 500;
import {
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { StaleHostBindingAuthorityError } from "@traycer-clients/shared/host-client/host-binding-authority-error";
import {
  updateArtifactStatusRequestSchema,
  type UpdateArtifactStatusRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  readEpicWriteAdoptionBaseline,
  type DeleteAdoptionWitness,
} from "./epic-write-adoption-baseline";

export const UNCONFIRMED_WRITE_EXPIRY = "unconfirmed-write-expiry";

export function isUnconfirmedWriteExpiry(
  resolution: CommandResolution | null,
): boolean {
  return (
    resolution?.kind === "superseded" &&
    resolution.via === UNCONFIRMED_WRITE_EXPIRY
  );
}

/** The statuses the command's own request takes, never a copy of them. */
const requestStatusSchema = updateArtifactStatusRequestSchema.shape.status;

/**
 * The written artifact as a raw row showed it when a lane write began: its
 * identity, and the written field's value then.
 */
export interface LaneWriteBaseline {
  readonly identity: LaneArtifactIdentity;
  readonly value: string | number | null;
}

export function sameLaneIdentity(
  a: LaneArtifactIdentity,
  b: LaneArtifactIdentity,
): boolean {
  return a.kind === b.kind && a.createdAt === b.createdAt;
}

/** One artifact on a move's destination path, as it was shown at the drop. */
export interface LaneChainLink {
  readonly artifactId: string;
  readonly identity: LaneArtifactIdentity;
  readonly parentId: string | null;
}

/**
 * What a rename, status change or move admitted on an index-lane session
 * carries from its enqueue. Set once there and never filled in later.
 */
export interface LaneWriteAdmission {
  readonly pair: "state2Index1" | "state2Read1";
  /** The authority the session was answering for at enqueue. */
  readonly authorityEpoch: string;
  /** `null` where no raw row said what the field held: decides no supersession. */
  readonly baseline: LaneWriteBaseline | null;
  /**
   * The artifact the write is made on, decided once at enqueue for main and
   * the queue alike: the baseline's, else the one the latest earlier write
   * of the same field from this device, still held, was made on. `null`
   * where neither: the write is then refused only once its id is answered as
   * deleted or no artifact's.
   */
  readonly identity: LaneArtifactIdentity | null;
  /**
   * A move's destination and each of its ancestors up to the root, as raw
   * rows showed them at enqueue, never the moved artifact; `[]` for a move to
   * the root and `null` for any other write. A send of the move is refused
   * once a current answer contradicts a link.
   */
  readonly destinationChain: readonly LaneChainLink[] | null;
}

/**
 * Whether main's pin showed the write's own artifact (`identity`) live, under
 * the authority the write executes on and a current record mode, as the
 * host's reply came back. Only then does a replacement seen later read as
 * coming after the request landed; a missing or mismatched sighting never
 * does. `authorityEpoch` is the write's own, or for a write carried to a
 * replacement pool session, the one that session bound it to.
 */
export function sightingShowsOwnArtifact(
  sighting: LaneReplySighting,
  authorityEpoch: string,
  identity: LaneArtifactIdentity | null,
): boolean {
  const { heardUnder, answer } = sighting;
  return (
    identity !== null &&
    heardUnder?.authorityEpoch === authorityEpoch &&
    answer.state === "live" &&
    sameLaneIdentity(answer.identity, identity)
  );
}

/**
 * Whether a write may go out as things stand now. `hold`: the task's record
 * mode, its index lane or this person's role is not current, so nothing goes
 * out and the write waits. `refuse`: access was lost, or the lane
 * answers for another authority or shows an artifact gone, replaced or moved
 * off the write's path, so the write never goes out. `superseded`: the lane
 * shows a peer's edit of the written field, so it never goes out either. A
 * write made on no index lane always reads `send`.
 */
export type LaneWriteStanding = "send" | "hold" | "refuse" | "superseded";

/**
 * What a refused retry of a write fails as once an earlier attempt of it may
 * have run: no refusal to send it again shows that it never ran.
 */
export const REFUSED_RETRY_IN_DOUBT = {
  kind: "unknown-outcome",
  reason: "The write is not sent again, and may have run",
} satisfies CommandSendFailure;

/** What a write main stops before any of it left ends as. */
export function stoppedUnsentAs(
  standing: "refuse" | "superseded",
  observedAtMs: number,
): CommandResolution {
  return standing === "refuse"
    ? { kind: "abandoned" }
    : {
        kind: "superseded",
        observedAtMs,
        via: "authoritative-projection",
      };
}

export type EpicWriteCommandIntent =
  | {
      readonly kind: "rename-artifact";
      readonly artifactId: string;
      readonly title: string;
      /**
       * What the editor that sent it knows it was opened on, `null` where it
       * knows of nothing, and absent where no editor followed an index row.
       * Read once, for the write's `lane`. The queue keeps only that.
       */
      readonly openedOn?: LaneWriteBaseline | null;
      readonly lane?: LaneWriteAdmission;
    }
  | {
      readonly kind: "delete-artifact";
      readonly artifactId: string;
      readonly fromSelection?: true;
      /**
       * Whole-list enqueue carries the view at the press, including null.
       * The worker keeps accepted view IDs separately from queued intents.
       */
      readonly artifactDeleteView?: string | null;
      readonly confirmedWitness?: DeleteAdoptionWitness | null;
    }
  | {
      readonly kind: "reparent-artifact";
      readonly artifactId: string;
      readonly parentId: string | null;
      /** The source and destination as drawn by the sidebar at the drop. */
      readonly drawnMove?: {
        readonly source: LaneWriteBaseline;
        readonly sourcePath: readonly LaneChainLink[];
        readonly destination: readonly LaneChainLink[];
      };
      readonly lane?: LaneWriteAdmission;
    }
  | {
      readonly kind: "update-artifact-status";
      readonly artifactId: string;
      readonly artifactType: "ticket" | "story";
      readonly status: UpdateArtifactStatusRequest["status"];
      readonly lane?: LaneWriteAdmission;
    }
  | {
      readonly kind: "update-epic-title";
      readonly title: string;
      readonly updatedAt: number;
    };

export function isRefusedPagedMove({
  state,
  intent,
}: CommandRecord<EpicWriteCommandIntent>): boolean {
  return (
    state === "abandoned" &&
    intent.kind === "reparent-artifact" &&
    intent.lane !== undefined
  );
}

/** A move refused before dispatch stays owed until the person dismisses it. */
export function epicWriteCommandOwesWork(
  command: CommandRecord<EpicWriteCommandIntent>,
): boolean {
  return commandOwesWork(command) || isRefusedPagedMove(command);
}

/** The writes that can be admitted on the index lane. */
export type LaneWriteIntent = Extract<
  EpicWriteCommandIntent,
  {
    readonly kind:
      | "rename-artifact"
      | "update-artifact-status"
      | "reparent-artifact";
  }
>;

export function isLaneWriteIntent(
  intent: EpicWriteCommandIntent,
): intent is LaneWriteIntent {
  return (
    intent.kind === "rename-artifact" ||
    intent.kind === "update-artifact-status" ||
    intent.kind === "reparent-artifact"
  );
}

/**
 * A lane write's enqueue evidence where it is complete enough to carry to a
 * replacement pool session: the artifact it was made on and the field's value
 * there, and for a move its destination path. `null` for any other write,
 * which a replacement abandons.
 */
export function carriedLaneAdmission(
  intent: EpicWriteCommandIntent,
): LaneWriteAdmission | null {
  if (!isLaneWriteIntent(intent) || intent.lane === undefined) return null;
  const { lane } = intent;
  return lane.baseline !== null &&
    lane.identity !== null &&
    (intent.kind !== "reparent-artifact" || lane.destinationChain !== null)
    ? lane
    : null;
}

/**
 * Whether `earlier`, a write ahead of a carried lane write in the queue, can
 * change what that write is checked against: the same field of its artifact,
 * or for a move, a move of its own artifact or of a link of its destination
 * path, or a deletion that removes any of them.
 *
 * A deletion request names only its root, and the host removes whatever lies
 * under it when the request runs. One that `mayStillRun` (it went out, and
 * the host did not refuse it) therefore touches every lane write, since
 * nothing shows what was or will be under it then. One that cannot run
 * touches what its confirmed cascade held, or, never confirmed, every lane
 * write.
 */
export function laneWriteTouches(
  earlier: EpicWriteCommandIntent,
  later: LaneWriteIntent,
  lane: LaneWriteAdmission,
  mayStillRun: boolean,
): boolean {
  if (earlier.kind === "update-epic-title") return false;
  if (earlier.kind === later.kind && earlier.artifactId === later.artifactId) {
    return true;
  }
  const named = [
    later.artifactId,
    ...(lane.destinationChain ?? []).map((link) => link.artifactId),
  ];
  if (earlier.kind === "delete-artifact") {
    const witness = earlier.confirmedWitness;
    if (mayStillRun || witness === undefined || witness === null) return true;
    const removed = [
      witness.artifact.id,
      ...witness.descendants.map(({ artifact }) => artifact.id),
    ];
    return named.some((artifactId) => removed.includes(artifactId));
  }
  return (
    earlier.kind === "reparent-artifact" &&
    later.kind === "reparent-artifact" &&
    named.includes(earlier.artifactId)
  );
}

/**
 * Whether `earlier` sets the field `later` is checked against: a lane write
 * of the same field of the same artifact, made on the same identity, whether
 * that identity came from its own baseline or an earlier write's.
 */
export function setsSameLaneField(
  earlier: EpicWriteCommandIntent,
  later: EpicWriteCommandIntent,
): earlier is LaneWriteIntent {
  if (!isLaneWriteIntent(earlier) || !isLaneWriteIntent(later)) return false;
  const identity = earlier.lane?.identity ?? null;
  const laterIdentity = later.lane?.identity ?? null;
  return (
    earlier.kind === later.kind &&
    earlier.artifactId === later.artifactId &&
    identity !== null &&
    laterIdentity !== null &&
    sameLaneIdentity(identity, laterIdentity)
  );
}

/**
 * A lane write's confirmed values with `more` merged in, each value once:
 * every commit passes on what its write was confirmed on, which the writes
 * behind it mostly hold already.
 */
export function withConfirmed(
  values: readonly (string | number | null)[],
  more: readonly (string | number | null)[],
): (string | number | null)[] {
  const merged = [...values];
  for (const value of more) {
    if (!merged.includes(value)) merged.push(value);
  }
  return merged;
}

/** The value a lane write sets its field to. */
export function laneWriteTarget(
  intent: LaneWriteIntent,
): string | number | null {
  switch (intent.kind) {
    case "rename-artifact":
      return intent.title;
    case "update-artifact-status":
      return intent.status;
    case "reparent-artifact":
      return intent.parentId;
  }
}

function readDeleteWriteIntent(
  value: object,
  artifactId: string,
): EpicWriteCommandIntent | null {
  const kind = "delete-artifact";
  const selection: unknown = Reflect.get(value, "fromSelection");
  if (selection !== undefined && selection !== true) return null;
  const base = {
    kind,
    artifactId,
    ...(selection === true ? { fromSelection: true as const } : {}),
  } as const;
  const supplied: unknown = Reflect.get(value, "confirmedWitness");
  if (supplied === undefined) {
    const view: unknown = Reflect.get(value, "artifactDeleteView");
    if (view === undefined) return base;
    return view === null || (typeof view === "string" && view.length > 0)
      ? { ...base, artifactDeleteView: view }
      : null;
  }
  if (supplied === null) return { ...base, confirmedWitness: null };
  const witness = readEpicWriteAdoptionBaseline(supplied);
  return witness?.kind === kind && witness.artifact.id === artifactId
    ? { ...base, confirmedWitness: witness }
    : null;
}

function readLaneIdentity(value: unknown): LaneArtifactIdentity | null {
  if (typeof value !== "object" || value === null) return null;
  const kind: unknown = Reflect.get(value, "kind");
  const createdAt: unknown = Reflect.get(value, "createdAt");
  return typeof kind === "string" && typeof createdAt === "number"
    ? { kind, createdAt }
    : null;
}

function readLaneBaseline(value: unknown): LaneWriteBaseline | null {
  if (typeof value !== "object" || value === null) return null;
  const identity = readLaneIdentity(Reflect.get(value, "identity"));
  const field: unknown = Reflect.get(value, "value");
  if (
    identity === null ||
    !(field === null || typeof field === "string" || typeof field === "number")
  ) {
    return null;
  }
  return { identity, value: field };
}

function readLaneChainLink(value: unknown): LaneChainLink | null {
  if (typeof value !== "object" || value === null) return null;
  const artifactId: unknown = Reflect.get(value, "artifactId");
  const identity = readLaneIdentity(Reflect.get(value, "identity"));
  const parentId: unknown = Reflect.get(value, "parentId");
  if (
    typeof artifactId !== "string" ||
    identity === null ||
    (parentId !== null && typeof parentId !== "string")
  ) {
    return null;
  }
  return { artifactId, identity, parentId };
}

function readDestinationChain(
  value: unknown,
): readonly LaneChainLink[] | null | "malformed" {
  if (value === null) return null;
  if (!Array.isArray(value)) return "malformed";
  const entries: readonly unknown[] = value;
  const links: LaneChainLink[] = [];
  for (const entry of entries) {
    const link = readLaneChainLink(entry);
    if (link === null) return "malformed";
    links.push(link);
  }
  return links;
}

function matchesLaneBaselineIdentity(
  identity: LaneArtifactIdentity | null,
  baseline: LaneWriteBaseline | null,
): boolean {
  return (
    baseline === null ||
    (identity !== null && sameLaneIdentity(identity, baseline.identity))
  );
}

/** An intent's `lane`: absent, well formed, or `"malformed"`, which refuses it. */
function readLaneAdmission(
  value: object,
): LaneWriteAdmission | "absent" | "malformed" {
  const lane: unknown = Reflect.get(value, "lane");
  if (lane === undefined) return "absent";
  if (typeof lane !== "object" || lane === null) return "malformed";
  const pair: unknown = Reflect.get(lane, "pair");
  const authorityEpoch: unknown = Reflect.get(lane, "authorityEpoch");
  const supplied: unknown = Reflect.get(lane, "baseline");
  const suppliedIdentity: unknown = Reflect.get(lane, "identity");
  const destinationChain = readDestinationChain(
    Reflect.get(lane, "destinationChain"),
  );
  if (
    (pair !== "state2Index1" && pair !== "state2Read1") ||
    typeof authorityEpoch !== "string" ||
    destinationChain === "malformed"
  ) {
    return "malformed";
  }
  const baseline = supplied === null ? null : readLaneBaseline(supplied);
  if (supplied !== null && baseline === null) return "malformed";
  const identity =
    suppliedIdentity === null ? null : readLaneIdentity(suppliedIdentity);
  if (
    (suppliedIdentity !== null && identity === null) ||
    !matchesLaneBaselineIdentity(identity, baseline)
  ) {
    return "malformed";
  }
  return { pair, authorityEpoch, baseline, identity, destinationChain };
}

/**
 * Whether `chain` runs from `parentId` up to the root one parent at a time,
 * never through `artifactId`, the artifact being moved.
 */
export function isDestinationChain(
  chain: readonly LaneChainLink[],
  artifactId: string,
  parentId: string | null,
): boolean {
  let expected = parentId;
  const seen = new Set<string>();
  for (const link of chain) {
    if (
      link.artifactId !== expected ||
      link.artifactId === artifactId ||
      seen.has(link.artifactId)
    ) {
      return false;
    }
    seen.add(link.artifactId);
    expected = link.parentId;
  }
  return expected === null;
}

/** Whether `lane` is shaped for `intent`: a move carries its destination path. */
function laneFits(intent: LaneWriteIntent, lane: LaneWriteAdmission): boolean {
  if (intent.kind !== "reparent-artifact") {
    return lane.destinationChain === null;
  }
  return (
    lane.destinationChain !== null &&
    isDestinationChain(
      lane.destinationChain,
      intent.artifactId,
      intent.parentId,
    )
  );
}

/**
 * Group intents keyed by `artifactId` separately from epic titles because
 * each switch case counts toward the lint complexity limit.
 */
function readArtifactIntent(
  value: object,
  kind: string,
): EpicWriteCommandIntent | null {
  const artifactId: unknown = Reflect.get(value, "artifactId");
  if (typeof artifactId !== "string") return null;
  if (kind === "delete-artifact") {
    return readDeleteWriteIntent(value, artifactId);
  }
  const lane = readLaneAdmission(value);
  if (lane === "malformed") return null;
  const intent = readLaneCapableIntent(value, kind, artifactId);
  if (intent === null || lane === "absent") return intent;
  return laneFits(intent, lane) ? { ...intent, lane } : null;
}

/** A rename, status change or move, read without its `lane`. */
function readLaneCapableIntent(
  value: object,
  kind: string,
  artifactId: string,
): LaneWriteIntent | null {
  switch (kind) {
    case "rename-artifact": {
      const title: unknown = Reflect.get(value, "title");
      return typeof title === "string"
        ? { kind: "rename-artifact", artifactId, title }
        : null;
    }
    case "reparent-artifact": {
      const parentId: unknown = Reflect.get(value, "parentId");
      if (parentId !== null && typeof parentId !== "string") return null;
      return { kind: "reparent-artifact", artifactId, parentId };
    }
    case "update-artifact-status": {
      const artifactType: unknown = Reflect.get(value, "artifactType");
      const status = requestStatusSchema.safeParse(
        Reflect.get(value, "status"),
      );
      if (!status.success) return null;
      if (artifactType !== "ticket" && artifactType !== "story") return null;
      return {
        kind: "update-artifact-status",
        artifactId,
        artifactType,
        status: status.data,
      };
    }
    default:
      return null;
  }
}

/**
 * The intent's wire form, narrowed.
 *
 * The worker carries `command/enqueue` payloads as `unknown`. Narrow them here
 * beside the typed queue’s intent union. Use the request schema for `status` so
 * new host statuses cannot drift from a local list.
 *
 * Return `null` so the caller refuses malformed commands before minting an id
 * for a command that could never dispatch or settle.
 */
export function readWriteCommandIntent(
  value: unknown,
): EpicWriteCommandIntent | null {
  if (typeof value !== "object" || value === null) return null;
  const kind: unknown = Reflect.get(value, "kind");
  if (typeof kind !== "string") return null;
  if (kind === "update-epic-title") {
    const title: unknown = Reflect.get(value, "title");
    const updatedAt: unknown = Reflect.get(value, "updatedAt");
    return typeof title === "string" && typeof updatedAt === "number"
      ? { kind, title, updatedAt }
      : null;
  }
  return readArtifactIntent(value, kind);
}

export interface EpicWriteCommandSendReceipt {
  readonly hostId: string;
  readonly deleted?: boolean;
  /** The Records sequence for a durable artifact write on the pool. */
  readonly committedSeq?: number;
}

/** The host's receipt for a send, with main's sighting for a lane write. */
export interface EpicWriteCommandSent extends EpicWriteCommandSendReceipt {
  readonly lane: LaneReplySighting | null;
}

export interface EpicWriteCommandSender {
  currentHostId(): string | null;
  /**
   * `attempt` is the queue's attempt this send is. `fieldValues` is every
   * value a lane write's field may show with no peer's edit, `null` where the
   * queue does not know them: main ends the write unsent once the pin's
   * current answer shows another.
   */
  send(
    commandId: string,
    intent: EpicWriteCommandIntent,
    attempt: number,
    context: WriteCommandSendContext & {
      readonly onDeleteExpiry: (expiry: ArtifactDeleteReplyExpiry) => void;
    },
  ): Promise<EpicWriteCommandSent>;
}

export class EpicWriteCommandTransportUnavailableError extends Error {
  constructor() {
    super("No host requester is attached to this task session");
    this.name = "EpicWriteCommandTransportUnavailableError";
  }
}

/**
 * A lane write held back before any of it left, while its standing reads
 * `hold` (`LaneWriteStanding`). It stays queued with no replay deadline,
 * however long the wait: the hold itself puts no attempt in doubt.
 */
export class LaneWriteHeldError extends Error {
  constructor() {
    super("The artifact's records are not current");
    this.name = "LaneWriteHeldError";
  }
}

/**
 * A failure that was already classified, on the other side of the bridge.
 *
 * Structured cloning can lose custom error types. Main owns the requester
 * and classifies failures before crossing the bridge.
 * Carry its cloned result in a thrown error for the queue’s
 * `classifyFailure(error)` contract without reconstructing the original error.
 */
export class RelayedWriteCommandFailureError extends Error {
  readonly failure: CommandSendFailure;
  /** Whether an attempt of the write, this or an earlier one, may have run. */
  readonly mayHaveRun: boolean;
  /** What {@link attemptDidNotRun} answers of the attempt it ended. */
  readonly attemptDidNotRun: boolean;

  constructor(
    failure: CommandSendFailure,
    mayHaveRun: boolean,
    attemptDidNotRun: boolean,
  ) {
    super(`Write command failed on the main thread: ${failure.kind}`);
    this.name = "RelayedWriteCommandFailureError";
    this.failure = failure;
    this.mayHaveRun = mayHaveRun;
    this.attemptDidNotRun = attemptDidNotRun;
  }
}

/**
 * Whether the write whose attempt ended in `error` may have run at the host.
 * Its classification alone cannot tell: a keyed send that may have arrived is
 * queued to go again, as one that never left is.
 */
export function writeMayHaveRun(error: unknown): boolean {
  return (
    classifyEpicWriteCommandFailure(error).kind === "unknown-outcome" ||
    (error instanceof RelayedWriteCommandFailureError
      ? error.mayHaveRun
      : mayHaveReachedHost(error))
  );
}

/**
 * Whether the write waits to go again after an attempt, ended in `error`, that
 * is known not to have run: it never left, or the host took it and answered
 * so. It speaks for that attempt alone: an earlier one may have run.
 */
export function attemptDidNotRun(error: unknown): boolean {
  return error instanceof RelayedWriteCommandFailureError
    ? error.attemptDidNotRun
    : classifyEpicWriteCommandFailure(error).kind === "queued" &&
        !mayHaveReachedHost(error);
}

export function classifyEpicWriteCommandFailure(
  error: unknown,
): CommandSendFailure {
  // First, and it must stay first: this failure has already been through this
  // function on the other thread. Re-classifying it would reduce a precise
  // `rejected` with its host code to the catch-all `RPC_ERROR` below.
  if (error instanceof RelayedWriteCommandFailureError) return error.failure;
  if (error instanceof LaneWriteHeldError) {
    return {
      kind: "queued",
      reason: error.message,
      boundedRetry: false,
      retryAfterMs: LANE_WRITE_HELD_RETRY_BASE_MS,
    };
  }
  // Read off the helper, not the class: a session closed before the request
  // left ends it in the class an unattested post-send drop has. The retry
  // messenger wraps a later attempt's failure when an earlier attempt of the
  // same send went out, so a bare one speaks for the whole send; an earlier
  // send of this command keeps the bounded deadline it armed.
  const neverSent =
    error instanceof HostTransportFailureError && !mayHaveReachedHost(error);
  if (
    neverSent ||
    error instanceof RetryableTransportError ||
    error instanceof StaleHostBindingAuthorityError ||
    error instanceof EpicWriteCommandTransportUnavailableError
  ) {
    // Whether the DIAL is what ran out, which is the only member of this
    // branch that is owed no wake-up. See `retryAfterMs` below.
    const dialExhausted = neverSent || error instanceof RetryableTransportError;
    return {
      kind: "queued",
      reason: error instanceof Error ? error.message : String(error),
      boundedRetry: dialExhausted,
      // Reconnect drains wait for an open transport and a fresh snapshot.
      // Retry also depends on role and record readiness. A stale binding wakes
      // on transport change. A missing requester or host id past the gate is
      // unexpected and gets no timer either.
      //
      // Unary calls dial separately. A failed dial can leave the lanes open
      // with no event to wake the FIFO head or the writes behind it.
      // `releaseQueuedCommand` must check the replay deadline on timer retries
      // as well as drains.
      retryAfterMs: dialExhausted ? COMMAND_DIAL_RETRY_BASE_MS : null,
    };
  }
  if (error instanceof HostRpcError) {
    // Sent, with no answer read: not only a transport-class failure, since a
    // session that ends with the request pending rejects it with the class a
    // refusal has.
    if (mayHaveReachedHost(error)) {
      return { kind: "unknown-outcome", reason: error.message };
    }
    if (error.code === "E_IDEMPOTENCY_CACHE_SATURATED") {
      // The host emitted this only before resolver dispatch. Keep the command
      // queued with its stable key: a retry is safe and may succeed once
      // replay capacity returns. Because the host proved it did not run, this
      // refusal must never arm the ambiguous-send deadline.
      // A full cache can leave the control stream open with no reconnect or
      // snapshot to wake the FIFO head. Schedule a retry so later writes can
      // progress.
      return {
        kind: "queued",
        reason: error.message,
        boundedRetry: false,
        retryAfterMs: COMMAND_SATURATION_RETRY_BASE_MS,
      };
    }
    if (error.code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN") {
      // The host retained the key but could not prove the original resolver's
      // result by its in-flight ceiling. Never auto-retry an ambiguous write;
      // the overlay's authoritative echo/TTL path owns reconciliation.
      return { kind: "unknown-outcome", reason: error.message };
    }
    return {
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: error.code,
        reason: error.message,
        retryable: false,
      },
    };
  }
  return {
    kind: "rejected",
    resolution: {
      kind: "rejected",
      code: "RPC_ERROR",
      reason: error instanceof Error ? error.message : String(error),
      retryable: false,
    },
  };
}
