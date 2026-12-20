import type { BodyOwnerCoverage } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  SUPERSEDED_BODY_GRANT,
  type ConfirmedChatMutation,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * {@link EpicRuntimeCorePorts} over a composed {@link EpicReplicaRuntime}.
 *
 * Its own module rather than a closure inside `install-epic-runtime-core.ts`
 * for one reason: the attachments port has a property that must be pinned -
 * it never waits - and pinning it through the whole install would need a host,
 * a bridge and a bootstrap to observe one promise settling.
 *
 * Named members rather than the runtime itself: the runtime has 42 members and
 * these ports need eight. A parameter typed as the whole runtime would let a
 * future member reach across this seam without anyone noticing the seam had
 * moved.
 *
 * This paragraph used to cite `in-process-runtime-port.ts` as the discipline's
 * other practitioner. That module is retired, and the sentence was corrected in
 * the SAME commit that deleted it rather than left to be found later - a
 * deletion that leaves a name behind mints a stale-prose instance instead of
 * merely inheriting one. `epicRuntimeCorePortSourceOf` in
 * `install-epic-runtime-core.ts` is the mapping that fills these members now,
 * and it is exported so the arm-equality pin uses production's rather than a
 * copy.
 */
import type { SendOutcome } from "@traycer-clients/shared/replica-runtime/adapter";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import {
  createChatThreadSchema,
  type CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { ArtifactRoomColdState } from "../artifact-room-tier";
import type {
  PendingChatCreation,
  PendingChatCreationCloudRow,
  RetainedChatCreation,
} from "../../pending-chat-creations";
import {
  EMPTY_CHATS_SLICE,
  EMPTY_RECORD_STAND_INS,
  type ChatsSlice,
  type RecordStandIns,
} from "../../types";
import type {
  Admission,
  AttachmentId,
  BodyTarget,
  CompletionId,
  HoldId,
  OwedSource,
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
  SettledBodyCompletion,
  WriteBinding,
  ArtifactBodyCarryManifest,
  ArtifactPublishedSeqDemand,
  ArtifactBodyTakeoverSeed,
  ArtifactBodyReplaySource,
  RuntimeCommand,
  RuntimeWriteAdoptionRequest,
  ArchiveChatPageRequest,
  ScopedChatRefreshRequest,
  ScopedChatSnapshotReceipt,
  ScopedChatSnapshotRequest,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { bodyReplayClaim } from "@traycer-clients/shared/replica-runtime/worker/body-replay-claim";
import type { EpicWriteCommandIntent } from "../epic-write-command";
import type { EpicRuntimeCorePorts } from "./epic-runtime-core";
import type { ArtifactBodyMaterialization } from "./epic-runtime-worker-host";

export interface EpicRuntimeCorePortSource {
  /** Synchronous and local: whether the root replica holds these bytes now. */
  hasAttachmentBytes(hash: string): boolean;
  /**
   * WAITS for a hash that has not synced yet, resolving `null` only when the
   * signal aborts. That is the contract, not a defect - see the guard below.
   */
  readAttachmentBytes(
    hash: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | null>;
  /**
   * Take the runtime's body lease and return its release.
   *
   * This is what MATERIALIZES. `acquireArtifactBodyLease` takes body-lane
   * demand ("the lease is also the subscribe" on the lane arm), then the tier
   * lease that creates the replica entry, then signals a rebind for a new doc
   * identity. Encoding cold state without it reads a `replicas` entry that
   * does not exist, so it answers "not held" for every body.
   */
  acquireBodyLease(artifactId: string): () => void;
  bodyDocKey(artifactId: string): string | null;
  encodeColdState(docKey: string): ArtifactRoomColdState | null;
  bodyAttachment?(docKey: string): AttachmentId | null;
  noteOfferedAttachment?(docKey: string, attachment: AttachmentId): void;
  cancelBodyCarryAvailability?(docKey: string): void;
  bodyWriteEpoch?(): number;
  dirtyProjectionRevision?(): number;
  readOwedSources?(docKey: string): readonly OwedSource[];
  admitBodyUpdate?(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): Admission["kind"];
  readBodyTakeoverSeed?(
    input: RuntimeWorkerCallRequest<"body/takeover-seed">,
  ): Promise<ArtifactBodyTakeoverSeed | null>;
  acceptBodyCarry?(
    input: RuntimeWorkerCallRequest<"body/accept-carry">,
    isCurrentTarget: () => boolean,
  ): Promise<boolean>;
  readBodyCarryManifest?(
    input: RuntimeWorkerCallRequest<"body/read-carry">,
  ): ArtifactBodyCarryManifest;
  pauseBodySending?(paused: boolean): void;
  readBodyReplaySource(
    docKey: string,
    sourceDocGuid: string | null,
    targetDocGuid: string,
  ): ArtifactBodyReplaySource | null;
  /** Live bytes for a room that states no identity. See the runtime member. */
  encodeForwardOnly(docKey: string): Uint8Array | null;
  /**
   * Observe a materialized room's doc. Returns the detach.
   *
   * Every update is forwarded, with NO origin filter on this side, and that is
   * deliberate rather than an omission. Main runs the only filter: an update
   * main itself sent comes back as the arm's echo and re-applies as a Yjs
   * no-op, while a collaborator's edit is stamped with main's private origin
   * on arrival so main's observer does not send it back out. A second filter
   * here would be a second thing to keep in step with that one, and the two
   * would drift.
   */
  observeBodyDoc(
    docKey: string,
    onUpdate: (update: Uint8Array) => void,
  ): () => void;
  /**
   * Relay a local presence frame for one body to the arm.
   *
   * `localClientId` is the main-side `Awareness.clientID` the frame speaks
   * for; the room excludes it from its remote-peer pin. See the runtime
   * member and `ArtifactRoomReplicaEntry.relayedLocalClientId`.
   */
  applyBodyAwareness(
    docKey: string,
    frame: Uint8Array,
    localClientId: number,
    docGuid: string | null,
  ): void;
  /** Tier-state pins for one body - divergence or presence, never the lease. */
  isBodyPinned(docKey: string): boolean;
  /** This body's known remote peers, to ride the materialize response. */
  encodeBodyPeerAwareness(docKey: string): readonly Uint8Array[];
  /**
   * Observe a materialized room's presence. Returns the detach.
   *
   * The mirror of {@link observeBodyDoc}, with ONE difference that is not
   * cosmetic: the source DOES filter here, dropping frames it relayed in
   * itself. Presence has no equivalent of a Yjs no-op re-apply - handing main
   * back its own state would resurrect a cursor it had just removed - so that
   * cut is made where the origin is still known, not left to main.
   */
  observeBodyAwareness(
    docKey: string,
    onFrame: (frame: Uint8Array) => void,
  ): () => void;
  settleColdState(
    docKey: string,
    update: Uint8Array,
    expectedDocGuid: string,
  ):
    | { readonly accepted: true; readonly settledBytes: number }
    | {
        readonly accepted: false;
        /** WHY. Crosses the bridge so the seam stays readable - see the call. */
        readonly reason: "not-held" | "newer-generation" | "pinned";
      };
  sendBodyUpdate(input: RuntimeWorkerCallRequest<"body/update">): SendOutcome;
  settleBodyCarryOwners?(input: BodyOwnerCoverage): void;
  retryArtifactBody(artifactId: string, refusal: string | undefined): void;
  setArtifactPublishedSeqDemand(
    artifactId: string,
    need: ArtifactPublishedSeqDemand | null,
  ): void;
  renameArtifact(artifactId: string, nextTitle: string): boolean;
  deleteArtifact(artifactId: string): boolean;
  /** MAY THROW for an illegal move - the caller turns that into an error result. */
  reparentArtifact(artifactId: string, newParentId: string | null): boolean;
  beginRenameMutation(nodeId: string, nextTitle: string): string | null;
  beginEpicTitleMutation(nextTitle: string): string | null;
  beginReparentMutation(
    nodeId: string,
    newParentId: string | null,
  ): string | null;
  retirePendingMutation(
    requestId: string,
    outcome: "landed" | "failed",
  ): boolean;
  isLatestRenameStamp(nodeId: string, requestId: string): boolean;
  /**
   * Enqueue a write command. `null` is the queue's own REFUSAL - it minted no
   * id and recorded nothing - and is not an error.
   */
  enqueueWriteCommand(intent: EpicWriteCommandIntent): string | null;
  adoptReplacementWrites(request: RuntimeWriteAdoptionRequest): boolean;
  /**
   * Narrow the wire form of an intent, or `null` if it is not one.
   *
   * The intent crosses as `unknown` exactly as `main/write-command`'s does -
   * it is the caller's clonable wire form and the worker carries it opaquely -
   * but the QUEUE is typed, so something has to narrow it. Refusing an
   * unrecognised payload is the fail-closed answer: enqueuing a malformed
   * intent would mint an id for a command that can never be dispatched.
   */
  readWriteCommandIntent(intent: unknown): EpicWriteCommandIntent | null;
  applyChatRecords(
    records: readonly ChatRecordSummaryV17[],
    issuedAtSeq: number | null,
  ): void;
  applyChatRecordTouches(patches: readonly RecordListRecencyPatch[]): void;
  applyChatRecordDelta(delta: ChatRecordDelta): void;
  applyScopedChatRecords(
    request: ScopedChatSnapshotRequest,
  ): ScopedChatSnapshotReceipt | null;
  settleScopedChatRefresh(request: ScopedChatRefreshRequest): readonly string[];
  applyArchivePage(request: ArchiveChatPageRequest): readonly number[] | null;
  applyConfirmedChatMutation(mutation: ConfirmedChatMutation): void;
  applyLookedUpChatRows(
    records: readonly ChatRecordSummaryV17[],
    answeredForViewer: string,
    issuedAtSeq: number,
  ): void;
  markChatRecordListAuthoritative(): void;
  markChatRecordListNotAuthoritative(): void;
  beginPendingChatCreation(pending: PendingChatCreation): void;
  carryPendingChatCreations(creations: readonly RetainedChatCreation[]): void;
  readPendingChatCreations(): readonly RetainedChatCreation[];
  carryProvisionalRecords(chats: ChatsSlice, standIns: RecordStandIns): void;
  retireProvisionalRecords(): void;
  clearPendingChatCreation(chatId: string): void;
  expirePendingChatCreationForCloudRow(row: PendingChatCreationCloudRow): void;
  republishRecordsForCurrentUser(): void;
  reprojectForViewerChange(): void;
  discardUnsyncedEdits(): void;
  requestFreshSnapshot(): void;
  retryMigration(): void;
  retryChatMigration(): void;
  retryWriteCommand(commandId: string): void;
  discardWriteCommand(commandId: string): void;
  encodeRootState(): Promise<Uint8Array>;
  applyRootUpdate(update: Uint8Array, asLocalEdit: boolean): Promise<boolean>;
  detachTransport(): void;
  dispose(): void;
}

/**
 * The narrowing for `begin-pending-chat-creation`'s payload.
 *
 * It crosses as `unknown` because `PendingChatCreation` belongs to gui-app and
 * a copy in the protocol would rot against it. Built as a literal so a field
 * added to that type fails to compile HERE, which a cast would have discarded.
 * A payload that is not a record is DROPPED rather than defaulted: a pending
 * creation with an invented id would put a row on screen that no create will
 * ever resolve.
 */
function readPendingChatCreation(value: unknown): PendingChatCreation | null {
  if (typeof value !== "object" || value === null) return null;
  const chatId: unknown = Reflect.get(value, "chatId");
  const hostId: unknown = Reflect.get(value, "hostId");
  const title: unknown = Reflect.get(value, "title");
  const parentChatId: unknown = Reflect.get(value, "parentChatId");
  const ownerUserId: unknown = Reflect.get(value, "ownerUserId");
  if (typeof chatId !== "string" || typeof hostId !== "string") return null;
  if (typeof title !== "string") return null;
  if (parentChatId !== null && typeof parentChatId !== "string") return null;
  // `null` is a REPRESENTED state here - the caller had no signed-in user, and
  // the registry drops that registration itself. Anything else is a foreign
  // payload rather than an absent one.
  if (ownerUserId !== null && typeof ownerUserId !== "string") return null;
  const thread = readPendingThread(Reflect.get(value, "thread"));
  if (thread === null) return null;
  const harnessId: unknown = Reflect.get(value, "harnessId");
  if (harnessId !== undefined && typeof harnessId !== "string") return null;
  return {
    chatId,
    hostId,
    parentChatId,
    title,
    ownerUserId,
    ...(thread === undefined ? {} : { thread }),
    ...(harnessId === undefined ? {} : { harnessId }),
  };
}

/**
 * A pending creation's thread: absent for every chat but a thread, and a
 * malformed one (`null`) drops the payload like any other foreign field.
 */
function readPendingThread(
  value: unknown,
): CreateChatThread | undefined | null {
  if (value === undefined) return undefined;
  const parsed = createChatThreadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The narrowing for `carry-pending-chat-creations`' payload, one creation at
 * a time: a creation that does not narrow is dropped and the rest are carried.
 * A carried creation was retained under an owner, so a `null` owner is foreign.
 */
function readRetainedChatCreations(value: unknown): RetainedChatCreation[] {
  if (!Array.isArray(value)) return [];
  const entries: readonly unknown[] = value;
  const creations: RetainedChatCreation[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const pending = readPendingChatCreation(Reflect.get(entry, "pending"));
    const ownerUserId: unknown = Reflect.get(entry, "ownerUserId");
    const createdAt: unknown = Reflect.get(entry, "createdAt");
    if (pending === null || pending.ownerUserId === null) continue;
    if (ownerUserId !== pending.ownerUserId) continue;
    if (typeof createdAt !== "number") continue;
    creations.push({ pending, ownerUserId: pending.ownerUserId, createdAt });
  }
  return creations;
}

/**
 * The narrowing for `carry-provisional-records`' chats: the envelope only, as
 * for a projection patch. Main sends them from its own projected store.
 */
function isChatsSlice(value: unknown): value is ChatsSlice {
  if (typeof value !== "object" || value === null) return false;
  const byId: unknown = Reflect.get(value, "byId");
  const allIds: unknown = Reflect.get(value, "allIds");
  return (
    typeof byId === "object" &&
    byId !== null &&
    Array.isArray(allIds) &&
    allIds.every((id) => typeof id === "string" && Object.hasOwn(byId, id))
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

/**
 * The narrowing for `carry-provisional-records`' stand-ins, whole: carrying a
 * pending creation as a provisional row is what a wrong answer here would do,
 * so a foreign payload carries nothing rather than everything.
 */
function readRecordStandIns(value: unknown): RecordStandIns | null {
  if (typeof value !== "object" || value === null) return null;
  const pendingChatIds: unknown = Reflect.get(value, "pendingChatIds");
  const sourceHosts: unknown = Reflect.get(value, "provisionalChatSourceHosts");
  if (!isStringArray(pendingChatIds)) return null;
  if (typeof sourceHosts !== "object" || sourceHosts === null) return null;
  const provisionalChatSourceHosts: Record<string, string | null> = {};
  for (const chatId of Object.keys(sourceHosts)) {
    const hostId: unknown = Reflect.get(sourceHosts, chatId);
    if (hostId !== null && typeof hostId !== "string") return null;
    provisionalChatSourceHosts[chatId] = hostId;
  }
  return { pendingChatIds, provisionalChatSourceHosts };
}

/**
 * Where a resident body's return traffic goes: `body/doc-in` to main's live
 * doc, `body/awareness-in` to main's `Awareness`.
 *
 * A NAMED pair rather than two positional callbacks, because the two have the
 * identical shape `(docKey, Uint8Array) => void` - passing them in the wrong
 * order compiles clean and silently feeds document updates into a presence
 * channel, where they decode as garbage or as nothing at all. There is no
 * type that catches that; a field name is.
 */
export interface EpicRuntimeBodyReturnLeg {
  readonly onDocUpdate: (
    docKey: string,
    update: Uint8Array,
    docGuid: string | null,
    attachment: AttachmentId | undefined,
  ) => void;
  readonly onAwareness: (
    docKey: string,
    frame: Uint8Array,
    docGuid: string | null,
    attachment: AttachmentId | undefined,
  ) => void;
}

export function buildEpicRuntimeCorePorts(
  source: EpicRuntimeCorePortSource,
  returnLeg: EpicRuntimeBodyReturnLeg,
): EpicRuntimeCorePorts {
  /**
   * One retained release per resident `docKey`.
   *
   * Closure state, not module state - one map per composed runtime, which is
   * also what keeps this module off the worker-graph ratchet's process-scoped
   * list.
   */
  const heldLeases = new Map<string, () => void>();

  interface ReplayReceipt {
    readonly claim: string;
    readonly admission: SettledBodyCompletion["admission"];
  }

  interface NamedHold {
    readonly id: HoldId;
    readonly attachment: AttachmentId | null;
    readonly docGuid: string | null;
    readonly receipts: Map<CompletionId, ReplayReceipt>;
  }

  const namedHolds = new Map<string, NamedHold>();
  const retiredBindings = new Set<WriteBinding>();
  let binding: WriteBinding | undefined;
  let writeEpoch = source.bodyWriteEpoch?.() ?? 0;

  function releaseBodyDemand(docKey: string): void {
    detachBodyObserver(docKey);
    const release = heldLeases.get(docKey) ?? awaitingDemand.get(docKey);
    heldLeases.delete(docKey);
    awaitingDemand.delete(docKey);
    if (namedHolds.delete(docKey)) source.cancelBodyCarryAvailability?.(docKey);
    release?.();
  }

  function refreshWriteBinding(): void {
    const currentEpoch = source.bodyWriteEpoch?.() ?? 0;
    if (currentEpoch === writeEpoch) return;
    writeEpoch = currentEpoch;
    if (binding !== undefined) retiredBindings.add(binding);
    binding = undefined;
    for (const docKey of namedHolds.keys()) releaseBodyDemand(docKey);
  }

  function matchesBodyBinding(expected: WriteBinding): boolean {
    refreshWriteBinding();
    return expected === binding;
  }

  function establishBodyBinding(requested: WriteBinding): boolean {
    refreshWriteBinding();
    if (binding !== undefined) return requested === binding;
    if (retiredBindings.has(requested)) return false;
    binding = requested;
    return true;
  }

  function matchesBodyTarget(
    docKey: string,
    expected: WriteBinding,
    target: BodyTarget,
  ): boolean {
    if (!matchesBodyBinding(expected)) return false;
    const held = namedHolds.get(docKey);
    return (
      held?.id === target.hold &&
      held.docGuid === target.docGuid &&
      held.attachment === target.attachment &&
      source.bodyAttachment?.(docKey) === target.attachment
    );
  }

  function grantNamedHold(
    docKey: string,
    docGuid: string | null,
    attachment: AttachmentId | null,
    pendingCompletionIds: readonly CompletionId[] | undefined,
  ): Pick<ArtifactBodyMaterialization, "hold" | "settledCompletions"> {
    const hold = crypto.randomUUID();
    const previous = namedHolds.get(docKey);
    const receipts = new Map<CompletionId, ReplayReceipt>();
    const settledCompletions: SettledBodyCompletion[] = [];
    for (const id of pendingCompletionIds ?? []) {
      const receipt = previous?.receipts.get(id);
      if (receipt === undefined) continue;
      receipts.set(id, receipt);
      settledCompletions.push({ id, admission: receipt.admission });
    }
    // Materialize supersedes the old hold in worker order and retains only
    // the same room's receipts that the caller says it still needs.
    namedHolds.set(docKey, { id: hold, docGuid, attachment, receipts });
    if (previous !== undefined) source.cancelBodyCarryAvailability?.(docKey);
    if (attachment !== null) source.noteOfferedAttachment?.(docKey, attachment);
    return settledCompletions.length === 0
      ? { hold }
      : { hold, settledCompletions };
  }

  function endHoldRefusal(
    docKey: string,
    expectedBinding: WriteBinding | undefined,
    hold: HoldId | undefined,
  ): "not-held" | "newer-generation" | null {
    const held = namedHolds.get(docKey);
    if (expectedBinding === undefined)
      return held === undefined ? null : "newer-generation";
    if (!matchesBodyBinding(expectedBinding)) return "newer-generation";
    if (held === undefined) return "not-held";
    return held.id === hold ? null : "newer-generation";
  }

  function discardBodyBinding(
    payload: RuntimeCommand & { kind: "discard-unsynced-edits" },
  ): void {
    const { previousBinding, nextBinding } = payload.payload;
    if (previousBinding === undefined && nextBinding === undefined) {
      refreshWriteBinding();
      if (binding === undefined) source.discardUnsyncedEdits();
      return;
    }
    if (
      typeof previousBinding !== "string" ||
      previousBinding.length === 0 ||
      typeof nextBinding !== "string" ||
      nextBinding.length === 0 ||
      previousBinding === nextBinding ||
      retiredBindings.has(nextBinding) ||
      !establishBodyBinding(previousBinding)
    ) {
      return;
    }
    retiredBindings.add(previousBinding);
    binding = nextBinding;
    // The new binding can end the old demand or claim it with a fresh
    // materialization. Old write, settlement and receipt proofs end here.
    for (const [docKey, held] of namedHolds) {
      detachBodyObserver(docKey);
      namedHolds.set(docKey, {
        id: held.id,
        docGuid: null,
        attachment: null,
        receipts: new Map(),
      });
    }
    source.discardUnsyncedEdits();
    writeEpoch = source.bodyWriteEpoch?.() ?? 0;
  }

  function refuseUpdate(
    reason: string,
  ): RuntimeWorkerCallResponse<"body/update"> {
    return {
      outcome: { kind: "dropped", reason },
      admission: { kind: "refused" },
    };
  }

  function acceptUpdate(
    admission: Exclude<Admission, { kind: "refused" }>,
  ): RuntimeWorkerCallResponse<"body/update"> {
    return { outcome: { kind: "sent" }, admission };
  }

  function matchesLocalEdit(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): boolean {
    if (input.binding === undefined || !matchesBodyBinding(input.binding))
      return false;
    const held = namedHolds.get(input.docKey);
    return (
      input.docGuid !== null &&
      input.attachment !== undefined &&
      held?.docGuid === input.docGuid &&
      held.attachment === input.attachment
    );
  }

  function admitBodyUpdate(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): RuntimeWorkerCallResponse<"body/update"> {
    const { binding: expected, completion, docKey } = input;
    if (expected === undefined) {
      return namedHolds.has(docKey)
        ? refuseUpdate("artifact body update is missing its write binding")
        : { outcome: source.sendBodyUpdate(input) };
    }
    if (
      completion === undefined
        ? !matchesLocalEdit(input)
        : !matchesBodyTarget(docKey, expected, completion.target)
    ) {
      return refuseUpdate(SUPERSEDED_BODY_GRANT);
    }
    const receipts = namedHolds.get(docKey)?.receipts;
    const claim =
      completion === undefined
        ? undefined
        : bodyReplayClaim(completion, input.update);
    const previous =
      completion === undefined ? undefined : receipts?.get(completion.id);
    if (previous !== undefined) {
      return previous.claim === claim
        ? acceptUpdate(previous.admission)
        : refuseUpdate("artifact body completion names a different cut");
    }
    const admission = admitNamedEdit(input);
    if (admission.kind === "refused") {
      return refuseUpdate("artifact body update could not be admitted");
    }
    if (completion !== undefined && claim !== undefined) {
      receipts?.set(completion.id, { claim, admission });
    }
    return acceptUpdate(admission);
  }

  function admitNamedEdit(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): Admission {
    const ownership = source.admitBodyUpdate?.(input);
    if (ownership === "authority-covered") return { kind: ownership };
    if (ownership !== "worker-owned") return { kind: "refused" };
    const dirtyRevision = source.dirtyProjectionRevision?.() ?? 0;
    return dirtyRevision > 0
      ? { kind: ownership, dirtyRevision }
      : { kind: "refused" };
  }

  /**
   * The return-leg observers per resident docKey - doc AND presence, behind
   * ONE composite detach.
   *
   * Kept as a single entry rather than two maps so the two can never be
   * detached at different corners: they are attached together and released
   * together, and a room whose doc stopped being watched while its presence
   * was not is a half-live room no assertion is looking for.
   *
   * Detached at THREE corners: an accepted demote, a drop, and core dispose.
   * The third is the one that gets forgotten - a worker tearing down with
   * observers attached is the same shape as the pending-await park, and this
   * leak is worse to find because the tier, the projection and the tile all
   * look correct throughout it.
   */
  const bodyObservers = new Map<string, () => void>();

  /**
   * Demand retained for a body that has no bytes YET - one release per docKey,
   * held rather than called.
   *
   * The defect it closes: on the lane arm the lease taken at the top of
   * `materialize` IS the `artifact.subscribe` open, so a cold open runs
   * lease → no bytes → release, and the release closes the subscription that
   * was about to deliver those bytes. Nothing retried, because the tile's
   * effect keys on a docKey that never moves. Every artifact body on that arm
   * was unreachable.
   *
   * Disjoint from {@link heldLeases} BY CONSTRUCTION, and the disjointness is
   * what makes "already held" answerable in one question: a docKey is resident
   * (bytes handed over, demote owed) or awaiting (demand held, nothing handed
   * over), never both. Every transition below moves the entry rather than
   * copying it.
   */
  const awaitingDemand = new Map<string, () => void>();

  /**
   * Whether this docKey already has demand on it from either map.
   *
   * The guard a second `materialize` for the same body needs, and it must ask
   * about BOTH: `bodies.release` is ref-counted, so a retry that recorded its
   * own release on top of a retained one would leave demand permanently one
   * too high and keep the subscription open for the session.
   */
  function hasBodyDemand(docKey: string): boolean {
    return heldLeases.has(docKey) || awaitingDemand.has(docKey);
  }

  /**
   * Bind this body's return leg to the room's CURRENT doc.
   *
   * A REBIND rather than attach-once, and the difference is a body that stops
   * syncing after a reconnect. `observeBodyDoc` binds to the replica's `Y.Doc`
   * object, and a room leaving `ready` destroys that replica while the lease -
   * and so this map's entry - survives; the next snapshot builds a NEW doc.
   * An early return on `bodyObservers.has(docKey)` then kept the handler on the
   * destroyed doc, so the re-materialized body reached main and never received
   * another update. Every caller is a materialize that is handing bytes over
   * this same tick, so detaching first and binding to what the tier holds now
   * cannot miss an update in between - Yjs emits synchronously - and costs a
   * no-op swap when the doc did not change.
   */
  function attachBodyObserver(
    docKey: string,
    docGuid: string | null,
    attachment: AttachmentId | undefined,
  ): void {
    detachBodyObserver(docKey);
    let attached = true;
    const detachDoc = source.observeBodyDoc(docKey, (update) => {
      if (!attached) return;
      // COPIED, because we do not own these bytes.
      //
      // Yjs delivers ONE freshly-encoded array to every `update` listener, and
      // on the `@1` arm two listen: the tier's outbound observer, which turns
      // it into an `artifactRoomApplyUpdate` frame, and this one. BOTH
      // downstream legs can transfer full-span arrays in place, so both copy:
      // the tier before its stream send, and this return leg before its worker
      // post. Neither may rely on observer order; transferring the shared Yjs
      // array in either observer detaches it before every later observer can
      // even make its own copy.
      //
      // The copy belongs HERE and not inside `takeBytesForTransfer`: this is
      // the point where non-ownership is known, and teaching the helper to
      // copy always would tax every legitimate transfer to pay for this one.
      returnLeg.onDocUpdate(docKey, update.slice(), docGuid, attachment);
    });
    const detachAwareness = source.observeBodyAwareness(docKey, (frame) => {
      if (!attached) return;
      returnLeg.onAwareness(docKey, frame, docGuid, attachment);
    });
    bodyObservers.set(docKey, () => {
      attached = false;
      detachDoc();
      detachAwareness();
    });
  }

  function detachBodyObserver(docKey: string): void {
    const detach = bodyObservers.get(docKey);
    if (detach === undefined) return;
    bodyObservers.delete(docKey);
    detach();
  }

  /**
   * Record demand for a body whose bytes have not arrived, and answer nothing.
   *
   * NO OBSERVER IS ATTACHED HERE, and that is not an omission to tidy up later.
   * `observeArtifactBodyDoc` on an unmaterialized key is a documented no-op
   * that watches nothing and hands back a no-op detach, so attaching here would
   * record a binding to nothing. {@link attachBodyObserver} now rebinds on the
   * retry's materialize, so such an entry would no longer make the real attach
   * a silent no-op - but it would still be an entry claiming a watch that does
   * not exist, and the retry is where the doc exists to be watched.
   */
  function holdAwaitingDemand(docKey: string, release: () => void): void {
    // Demand from either map already covers this body; a second retained
    // release would raise the ref-count with nothing left to lower it.
    if (hasBodyDemand(docKey)) {
      release();
      return;
    }
    awaitingDemand.set(docKey, release);
  }

  /**
   * Record demand for a body whose bytes ARE being handed over.
   *
   * The awaiting → resident transition MOVES the retained release rather than
   * dropping it and keeping this call's: the retained one has held the
   * subscription open continuously since the awaiting answer, so promoting it
   * takes demand from two to one with no instant at zero. Dropping it instead
   * would be correct on a ref-count and wrong on a socket, if the two releases
   * ever stop being interchangeable.
   */
  function holdResidentLease(docKey: string, release: () => void): void {
    const awaited = awaitingDemand.get(docKey);
    if (awaited !== undefined) {
      awaitingDemand.delete(docKey);
      heldLeases.set(docKey, awaited);
      release();
      return;
    }
    // Already resident for this doc. Drop the SECOND lease rather than stacking
    // it: the main side has one doc per `docKey` and will send one demote, so a
    // second retained release would never be called - and `bodies.release`
    // decrements a ref-count, so an unreleased extra demand keeps the body
    // stream open for the session.
    if (heldLeases.has(docKey)) {
      release();
      return;
    }
    heldLeases.set(docKey, release);
  }

  function materializeBody(
    request: RuntimeWorkerCallRequest<"body/materialize">,
  ): ArtifactBodyMaterialization | null {
    const { artifactId, binding: expectedBinding } = request;
    if (
      expectedBinding !== undefined &&
      (source.bodyDocKey(artifactId) === null ||
        !establishBodyBinding(expectedBinding))
    ) {
      return null;
    }
    // The lease materializes a held body or establishes demand for its seed.
    const release = source.acquireBodyLease(artifactId);
    const docKey = source.bodyDocKey(artifactId);
    if (docKey === null) {
      release();
      return null;
    }
    const attachment =
      expectedBinding === undefined
        ? null
        : (source.bodyAttachment?.(docKey) ?? null);
    const cold =
      expectedBinding === undefined || attachment !== null
        ? source.encodeColdState(docKey)
        : null;
    if (cold === null)
      return materializeWithoutNamedSeed(docKey, release, request);

    attachBodyObserver(docKey, cold.docGuid, attachment ?? undefined);
    holdResidentLease(docKey, release);
    const { workerOwesBodyWork, ...seed } = cold;
    return {
      docKey,
      ...seed,
      ...(attachment !== null && workerOwesBodyWork === true
        ? { workerOwesBodyWork }
        : {}),
      awarenessFrames: source.encodeBodyPeerAwareness(docKey),
      ...materializationEvidence(docKey, cold.docGuid, request, attachment),
    };
  }

  function materializeWithoutNamedSeed(
    docKey: string,
    release: () => void,
    request: RuntimeWorkerCallRequest<"body/materialize">,
  ): ArtifactBodyMaterialization {
    const forwardOnly = source.encodeForwardOnly(docKey);
    if (forwardOnly !== null) {
      namedHolds.delete(docKey);
      attachBodyObserver(docKey, null, undefined);
      holdResidentLease(docKey, release);
      return {
        docKey,
        update: forwardOnly,
        docGuid: null,
        seedMode: "full",
        hostStateVector: null,
        awarenessFrames: source.encodeBodyPeerAwareness(docKey),
      };
    }
    holdAwaitingDemand(docKey, release);
    if (request.binding !== undefined) detachBodyObserver(docKey);
    const grant =
      request.binding === undefined
        ? {}
        : grantNamedHold(docKey, null, null, request.pendingCompletionIds);
    return {
      docKey,
      ...grant,
      update: null,
      docGuid: null,
      seedMode: "full",
      hostStateVector: null,
      awarenessFrames: [],
    };
  }

  function materializationEvidence(
    docKey: string,
    docGuid: string,
    request: RuntimeWorkerCallRequest<"body/materialize">,
    attachment: AttachmentId | null,
  ): Pick<
    ArtifactBodyMaterialization,
    "hold" | "attachment" | "sources" | "replay" | "settledCompletions"
  > {
    const { sourceDocGuid, pendingCompletionIds } = request;
    if (attachment !== null) {
      return {
        attachment,
        ...grantNamedHold(docKey, docGuid, attachment, pendingCompletionIds),
        sources: source.readOwedSources?.(docKey) ?? [],
      };
    }
    const replay =
      sourceDocGuid === docGuid
        ? null
        : source.readBodyReplaySource(docKey, sourceDocGuid, docGuid);
    return replay === null ? {} : { replay };
  }

  /** Cancellable waits, by the caller's id. Closure state, not module state. */
  const pendingAwaits = new Map<number, AbortController>();

  return {
    attachments: {
      /**
       * The WAITING read, keyed by the caller's id so it can be cancelled.
       *
       * Built on the runtime's own signal-shaped read rather than beside it:
       * that machinery already holds in-flight waits outside the doc and
       * re-points them across a replica swap, which is the hard part and is
       * already tested. What the bridge adds is a NAME for the wait, because
       * an `AbortSignal` cannot cross a `postMessage` and a call in flight has
       * no other handle.
       */
      await: (awaitId, hash) => {
        const controller = new AbortController();
        pendingAwaits.set(awaitId, controller);
        return source
          .readAttachmentBytes(hash, controller.signal)
          .then((bytes) => {
            pendingAwaits.delete(awaitId);
            return bytes;
          });
      },
      cancel: (awaitId) => {
        const controller = pendingAwaits.get(awaitId);
        // `false` for an id that was never pending or has already settled.
        // Bytes can land while a cancel is in flight, so that race is
        // inherent - a no-op, not a fault.
        if (controller === undefined) return false;
        pendingAwaits.delete(awaitId);
        controller.abort();
        return true;
      },
      cancelAll: () => {
        const pending = [...pendingAwaits.values()];
        // Cleared BEFORE aborting: each abort settles a promise whose `.then`
        // deletes its own entry, and mutating the map mid-iteration is how a
        // wait gets skipped and left parked.
        pendingAwaits.clear();
        for (const controller of pending) controller.abort();
      },
      /**
       * NON-WAITING, which is this port's whole contract.
       *
       * The runtime's own read waits indefinitely for a hash that has not
       * synced and resolves `null` only when its signal aborts - deliberately,
       * for a main-thread caller that holds one. Across the bridge there is no
       * signal to abort, so an unguarded read parks the call forever and holds
       * a call slot open for the life of the worker.
       *
       * The guard that used to live on main - `hasAttachmentBytes`, which
       * every caller was required to check first and which was documented as
       * "not optional" - lives HERE now, where it is a local synchronous read
       * and cannot be forgotten by a caller.
       */
      read: (hash) =>
        source.hasAttachmentBytes(hash)
          ? source.readAttachmentBytes(hash, new AbortController().signal)
          : Promise.resolve(null),
    },
    bodies: {
      readTakeoverSeed: (input) =>
        source.readBodyTakeoverSeed?.(input) ?? Promise.resolve(null),
      acceptCarry: (input) => {
        const { artifactId, binding: expected, target, docGuid } = input;
        if (!matchesBodyBinding(expected) || target.docGuid !== docGuid) {
          return Promise.resolve(false);
        }
        return (
          source.acceptBodyCarry?.(input, () =>
            matchesBodyTarget(artifactId, expected, target),
          ) ?? Promise.resolve(false)
        );
      },
      readCarryManifest: (input) =>
        source.readBodyCarryManifest?.(input) ?? {
          bodies: [],
          complete: false,
        },
      pauseSending: (paused) => source.pauseBodySending?.(paused),
      materialize: (request) => Promise.resolve(materializeBody(request)),
      settle: (input) => {
        const { docKey, binding: expectedBinding, hold } = input;
        const reason = endHoldRefusal(docKey, expectedBinding, hold);
        if (reason !== null) {
          return Promise.resolve({ accepted: false, settledBytes: 0, reason });
        }
        const held = namedHolds.get(docKey);
        if (
          held !== undefined &&
          (held.docGuid !== input.docGuid ||
            held.attachment === null ||
            held.attachment !== source.bodyAttachment?.(docKey))
        ) {
          return Promise.resolve({
            accepted: false,
            settledBytes: 0,
            reason: "newer-generation",
          });
        }
        const settlement = source.settleColdState(
          input.docKey,
          input.update,
          input.docGuid,
        );
        // The refusal REASON crosses because the reasons differ: `pinned` says
        // the room is still in use and will settle later, so main keeps the
        // named room following its proof, where `newer-generation` says these
        // bytes belong to a body that has been replaced.
        if (settlement.accepted) releaseBodyDemand(docKey);
        return Promise.resolve(
          settlement.accepted
            ? {
                accepted: true,
                settledBytes: settlement.settledBytes,
                reason: null,
              }
            : {
                accepted: false,
                settledBytes: 0,
                reason: settlement.reason,
              },
        );
      },
      heldDocKeys: () => [...heldLeases.keys()],
      release: (docKey, expectedBinding, hold) => {
        const reason = endHoldRefusal(docKey, expectedBinding, hold);
        if (reason !== null) return { released: false, reason };
        if (source.isBodyPinned(docKey)) {
          return { released: false, reason: "pinned" };
        }
        releaseBodyDemand(docKey);
        return { released: true, reason: null };
      },
      applyAwareness: (docKey, frame, localClientId, docGuid) => {
        source.applyBodyAwareness(docKey, frame, localClientId, docGuid);
      },
      sendUpdate: (input) => Promise.resolve(source.sendBodyUpdate(input)),
      admitUpdate: admitBodyUpdate,
    },
    mutations: {
      /**
       * One branch per kind rather than a generic dispatch, and the repetition
       * is the safety - the same reasoning `CALL_BUILDERS` states in the
       * protocol. Inside each branch the kind is a literal, so TypeScript
       * checks the answer against THAT kind's response type; a generic
       * dispatch over the union can only be made to compile with an assertion,
       * at exactly the point where a wrong-shaped answer would be bound to a
       * kind.
       */
      apply: (mutation) => {
        switch (mutation.kind) {
          case "rename-artifact":
            return {
              kind: "rename-artifact",
              value: {
                changed: source.renameArtifact(
                  mutation.request.artifactId,
                  mutation.request.title,
                ),
              },
            };
          case "delete-artifact":
            return {
              kind: "delete-artifact",
              value: {
                changed: source.deleteArtifact(mutation.request.artifactId),
              },
            };
          case "reparent-artifact":
            return {
              kind: "reparent-artifact",
              value: {
                changed: source.reparentArtifact(
                  mutation.request.artifactId,
                  mutation.request.newParentId,
                ),
              },
            };
          case "begin-rename":
            return {
              kind: "begin-rename",
              value: {
                requestId: source.beginRenameMutation(
                  mutation.request.nodeId,
                  mutation.request.title,
                ),
              },
            };
          case "begin-epic-title":
            return {
              kind: "begin-epic-title",
              value: {
                requestId: source.beginEpicTitleMutation(
                  mutation.request.title,
                ),
              },
            };
          case "begin-reparent":
            return {
              kind: "begin-reparent",
              value: {
                requestId: source.beginReparentMutation(
                  mutation.request.nodeId,
                  mutation.request.newParentId,
                ),
              },
            };
          case "retire-pending":
            return {
              kind: "retire-pending",
              value: {
                retired: source.retirePendingMutation(
                  mutation.request.requestId,
                  mutation.request.outcome,
                ),
              },
            };
          case "is-latest-rename-stamp":
            return {
              kind: "is-latest-rename-stamp",
              value: {
                latest: source.isLatestRenameStamp(
                  mutation.request.nodeId,
                  mutation.request.requestId,
                ),
              },
            };
        }
      },
    },
    commands: {
      adoptReplacement: (request) => source.adoptReplacementWrites(request),
      enqueueWrite: (intent) => {
        const narrowed = source.readWriteCommandIntent(intent);
        if (narrowed === null) return { outcome: "refused" };
        const commandId = source.enqueueWriteCommand(narrowed);
        return commandId === null
          ? { outcome: "refused" }
          : { outcome: "enqueued", commandId };
      },
      /**
       * One branch per kind, exhaustive, no default - so a command added to
       * the vocabulary without a branch here fails to compile rather than
       * being silently dropped at runtime. That is the whole exhaustiveness
       * guarantee for a direction with no responses.
       */
      apply: (command) => {
        // Dispatched by FAMILY, not one 15-arm switch. The families are real
        // groupings - record-plane ingest, payload-free control gestures, and
        // the ones carrying an argument - and splitting on them is also what
        // keeps each function readable. Exhaustiveness survives the split:
        // anything the two predicates do not claim lands in
        // `applyArgumentCommand`, whose `assertNever` makes an unhandled kind
        // a COMPILE error rather than a silent drop.
        if (isRecordPlaneCommand(command)) {
          applyRecordPlaneCommand(source, command);
          return;
        }
        if (command.kind === "discard-unsynced-edits") {
          discardBodyBinding(command);
          return;
        }
        if (isControlCommand(command)) {
          applyControlCommand(source, command);
          return;
        }
        applyArgumentCommand(source, command);
      },
    },
    releaseAllBodyHolds: () => {
      const held = [...heldLeases.keys(), ...awaitingDemand.keys()];
      for (const docKey of held) releaseBodyDemand(docKey);
    },
    chatCreations: {
      read: () => source.readPendingChatCreations(),
    },
    scopedChats: {
      applySnapshot: (request) => source.applyScopedChatRecords(request),
      settleRefresh: (request) => source.settleScopedChatRefresh(request),
      applyArchivePage: (request) => source.applyArchivePage(request),
    },
    root: {
      encode: () => source.encodeRootState(),
      apply: (update, asLocalEdit) =>
        source.applyRootUpdate(update, asLocalEdit),
    },
    // The core's documented shutdown order, mapped onto the runtime's two
    // teardown members: the core stops serving, then the transport closes,
    // then the durable store. `dispose()` owns the store, so it goes last.
    transport: {
      close: () => {
        source.detachTransport();
      },
    },
    durableStore: {
      close: () => {
        source.dispose();
      },
    },
  };
}

/** Record-plane ingest: rows and their authority, from main's chat registry. */
type RecordPlaneCommand = Extract<
  RuntimeCommand,
  {
    kind:
      | "apply-chat-records"
      | "apply-chat-record-touches"
      | "apply-chat-record-delta"
      | "apply-confirmed-chat-mutation"
      | "apply-looked-up-chat-rows"
      | "mark-chat-records-authoritative"
      | "mark-chat-records-not-authoritative";
  }
>;

/** Payload-free control gestures. */
type ControlCommand = Extract<
  RuntimeCommand,
  {
    kind:
      | "republish-records-for-current-user"
      | "reproject-for-viewer-change"
      | "request-fresh-snapshot"
      | "retry-migration"
      | "retry-chat-migration";
  }
>;

/** Whatever the two families above do not claim. */
type ArgumentCommand = Exclude<
  RuntimeCommand,
  RecordPlaneCommand | ControlCommand | { kind: "discard-unsynced-edits" }
>;

/**
 * Switches rather than module-scoped `Set`s, and that is not a style choice.
 *
 * A `const KINDS = new Set([...])` at module scope is process state, and the
 * worker-graph ratchet reads it as exactly that - correctly, since it cannot
 * know the set is never mutated. This module is on the worker entry's value
 * graph, whose allowlist is empty and stays empty, so the membership test has
 * to be stateless.
 */
function isRecordPlaneCommand(
  command: RuntimeCommand,
): command is RecordPlaneCommand {
  switch (command.kind) {
    case "apply-chat-records":
    case "apply-chat-record-touches":
    case "apply-confirmed-chat-mutation":
    case "apply-looked-up-chat-rows":
    case "apply-chat-record-delta":
    case "mark-chat-records-authoritative":
    case "mark-chat-records-not-authoritative":
      return true;
    default:
      return false;
  }
}

function isControlCommand(command: RuntimeCommand): command is ControlCommand {
  switch (command.kind) {
    case "republish-records-for-current-user":
    case "reproject-for-viewer-change":
    case "request-fresh-snapshot":
    case "retry-migration":
    case "retry-chat-migration":
      return true;
    default:
      return false;
  }
}

function applyRecordPlaneCommand(
  source: EpicRuntimeCorePortSource,
  command: RecordPlaneCommand,
): void {
  switch (command.kind) {
    case "apply-chat-records":
      source.applyChatRecords(
        command.payload.records,
        command.payload.issuedAtSeq,
      );
      return;
    case "apply-chat-record-touches":
      source.applyChatRecordTouches(command.payload.touched);
      return;
    case "apply-confirmed-chat-mutation":
      source.applyConfirmedChatMutation(command.payload.mutation);
      return;
    case "apply-looked-up-chat-rows":
      source.applyLookedUpChatRows(
        command.payload.records,
        command.payload.answeredForViewer,
        command.payload.issuedAtSeq,
      );
      return;
    case "apply-chat-record-delta":
      source.applyChatRecordDelta(command.payload.delta);
      return;
    case "mark-chat-records-authoritative":
      source.markChatRecordListAuthoritative();
      return;
    case "mark-chat-records-not-authoritative":
      source.markChatRecordListNotAuthoritative();
      return;
  }
}

function applyControlCommand(
  source: EpicRuntimeCorePortSource,
  command: ControlCommand,
): void {
  switch (command.kind) {
    case "republish-records-for-current-user":
      source.republishRecordsForCurrentUser();
      return;
    case "reproject-for-viewer-change":
      source.reprojectForViewerChange();
      return;
    case "request-fresh-snapshot":
      source.requestFreshSnapshot();
      return;
    case "retry-migration":
      source.retryMigration();
      return;
    case "retry-chat-migration":
      source.retryChatMigration();
      return;
  }
}

function carryProvisionalRecords(
  source: EpicRuntimeCorePortSource,
  command: Extract<ArgumentCommand, { kind: "carry-provisional-records" }>,
): void {
  const standIns = readRecordStandIns(command.payload.standIns);
  if (standIns === null) {
    source.carryProvisionalRecords(EMPTY_CHATS_SLICE, EMPTY_RECORD_STAND_INS);
    return;
  }
  source.carryProvisionalRecords(
    isChatsSlice(command.payload.chats)
      ? command.payload.chats
      : EMPTY_CHATS_SLICE,
    standIns,
  );
}

function applyArgumentCommand(
  source: EpicRuntimeCorePortSource,
  command: ArgumentCommand,
): void {
  switch (command.kind) {
    case "begin-pending-chat-creation": {
      const pending = readPendingChatCreation(command.payload.pending);
      // DROPPED rather than defaulted: a pending creation with an invented id
      // puts a row on screen that no create will ever resolve.
      if (pending !== null) source.beginPendingChatCreation(pending);
      return;
    }
    case "carry-pending-chat-creations":
      source.carryPendingChatCreations(
        readRetainedChatCreations(command.payload.creations),
      );
      return;
    case "carry-provisional-records": {
      carryProvisionalRecords(source, command);
      return;
    }
    case "retire-provisional-records":
      source.retireProvisionalRecords();
      return;
    case "clear-pending-chat-creation":
      source.clearPendingChatCreation(command.payload.chatId);
      return;
    case "expire-pending-chat-creation-for-cloud-row":
      source.expirePendingChatCreationForCloudRow(command.payload);
      return;
    case "settle-body-carry-owners":
      source.settleBodyCarryOwners?.(command.payload);
      return;
    case "retry-artifact-body":
      source.retryArtifactBody(
        command.payload.artifactId,
        command.payload.refusal,
      );
      return;
    case "artifact-published-seq-demand":
      source.setArtifactPublishedSeqDemand(
        command.payload.artifactId,
        command.payload.need,
      );
      return;
    case "retry-write-command":
      source.retryWriteCommand(command.payload.commandId);
      return;
    case "discard-write-command":
      source.discardWriteCommand(command.payload.commandId);
      return;
    case "detach-transport":
      // Ends the transport while the replica lives on. The member is
      // idempotent (`transportDetached` latches worker-side), which is what
      // makes a duplicated command harmless rather than something this
      // dispatch has to guard.
      source.detachTransport();
      return;
    default:
      // The exhaustiveness guarantee for the whole vocabulary: a kind added to
      // `RuntimeCommandMap` and to neither family above lands here, and
      // `command` is then not `never`, which does not compile.
      return assertNever(command);
  }
}

function assertNever(command: never): never {
  throw new Error(`Unhandled runtime command ${JSON.stringify(command)}`);
}
