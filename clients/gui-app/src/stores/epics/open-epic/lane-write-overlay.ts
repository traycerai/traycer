/**
 * This device's renames, status changes and moves on a task whose artifact
 * rows come from the index lane, kept as metadata overlay chains for the
 * readers to draw (`index-write-overlay.ts`). Display only otherwise: a
 * selection, an export and every authority check read the lane's own rows and
 * pins. The evidence the write queue settles these writes on, and the last
 * check before each goes out, are `lane-write-evidence.ts`'s.
 *
 * A write the display already shows is refused. Each drawn write holds its
 * artifact's row pin from the moment it goes to the queue until it is
 * dropped. Its baseline is the value the pin answers live then, else the
 * value a current range of a held level lists, and travels in the write's
 * intent. A write with no baseline then takes the pin's first live answer
 * from the same authority for drawing, while it is unanswered; one answered
 * first draws nothing.
 *
 * Each write is drawn only on a row of the artifact it was made on, and only
 * while the pins answer for the authority it was made under. A chain (one
 * field of one artifact under one authority) is judged only against that
 * authority's pin, and drawn while the pin allows it:
 * - a peer's value or the artifact deleted drops it at once, and another
 *   artifact under its id drops the writes made on the one it replaced; the
 *   target of a write still unanswered is never a peer's value, and an id the
 *   lane does not know decides nothing;
 * - the pin echoing it keeps it, so a level row the lane has not read again
 *   still draws the acknowledged value, until the pin moves off it to
 *   anything but that value or the target of a write stamped since. The pin
 *   moving to a landed write's target while a later write is unanswered, or
 *   to the last write's once every write has landed, echoes the chain up to
 *   the earliest write past the echo with that target, and the writes after
 *   it anchor on that value, so the pin still showing it once they land
 *   unanswered is stale, not a peer's. Only the pin moving advances the
 *   echo: off it, or before the first echo off the pin's first answer for
 *   the chain. An intermediate value first shown once every write has
 *   landed stays a peer's;
 * - all answered, it is dropped at once 30 s after its last-stamped write
 *   lands, never while a write in it is unanswered.
 * A write made from a row at a peer's value for the chain's earlier writes on
 * that artifact drops them, and is judged from its own baseline. A write
 * carried unsent from a replaced pool session draws from the baseline it was
 * made on, under the authority this session bound it to, and its chain
 * anchors on each value its proof confirms an earlier write committed as on
 * that baseline, before and after its answer; a pin informs only what is
 * drawn, never whether it may go out. A command
 * the queue refuses, abandons or supersedes drops its own write, and a
 * dropped write never returns without a durable Records receipt.
 *
 * A durable receipt keeps the last write per field until the page cache has
 * accepted a covering publication under the same authority. Older rows and
 * pin answers do not resolve it.
 */
import type {
  EpicIndexArtifact,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type {
  CommandRecord,
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  LaneArtifactIdentity,
  LanePinEvidence,
  LaneReplySighting,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  drawnIndexArtifact,
  NO_INDEX_WRITES,
  plainFolderPath,
  type FolderChildChange,
  type HeldCreate,
  type HeldDelete,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import {
  artifactCopyPublication,
  artifactPublicationCovers,
} from "@/stores/epics/artifact-index/artifact-page-cache";
import type { ArtifactRecordPort } from "./artifact-record";
import {
  createLaneWriteEvidence,
  identityOf,
  statusOf,
  type CarriedProof,
} from "./lane-write-evidence";
import {
  mutationTarget,
  resolvePendingField,
  type PendingArtifactStatus,
  type PendingMetadataValue,
  type PendingRename,
  type PendingReparent,
} from "./pending-metadata-overlay";
import {
  carriedLaneAdmission,
  isLaneWriteIntent,
  sameLaneIdentity,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteBaseline,
  type LaneWriteIntent,
  type LaneWriteStanding,
} from "./runtime/epic-write-command";

/**
 * How long an answered write may keep drawing while the pin has not echoed
 * it: the projection overlay's bound (`LANDED_MUTATION_TTL_MS`), past which a
 * pin at the baseline is more plausibly a peer's write back than a stale one.
 */
const LANDED_LANE_WRITE_TTL_MS = 30_000;

type LaneMutation = PendingRename | PendingArtifactStatus | PendingReparent;

/** A drawn write of a chain, with its `LaneWrite.confirmed`. */
interface DrawnWrite<Mutation extends LaneMutation> {
  readonly mutation: Mutation;
  readonly confirmed: readonly PendingMetadataValue[];
}

/** One artifact's drawn moves, in stamp order. */
interface ArtifactMoves {
  readonly identity: LaneArtifactIdentity;
  readonly moves: DrawnWrite<PendingReparent>[];
  committedParent: string | null | undefined;
}

interface LaneWrite {
  readonly intent: LaneWriteIntent;
  /**
   * The authority it was made under: it is drawn and judged only while the
   * pins answer for it, and a baseline taken later must come from it.
   */
  readonly authorityEpoch: string | null;
  /**
   * The artifact the write was made against: as its intent names it, else
   * as the first row says; `null` until then.
   */
  identity: LaneArtifactIdentity | null;
  /** `null` while the baseline waits on the pin's first live answer. */
  mutation: LaneMutation | null;
  readonly baselinePublication: number | null;
  /** The moved artifact's folder at the baseline, kept while its pin rereads. */
  folderPath: string | null;
  /** Whether the queue's outcome is unknown, drawn as answered meanwhile. */
  unknownOutcome: boolean;
  timer: RuntimeTimer | null;
  committedSeq: number | null;
  readonly release: () => void;
  /**
   * For a write carried here, its proof's `confirmedTargets`: values its
   * field may show from writes committed before it, never a peer's. Its chain
   * anchors on each as on its baseline, here and in every reader.
   */
  readonly confirmed: readonly PendingMetadataValue[];
  /**
   * The value the pin echoed of the chain's writes before this one, as
   * `PinEcho` takes it, or `null`: anchored on as `confirmed` is. Drawing
   * only: the queue's evidence never reads it.
   */
  echoAnchor: { readonly value: PendingMetadataValue } | null;
  /**
   * `confirmed` and `echoAnchor`'s value, what the chain anchors on for it
   * besides its baseline: one array until either changes, so publishing
   * finds an unchanged write unchanged.
   */
  anchors: readonly PendingMetadataValue[];
}

/**
 * What a chain's pin last echoed of its own writes: the target of a landed
 * write, every write before it landed, the pin moving to it either once all
 * had landed or while a write after it was still unanswered.
 */
interface PinEcho {
  readonly value: PendingMetadataValue;
  /** The artifact the pin answered as it did. */
  readonly identity: LaneArtifactIdentity;
  /**
   * The chain's writes up to the echoed one; any other, a later write with
   * the same target among them, is still to come.
   */
  readonly settled: ReadonlySet<string>;
}

/** One judgement of a chain: its writes, and what its pin answers. */
interface PinSighting {
  readonly key: string;
  readonly chain: readonly (readonly [string, LaneWrite])[];
  readonly value: PendingMetadataValue;
  readonly identity: LaneArtifactIdentity;
}

/** Anchors `write` on `value`, the pin's echo of the chain before it. */
function anchorOnEcho(write: LaneWrite, value: PendingMetadataValue): void {
  if (write.echoAnchor !== null && write.echoAnchor.value === value) return;
  write.echoAnchor = { value };
  write.anchors = [...write.confirmed, value];
}

/**
 * The earliest write before `end` past `echo` whose target is `value`, every
 * write before `end` landed: its index, else `-1`. The pin moving to that
 * target echoes the chain up to it, however many writes the pin skipped; it
 * proves nothing of a later write repeating the target.
 */
function earliestPastEcho(
  chain: readonly (readonly [string, LaneWrite])[],
  value: PendingMetadataValue,
  echo: PinEcho | undefined,
  end: number,
): number {
  return chain
    .slice(0, end)
    .findIndex(
      ([commandId, write]) =>
        echo?.settled.has(commandId) !== true &&
        targetOf(write.intent) === value,
    );
}

/** A write on its way to the queue, before the queue names it. */
export interface LaneWriteStart {
  /** The written field's value when the write began, for its intent. */
  readonly baseline: LaneWriteBaseline | null;
  /** For the write's intent: see `LaneWriteAdmission.identity`. */
  readonly identity: LaneArtifactIdentity | null;
  /** For the write's intent: see `LaneWriteAdmission.destinationChain`. */
  readonly destinationChain: readonly LaneChainLink[] | null;
  /** The queue took it as `commandId`. */
  stamp(commandId: string): void;
  /** The queue refused it. */
  cancel(): void;
}

export type ArtifactWriteReceiptIntent =
  | EpicWriteCommandIntent
  | {
      readonly kind: "create-artifact";
      readonly artifactId: string;
      readonly parentId: string | null;
      readonly title: string;
    };

export interface LaneWriteOverlay {
  /**
   * Holds the pins the write names and takes its baseline, now. `null`
   * refuses it: the display already shows its value, or it is a move whose
   * destination path raw rows do not show.
   */
  begin(intent: LaneWriteIntent): LaneWriteStart | null;
  /** Whether a drawn drop uses a link predicted by a still-pending move. */
  dependsOnPendingMove(intent: EpicWriteCommandIntent): boolean;
  /**
   * Draws and holds a write carried unsent from a replaced pool session, from
   * the evidence it was made on, under `authorityEpoch`, the authority this
   * session bound it to. `false` where that evidence is not complete, or the
   * queue has already settled it. See `LaneWriteEvidence.adopt`.
   */
  adopt(
    commandId: string,
    intent: LaneWriteIntent,
    authorityEpoch: string,
    confirmed: readonly (string | number | null)[],
  ): boolean;
  /** See `LaneWriteEvidence.carriedProofs`. */
  carriedProofs(): ReadonlyMap<string, CarriedProof>;
  /** Follows the queue's records of the writes this overlay holds. */
  followCommands(
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void;
  /** See `LaneWriteEvidence.standing`. */
  standing(
    commandId: string,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
    fieldValues: readonly (string | number | null)[] | null,
  ): LaneWriteStanding;
  /** See `LaneWriteEvidence.handedOff`. */
  handedOff(
    commandId: string,
    attempt: number,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): void;
  /** See `LaneWriteEvidence.failed`. */
  failed(commandId: string, mayRun: boolean): boolean;
  /** See `LaneWriteEvidence.applied`. */
  applied(commandId: string, attempt: number): LaneReplySighting | null;
  /** Keeps a durable reply in the paged display while its index catches up. */
  noteCommitted(
    commandId: string,
    intent: ArtifactWriteReceiptIntent,
    authorityEpoch: string,
    committedSeq: number,
  ): void;
  notePublication(authorityEpoch: string, published: number): void;
  /** Discards receipts when the task stops using this paged authority. */
  usePagedAuthority(authorityEpoch: string | null): void;
  /** What readers draw; the same reference while nothing drawn changes. */
  writes(): IndexWrites;
  /** The record mode moved: evidence is sent again under the new one. */
  recordModeChanged(): void;
  dispose(): void;
}

export interface LaneWriteOverlaySources {
  readonly records: ArtifactRecordPort;
  /** The oldest publication that can still draw this artifact. */
  readonly oldestCopy?: (artifactId: string) => number | null;
  readonly destinationLags?: (
    parentId: string | null,
    committedSeq: number,
    folderPath: string,
  ) => boolean;
  readonly scheduler: RuntimeScheduler;
  /** Called with {@link LaneWriteOverlay.writes} whenever it changes. */
  readonly publish: (writes: IndexWrites) => void;
  /**
   * The current state@2 record mode's authority and cycle, `null` while none
   * is current: evidence is sent only under it.
   */
  readonly scope: () => {
    readonly authorityEpoch: string;
    readonly cycle: number;
  } | null;
  /** Called with the evidence the write queue has not been sent. */
  readonly observe: (evidence: LanePinEvidence) => void;
}

function fieldOf(
  kind: LaneMutation["kind"],
  artifact: EpicIndexArtifact,
): LaneWriteBaseline["value"] {
  switch (kind) {
    case "rename":
      return artifact.title;
    case "reparent":
      return artifact.parentId;
    case "status":
      return statusOf(artifact);
  }
}

function mutationKindOf(intent: LaneWriteIntent): LaneMutation["kind"] {
  switch (intent.kind) {
    case "rename-artifact":
      return "rename";
    case "update-artifact-status":
      return "status";
    case "reparent-artifact":
      return "reparent";
  }
}

/** `null` where the baseline's value cannot be the written field's. */
function laneMutation(
  requestId: string,
  intent: LaneWriteIntent,
  baseline: PendingMetadataValue,
): LaneMutation | null {
  const nodeId = intent.artifactId;
  switch (intent.kind) {
    case "rename-artifact":
      return typeof baseline === "string"
        ? {
            kind: "rename",
            requestId,
            nodeId,
            title: intent.title,
            baseline,
            landed: false,
          }
        : null;
    case "update-artifact-status":
      return baseline === null || typeof baseline === "number"
        ? {
            kind: "status",
            requestId,
            nodeId,
            status: intent.status,
            baseline,
            landed: false,
          }
        : null;
    case "reparent-artifact":
      return baseline === null || typeof baseline === "string"
        ? {
            kind: "reparent",
            requestId,
            nodeId,
            parentId: intent.parentId,
            baseline,
            landed: false,
          }
        : null;
  }
}

/**
 * What `value`, as a row shows it, is to the writes of one chain: a peer's
 * (off every anchor, its `confirmed` values among them, and no unanswered
 * write's own target, since the host can apply a write before its answer
 * arrives), their echo, or neither.
 */
function judgeValue(
  chain: readonly DrawnWrite<LaneMutation>[],
  kind: LaneMutation["kind"],
  nodeId: string,
  value: PendingMetadataValue,
): "peer" | "echo" | null {
  const resolved = resolvePendingField(
    {
      overlay: new Map(
        chain.map(({ mutation }) => [mutation.requestId, mutation]),
      ),
      confirmed: new Map(
        chain.map(({ mutation, confirmed }) => [mutation.requestId, confirmed]),
      ),
    },
    kind,
    nodeId,
    value,
  );
  if (resolved.deadReason === "echo") return "echo";
  const ownUnanswered = chain.some(
    ({ mutation }) => !mutation.landed && mutationTarget(mutation) === value,
  );
  return resolved.deadReason === "superseded" && !ownUnanswered ? "peer" : null;
}

/**
 * Whether the pin, having echoed `echo`, has moved off it: it shows neither
 * that value nor the target of a write stamped since. That is a peer's,
 * whatever an older anchor of the chain reads it as: a level row the lane
 * has not read again may still list an older value, the pin may not.
 */
function movedOffEcho(
  echo: PinEcho,
  chain: readonly (readonly [string, LaneWrite])[],
  value: PendingMetadataValue,
): boolean {
  if (value === echo.value) return false;
  return !chain.some(
    ([commandId, write]) =>
      !echo.settled.has(commandId) && targetOf(write.intent) === value,
  );
}

function chainKeyOf(
  intent: LaneWriteIntent,
  authorityEpoch: string | null,
): string {
  return JSON.stringify([
    mutationKindOf(intent),
    intent.artifactId,
    authorityEpoch,
  ]);
}

function targetOf(intent: LaneWriteIntent): PendingMetadataValue {
  switch (intent.kind) {
    case "rename-artifact":
      return intent.title;
    case "update-artifact-status":
      return intent.status;
    case "reparent-artifact":
      return intent.parentId;
  }
}

export function createLaneWriteOverlay(
  sources: LaneWriteOverlaySources,
): LaneWriteOverlay {
  const { records, scheduler } = sources;
  /** In stamp order, which the chain rule reads. */
  const held = new Map<string, LaneWrite>();
  const deletes = new Map<string, HeldDelete>();
  const creates = new Map<string, HeldCreate>();
  let pagedAuthority: string | null = null;
  let publishedSequence: number | null = null;
  /** Chains whose settled value the pin has shown, by chain key. */
  const echoed = new Map<string, PinEcho>();
  /** Each chain's first pin answer, by chain key: see `firstAnswer`. */
  const answered = new Map<
    string,
    {
      readonly value: PendingMetadataValue;
      readonly identity: LaneArtifactIdentity;
    }
  >();
  const evidence = createLaneWriteEvidence({
    records,
    scheduler,
    scope: sources.scope,
    observe: sources.observe,
  });
  let published: IndexWrites = NO_INDEX_WRITES;
  let disposed = false;
  const unsubscribe = records.subscribe(() => {
    // Evidence first: the queue settles on what drops a chain here.
    evidence.flush();
    sweep();
    // A moved artifact's pin or listing can change what is drawn with no
    // chain changing.
    republish();
  });

  function chainOf(key: string): [string, LaneWrite][] {
    return [...held].filter(
      ([, write]) => chainKeyOf(write.intent, write.authorityEpoch) === key,
    );
  }

  function drop(commandId: string): void {
    const write = held.get(commandId);
    if (write === undefined) return;
    held.delete(commandId);
    write.timer?.cancel();
    write.release();
    const key = chainKeyOf(write.intent, write.authorityEpoch);
    if (chainOf(key).length > 0) return;
    echoed.delete(key);
    answered.delete(key);
  }

  function dropChain(key: string): void {
    for (const [commandId, write] of chainOf(key))
      if (write.committedSeq === null) drop(commandId);
  }

  function allCopiesCover(artifactId: string, committedSeq: number): boolean {
    if (!artifactPublicationCovers(publishedSequence, committedSeq))
      return false;
    const oldest = sources.oldestCopy?.(artifactId) ?? null;
    return oldest === null || artifactPublicationCovers(oldest, committedSeq);
  }

  function anchorLaterWrites(
    key: string,
    commandId: string,
    value: PendingMetadataValue,
  ): void {
    const chain = chainOf(key);
    const stamped = chain.findIndex(([id]) => id === commandId);
    for (const [, later] of chain.slice(stamped + 1))
      anchorOnEcho(later, value);
  }

  function releasePublished(commandId: string, write: LaneWrite): void {
    anchorLaterWrites(
      chainKeyOf(write.intent, write.authorityEpoch),
      commandId,
      targetOf(write.intent),
    );
    drop(commandId);
  }

  function receivedMutation(
    commandId: string,
    intent: LaneWriteIntent,
    baseline: LaneWriteBaseline | null,
  ): LaneMutation | null {
    return baseline === null
      ? null
      : laneMutation(commandId, intent, baseline.value);
  }

  function receiptMutation(
    key: string,
    mutation: LaneMutation | null,
    baselinePublication: number | null,
  ): LaneMutation | null {
    if (mutation?.kind !== "reparent") return mutation;
    const previous = chainOf(key).findLast(
      ([id, write]) =>
        id !== mutation.requestId &&
        write.committedSeq !== null &&
        !artifactPublicationCovers(baselinePublication, write.committedSeq),
    )?.[1].mutation;
    return previous?.kind === "reparent"
      ? { ...mutation, baseline: previous.parentId }
      : mutation;
  }

  function writeIsCovered(write: LaneWrite, committedSeq: number): boolean {
    if (!allCopiesCover(write.intent.artifactId, committedSeq)) return false;
    const move = write.mutation;
    return (
      move?.kind !== "reparent" ||
      ((move.baseline === null ||
        allCopiesCover(move.baseline, committedSeq)) &&
        (move.parentId === null ||
          allCopiesCover(move.parentId, committedSeq)) &&
        sources.destinationLags?.(
          move.parentId,
          committedSeq,
          write.folderPath ??
            plainFolderPath(movePin(write)?.artifact.relativePath ?? null),
        ) !== true)
    );
  }

  function noteMetadataReceipt(
    commandId: string,
    intent: LaneWriteIntent,
    authorityEpoch: string,
    committedSeq: number,
  ): void {
    const lane = intent.lane;
    if (lane === undefined) return;
    const previous = held.get(commandId);
    if ((previous?.authorityEpoch ?? lane.authorityEpoch) !== authorityEpoch)
      return;
    const identity = previous?.identity ?? lane.identity;
    const key = chainKeyOf(intent, authorityEpoch);
    const { baselinePublication, folderPath } = previous ?? {
      baselinePublication: null,
      folderPath: null,
    };
    const mutation = receiptMutation(
      key,
      previous?.mutation ?? receivedMutation(commandId, intent, lane.baseline),
      baselinePublication,
    );
    previous?.timer?.cancel();
    held.set(commandId, {
      intent,
      authorityEpoch,
      identity,
      mutation: mutation === null ? null : { ...mutation, landed: true },
      baselinePublication,
      folderPath,
      unknownOutcome: false,
      timer: null,
      committedSeq,
      release: previous?.release ?? records.hold(intent.artifactId),
      confirmed: [],
      echoAnchor: null,
      anchors: [],
    });
    compactCommittedChain(commandId, key, targetOf(intent));
  }

  function compactCommittedChain(
    commandId: string,
    key: string,
    target: PendingMetadataValue,
  ): void {
    // The durable reply succeeds the earlier settled values of this field.
    anchorLaterWrites(key, commandId, target);
    for (const [id, write] of chainOf(key))
      if (
        id !== commandId &&
        write.committedSeq === null &&
        write.mutation?.landed === true
      )
        drop(id);
    echoed.delete(key);
    answered.delete(key);
  }

  function holdsOlderPageValue(
    chain: readonly (readonly [string, LaneWrite])[],
    first: LaneWrite,
    copies: readonly EpicIndexArtifact[],
  ): boolean {
    if (copies.length === 0) return false;
    const kind = mutationKindOf(first.intent);
    const writes = chain.flatMap(([, write]) =>
      write.mutation === null
        ? []
        : [{ mutation: write.mutation, confirmed: write.anchors }],
    );
    const identity = first.identity;
    return (
      identity !== null &&
      copies.some(
        (row) =>
          sameLaneIdentity(identity, identityOf(row)) &&
          judgeValue(writes, kind, row.id, fieldOf(kind, row)) === null,
      )
    );
  }

  function keepsEchoOverOlderPages(
    key: string,
    chain: readonly (readonly [string, LaneWrite])[],
    write: LaneWrite,
  ): boolean {
    // The pin may first show the same target at an earlier point in the
    // chain. Until the older pages catch up, they still need this last value.
    if (
      echoed.get(key)?.value !== targetOf(write.intent) ||
      records.authorityEpoch() !== write.authorityEpoch ||
      chain.some(([, other]) => other.unknownOutcome)
    )
      return false;
    return holdsOlderPageValue(
      chain,
      write,
      records.laggingCopies?.(write.intent.artifactId) ?? [],
    );
  }

  /**
   * The chain's last-stamped write expires the whole chain, once nothing in
   * it is unanswered; any other write's timer waits a further bound.
   */
  function armExpiry(commandId: string, write: LaneWrite): void {
    write.timer?.cancel();
    const timer = scheduler.schedule(LANDED_LANE_WRITE_TTL_MS, () => {
      if (disposed || held.get(commandId)?.timer !== timer) return;
      write.timer = null;
      const key = chainKeyOf(write.intent, write.authorityEpoch);
      const chain = chainOf(key);
      const isTail = chain.at(-1)?.[0] === commandId;
      if (
        !isTail ||
        chain.some(([, other]) => other.mutation?.landed !== true) ||
        keepsEchoOverOlderPages(key, chain, write)
      ) {
        armExpiry(commandId, write);
        return;
      }
      dropChain(key);
      republish();
    });
    write.timer = timer;
  }

  function land(commandId: string, write: LaneWrite): void {
    if (write.mutation === null || write.mutation.landed) return;
    write.mutation = { ...write.mutation, landed: true };
    armExpiry(commandId, write);
  }

  function isDeleted(artifactId: string): boolean {
    return records.read(artifactId)?.state === "deleted";
  }

  function takeWriteBaseline(commandId: string, write: LaneWrite): boolean {
    const artifactId = write.intent.artifactId;
    const pinned = records.pinnedRow(artifactId)?.artifact;
    const row =
      pinned ??
      (write.committedSeq === null ? null : records.listedArtifact(artifactId));
    if (row === null) return false;
    // A late baseline comes only from the artifact the write was made on;
    // the chain's judgement drops it for another one.
    const identity = identityOf(row);
    if (write.identity !== null && !sameLaneIdentity(write.identity, identity))
      return false;
    write.identity = identity;
    if (write.intent.kind === "reparent-artifact")
      write.folderPath = plainFolderPath(row.relativePath);
    write.mutation = laneMutation(
      commandId,
      write.intent,
      fieldOf(mutationKindOf(write.intent), row),
    );
    if (write.committedSeq !== null && write.mutation !== null)
      write.mutation = { ...write.mutation, landed: true };
    if (write.unknownOutcome) land(commandId, write);
    return true;
  }

  /** Takes waiting baselines and judges each chain against its pin. */
  function sweep(): boolean {
    let changed = false;
    for (const [commandId, write] of [...held]) {
      // What the pins answer for another authority says nothing of it.
      if (
        write.mutation !== null ||
        records.authorityEpoch() !== write.authorityEpoch
      ) {
        continue;
      }
      if (write.committedSeq === null && isDeleted(write.intent.artifactId)) {
        drop(commandId);
        changed = true;
        continue;
      }
      if (takeWriteBaseline(commandId, write)) changed = true;
    }
    const keys = new Set(
      [...held.values()].map((write) =>
        chainKeyOf(write.intent, write.authorityEpoch),
      ),
    );
    for (const key of keys) {
      if (judgeChain(key)) changed = true;
    }
    return changed;
  }

  /**
   * The chain's writes made on another artifact than the pin shows, dropped:
   * `true` when one was.
   */
  function dropReplaced(key: string, identity: LaneArtifactIdentity): boolean {
    const replaced = chainOf(key).filter(
      ([, write]) =>
        write.identity !== null && !sameLaneIdentity(write.identity, identity),
    );
    for (const [commandId] of replaced) drop(commandId);
    return replaced.length > 0;
  }

  /**
   * Drops the drawn writes of `intent`'s chain under `authorityEpoch`, made on
   * the baseline's artifact, that the baseline shows a peer's value for: the
   * write now made from that row takes over, judged from its own baseline.
   * Only what is drawn goes; the queue still judges every command.
   */
  function retireContradicted(
    intent: LaneWriteIntent,
    baseline: LaneWriteBaseline,
    authorityEpoch: string | null,
  ): void {
    const chain = chainOf(chainKeyOf(intent, authorityEpoch));
    const drawn = chain.flatMap(([commandId, write]) =>
      write.committedSeq === null &&
      write.mutation !== null &&
      write.identity !== null &&
      sameLaneIdentity(write.identity, baseline.identity)
        ? [{ commandId, mutation: write.mutation, confirmed: write.anchors }]
        : [],
    );
    const verdict = judgeValue(
      drawn,
      mutationKindOf(intent),
      intent.artifactId,
      baseline.value,
    );
    if (verdict !== "peer") return;
    for (const { commandId } of drawn) drop(commandId);
  }

  /**
   * `true` when a write of the chain was dropped. A chain made under another
   * authority than the pins answer for is left as it is.
   */
  function judgeChain(key: string): boolean {
    const entries = chainOf(key);
    if (entries.some(([, write]) => write.committedSeq !== null)) return false;
    const first = entries.at(0)?.[1];
    if (
      first === undefined ||
      first.authorityEpoch !== records.authorityEpoch()
    )
      return false;
    const { artifactId } = first.intent;
    if (isDeleted(artifactId)) {
      dropChain(key);
      return true;
    }
    const copies = records.laggingCopies?.(artifactId) ?? null;
    const current =
      records.pinnedRow(artifactId)?.artifact ??
      (copies === null ? null : records.listedArtifact(artifactId));
    if (current === null) return false;
    const identity = identityOf(current);
    const replaced = dropReplaced(key, identity);
    const chain = chainOf(key);
    if (chain.length === 0) return replaced;
    const kind = mutationKindOf(first.intent);
    return (
      judgeDrawnChain(
        { key, chain, value: fieldOf(kind, current), identity },
        kind,
        artifactId,
        copies,
      ) || replaced
    );
  }

  function judgeDrawnChain(
    sighting: PinSighting,
    kind: LaneMutation["kind"],
    artifactId: string,
    copies: readonly EpicIndexArtifact[] | null,
  ): boolean {
    const move = pinMove(sighting);
    const { key, chain, value } = sighting;
    if (move === "off") {
      dropChain(key);
      return true;
    }
    const unanswered = chain.findIndex(
      ([, write]) => write.mutation?.landed !== true,
    );
    // The pin advancing along the chain's own landed writes while a later
    // one is in flight. Once every write has landed, only the last target
    // is an echo.
    if (move === "moved" && unanswered > 0) advanceEcho(sighting, unanswered);
    anchorPastEcho(key, chain);
    const drawn = chain.flatMap(([, write]) =>
      write.mutation === null
        ? []
        : [{ mutation: write.mutation, confirmed: write.anchors }],
    );
    if (drawn.length === 0) return false;
    const verdict = judgeValue(drawn, kind, artifactId, value);
    if (verdict === "peer") {
      dropChain(key);
      return true;
    }
    if (verdict !== "echo") return false;
    if (move === "moved") {
      advanceEcho(sighting, chain.length);
      anchorPastEcho(key, chain);
    }
    const first = chain[0][1];
    if (
      copies === null ||
      unanswered >= 0 ||
      chain.some(([, write]) => write.unknownOutcome) ||
      holdsOlderPageValue(chain, first, copies)
    )
      return false;
    dropChain(key);
    return true;
  }

  /**
   * Where the pin stands against the chain's echo, an echo of another
   * artifact under the id forgotten first: `"off"` where it moved off it to
   * a peer's value (`movedOffEcho`), `"moved"` where it shows another value
   * than the echo, or before the first echo than its first answer, and
   * `"still"` otherwise. Only a move is evidence of a new echo.
   */
  function pinMove(sighting: PinSighting): "off" | "moved" | "still" {
    const { key, chain, value, identity } = sighting;
    const forgotten = echoed.get(key);
    if (
      forgotten !== undefined &&
      !sameLaneIdentity(forgotten.identity, identity)
    ) {
      echoed.delete(key);
    }
    const echo = echoed.get(key);
    if (echo !== undefined && movedOffEcho(echo, chain, value)) return "off";
    const before = echo === undefined ? firstAnswer(sighting) : echo.value;
    return before === value ? "still" : "moved";
  }

  /**
   * The value the chain's pin first answered for the artifact it names now,
   * kept until the chain empties: what it showed before any echo, whatever
   * the writes' baselines say. A chain begun here takes the pin's live
   * answer as its first write began (`seedAnswer`); else the first answer
   * judged. A carried write may already show on that answer, and is then
   * never echoed from it.
   */
  function firstAnswer(sighting: PinSighting): PendingMetadataValue {
    const { key, value, identity } = sighting;
    const first = answered.get(key);
    if (first !== undefined && sameLaneIdentity(first.identity, identity)) {
      return first.value;
    }
    answered.set(key, { value, identity });
    return value;
  }

  /**
   * Gives a new chain the pin's live answer `row` as its first write began,
   * before the write could reach it: the host can apply a write, and the pin
   * echo it, before the queue names the command.
   */
  function seedAnswer(
    key: string,
    row: EpicIndexArtifact,
    kind: LaneMutation["kind"],
  ): void {
    if (answered.has(key)) return;
    answered.set(key, { value: fieldOf(kind, row), identity: identityOf(row) });
  }

  /**
   * Echoes the chain up to the earliest write before `end` past its echo
   * whose target the pin shows, where there is one.
   */
  function advanceEcho(sighting: PinSighting, end: number): void {
    const { key, chain, value, identity } = sighting;
    const index = earliestPastEcho(chain, value, echoed.get(key), end);
    if (index < 0) return;
    echoed.set(key, {
      value,
      identity,
      settled: new Set(
        chain.slice(0, index + 1).map(([commandId]) => commandId),
      ),
    });
  }

  /**
   * Anchors each write past the chain's echo on it, so the pin still showing
   * the echo once they land is stale, not a peer's.
   */
  function anchorPastEcho(
    key: string,
    chain: readonly (readonly [string, LaneWrite])[],
  ): void {
    const echo = echoed.get(key);
    if (echo === undefined) return;
    for (const [commandId, write] of chain) {
      if (!echo.settled.has(commandId)) anchorOnEcho(write, echo.value);
    }
  }

  /**
   * The field as readers draw it on `from`, the raw row the write begins on,
   * with the writes published to them.
   */
  function drawnValue(
    intent: LaneWriteIntent,
    from: EpicIndexArtifact | null,
  ): PendingMetadataValue | undefined {
    return from === null
      ? undefined
      : fieldOf(mutationKindOf(intent), drawnIndexArtifact(from, published));
  }

  function placeCovers(id: string, committedSeq: number): boolean {
    const row = records.pinnedRow(id)?.artifact ?? records.listedArtifact(id);
    return (
      row !== null &&
      artifactPublicationCovers(artifactCopyPublication(row), committedSeq)
    );
  }

  /**
   * The drawn moves of each artifact, apart from another's under its id,
   * under the authority the pins answer for.
   */
  function drawnMoves(): readonly ArtifactMoves[] {
    const moves = new Map<string, ArtifactMoves>();
    const current = records.authorityEpoch();
    for (const [, write] of orderedWrites()) {
      const { intent, authorityEpoch, identity, mutation } = write;
      if (
        mutation?.kind !== "reparent" ||
        identity === null ||
        authorityEpoch !== current
      ) {
        continue;
      }
      const key = JSON.stringify([
        intent.artifactId,
        identity.kind,
        identity.createdAt,
      ]);
      const group = moves.get(key) ?? {
        identity,
        moves: [],
        committedParent: undefined,
      };
      if (write.committedSeq === null)
        group.moves.push({ mutation, confirmed: write.anchors });
      else if (!placeCovers(intent.artifactId, write.committedSeq))
        group.committedParent = mutation.parentId;
      moves.set(key, group);
    }
    return [...moves.values()];
  }

  function countRow(id: string): EpicIndexArtifact | null {
    return (
      records.listedArtifact(id) ??
      records.laggingCopies?.(id)?.[0] ??
      records.pinnedRow(id)?.artifact ??
      records.drawnPin?.(id)?.artifact ??
      null
    );
  }

  function noteFolderChildChange(
    changes: FolderChildChange[],
    placement: Pick<HeldDelete, "parentId"> & {
      readonly relativePath: string | null;
    },
    sequence: number | null,
    delta: -1 | 1,
  ): void {
    const { parentId, relativePath } = placement;
    const path = plainFolderPath(relativePath);
    if (parentId === null || path === "" || records.folderCountAt === undefined)
      return;
    const parent = countRow(parentId);
    const publication =
      parent === null ? null : artifactCopyPublication(parent);
    if (
      publication === null ||
      (sequence !== null && artifactPublicationCovers(publication, sequence))
    )
      return;

    const [folder, ...nested] = path.split("/");
    const before = records.folderCountAt(parentId, folder, publication);
    if (before === null) return;
    // A nested artifact empties its top folder only when each folder in its
    // path has a single child at the counted publication.
    if (delta === -1 && nested.length > 0) {
      if (before !== 1) return;
      let prefix = folder;
      for (const part of nested) {
        prefix += `/${part}`;
        if (records.folderCountAt(parentId, prefix, publication) !== 1) return;
      }
    }
    changes.push([parentId, folder, before, publication, sequence, delta]);
  }

  /**
   * The move from the current row or last held placement, until the lane
   * already shows its target or a peer changes its placement.
   */
  function pendingChildMove({
    identity,
    moves,
    committedParent,
  }: ArtifactMoves): {
    readonly from: string | null;
    readonly to: string | null;
    readonly relativePath: string | null;
  } | null {
    const first = moves.at(0)?.mutation;
    const last = moves.at(-1)?.mutation;
    if (first === undefined || last === undefined) return null;
    const holder =
      records.pinnedRow(first.nodeId)?.artifact ??
      records.listedArtifact(first.nodeId);
    const row = holder ?? countRow(first.nodeId);
    if (row === null || !sameLaneIdentity(identityOf(row), identity))
      return null;
    const rawParent = holder === null ? first.baseline : holder.parentId;
    const from = committedParent === undefined ? rawParent : committedParent;
    if (
      from === last.parentId ||
      (committedParent === undefined &&
        (judgeValue(moves, "reparent", first.nodeId, from) === "peer" ||
          records.listedUnder(first.nodeId, last.parentId, identity)))
    )
      return null;
    return { from, to: last.parentId, relativePath: row.relativePath };
  }

  function childDeltas(
    folderChanges: FolderChildChange[],
  ): Map<string, number> {
    const deltas = new Map<string, number>();
    const add = (id: string | null, by: number): void => {
      if (id !== null) deltas.set(id, (deltas.get(id) ?? 0) + by);
    };
    for (const moves of drawnMoves()) {
      const move = pendingChildMove(moves);
      if (move === null) continue;
      const { from, to, relativePath } = move;
      if (plainFolderPath(relativePath) === "") {
        add(from, -1);
        add(to, 1);
      } else {
        noteFolderChildChange(
          folderChanges,
          { parentId: from, relativePath },
          null,
          -1,
        );
        noteFolderChildChange(
          folderChanges,
          { parentId: to, relativePath },
          null,
          1,
        );
      }
    }
    return deltas;
  }

  function sameEntries<Value>(
    a: ReadonlyMap<string, Value>,
    b: ReadonlyMap<string, Value>,
  ): boolean {
    return (
      a.size === b.size && [...a].every(([key, value]) => b.get(key) === value)
    );
  }

  function movePin(write: LaneWrite): EpicIndexPinnedRow | null {
    if (write.intent.kind !== "reparent-artifact") return null;
    const id = write.intent.artifactId;
    return records.pinnedRow(id) ?? records.drawnPin?.(id) ?? null;
  }

  function orderedWrites(): [string, LaneWrite][] {
    return [...held].sort(
      ([, a], [, b]) =>
        Number(a.committedSeq === null) - Number(b.committedSeq === null),
    );
  }

  function effectiveParents(): Map<string, string | null> {
    const parents = new Map(
      records.drawableParents?.() ?? records.knownParents?.() ?? [],
    );
    for (const [, { intent, committedSeq }] of orderedWrites()) {
      if (intent.kind !== "reparent-artifact" || committedSeq === null)
        continue;
      if (!placeCovers(intent.artifactId, committedSeq))
        parents.set(intent.artifactId, intent.parentId);
    }
    return parents;
  }

  function hiddenDeletes(): ReadonlyMap<string, number> {
    if (deletes.size === 0) return NO_INDEX_WRITES.deletedIds;
    const ids = new Map(
      [...deletes].map(([id, receipt]) => [id, receipt.committedSeq]),
    );
    const children = new Map<string, string[]>();
    for (const [id, parent] of effectiveParents()) {
      if (parent === null) continue;
      const siblings = children.get(parent) ?? [];
      siblings.push(id);
      children.set(parent, siblings);
    }
    for (const [id, sequence] of ids)
      for (const child of children.get(id) ?? [])
        if (!ids.has(child)) ids.set(child, sequence);
    return ids;
  }

  function deleteIsCovered(
    id: string,
    receipt: HeldDelete,
    hidden: ReadonlyMap<string, number>,
  ): boolean {
    if (!allCopiesCover(id, receipt.committedSeq)) return false;
    if (
      receipt.parentId !== null &&
      !allCopiesCover(receipt.parentId, receipt.committedSeq)
    )
      return false;
    return [...hidden].every(
      ([child, sequence]) =>
        sequence !== receipt.committedSeq || allCopiesCover(child, sequence),
    );
  }

  function createIsCovered(id: string, receipt: HeldCreate): boolean {
    return (
      records.listedArtifact(id) !== null ||
      (artifactPublicationCovers(publishedSequence, receipt.committedSeq) &&
        sources.destinationLags?.(
          receipt.parentId,
          receipt.committedSeq,
          "",
        ) !== true)
    );
  }

  function receivedFolderChanges(): FolderChildChange[] {
    const changes: FolderChildChange[] = [];
    for (const { parentId, relativePath, committedSeq } of deletes.values()) {
      if (relativePath !== undefined)
        noteFolderChildChange(
          changes,
          { parentId, relativePath },
          committedSeq,
          -1,
        );
    }
    // Create replies name the artifact, and only a row answer gives its path.
    for (const [id, { parentId, committedSeq }] of creates) {
      const created = records.pinnedRow(id)?.artifact;
      if (
        created !== undefined &&
        created.parentId === parentId &&
        artifactPublicationCovers(
          artifactCopyPublication(created),
          committedSeq,
        )
      )
        noteFolderChildChange(changes, created, committedSeq, 1);
    }
    return changes;
  }

  function noteMoveChildChanges(
    write: LaneWrite,
    row: EpicIndexArtifact | null,
    movePaths: Map<string, string | null>,
    changes: FolderChildChange[],
  ): void {
    const { mutation, committedSeq, identity } = write;
    if (
      mutation?.kind !== "reparent" ||
      committedSeq === null ||
      row === null ||
      identity === null ||
      !sameLaneIdentity(identityOf(row), identity)
    )
      return;
    const { relativePath } = row;
    movePaths.set(mutation.requestId, relativePath);
    noteFolderChildChange(
      changes,
      { parentId: mutation.baseline, relativePath },
      committedSeq,
      -1,
    );
    noteFolderChildChange(
      changes,
      { parentId: mutation.parentId, relativePath },
      committedSeq,
      1,
    );
  }

  function collectIndexWrites(): IndexWrites {
    const overlay = new Map<string, LaneMutation>();
    const confirmed = new Map<string, readonly PendingMetadataValue[]>();
    const identities = new Map<string, LaneArtifactIdentity>();
    const pinnedRows = new Map<string, EpicIndexPinnedRow>();
    const current = records.authorityEpoch();
    const awaitingPublication = new Map<string, number>();
    const movePaths = new Map<string, string | null>();
    const folderChildChanges = receivedFolderChanges();
    const deletedIds = hiddenDeletes();
    for (const [commandId, write] of orderedWrites()) {
      // Drawn from its baseline on, which names its artifact, and only under
      // the authority it was made under.
      if (
        write.mutation === null ||
        write.identity === null ||
        write.authorityEpoch !== current
      ) {
        continue;
      }
      overlay.set(commandId, write.mutation);
      if (write.committedSeq !== null)
        awaitingPublication.set(commandId, write.committedSeq);
      if (write.anchors.length > 0) confirmed.set(commandId, write.anchors);
      identities.set(commandId, write.identity);
      const pinned = movePin(write);
      if (pinned !== null) pinnedRows.set(write.intent.artifactId, pinned);
      if (write.mutation.kind === "reparent" && write.committedSeq !== null)
        noteMoveChildChanges(
          write,
          pinned?.artifact ?? countRow(write.intent.artifactId),
          movePaths,
          folderChildChanges,
        );
    }
    if (overlay.size === 0 && deletedIds.size === 0 && creates.size === 0)
      return NO_INDEX_WRITES;
    const deltas = childDeltas(folderChildChanges);
    return {
      overlay,
      awaitingPublication,
      movePaths,
      folderChildChanges,
      deletedIds,
      deletedFrom: new Map(deletes),
      created: new Map(creates),
      confirmed,
      identities,
      pinnedRows,
      childDeltas: deltas,
    };
  }

  function republish(): void {
    if (disposed) return;
    const next = collectIndexWrites();
    if (
      sameEntries(next.overlay, published.overlay) &&
      sameEntries(next.awaitingPublication, published.awaitingPublication) &&
      sameEntries(next.deletedIds, published.deletedIds) &&
      sameEntries(next.deletedFrom, published.deletedFrom) &&
      sameEntries(next.movePaths, published.movePaths) &&
      next.folderChildChanges.length === published.folderChildChanges.length &&
      next.folderChildChanges.every((change, index) =>
        change.every(
          (value, field) =>
            value === published.folderChildChanges[index][field],
        ),
      ) &&
      sameEntries(next.created, published.created) &&
      sameEntries(next.confirmed, published.confirmed) &&
      sameEntries(next.identities, published.identities) &&
      sameEntries(next.pinnedRows, published.pinnedRows) &&
      sameEntries(next.childDeltas, published.childDeltas)
    )
      return;
    published = next;
    sources.publish(next);
  }

  /**
   * The row a write is made from. An editor's rename is made on the artifact
   * the editor opened on, so a row of another one, or a pin the index has not
   * confirmed, is not that row.
   */
  function rowWrittenFrom(
    intent: LaneWriteIntent,
    openedOn: LaneWriteBaseline | null | undefined,
  ): EpicIndexArtifact | null {
    const { artifactId } = intent;
    const pinned = records.pinnedRow(artifactId)?.artifact ?? null;
    if (openedOn === undefined)
      return pinned ?? records.listedArtifact(artifactId);
    if (openedOn === null) return null;
    const answer = records.identityAnswer(artifactId, openedOn.identity);
    return answer === "refuted" ? null : answer;
  }

  function dependsOnPendingMove(intent: EpicWriteCommandIntent): boolean {
    if (intent.kind !== "reparent-artifact" || intent.drawnMove === undefined) {
      return false;
    }
    const { sourcePath, destination } = intent.drawnMove;
    const path = [...sourcePath, ...destination];
    const authorityEpoch = records.authorityEpoch();
    for (const {
      authorityEpoch: authority,
      identity,
      mutation,
      unknownOutcome,
    } of held.values()) {
      if (
        authority !== authorityEpoch ||
        identity === null ||
        mutation?.kind !== "reparent" ||
        mutation.baseline === mutation.parentId ||
        (mutation.landed && !unknownOutcome)
      )
        continue;
      if (
        path.some((link) => {
          if (
            mutation.nodeId !== link.artifactId ||
            mutation.parentId !== link.parentId ||
            !sameLaneIdentity(identity, link.identity)
          )
            return false;
          const answer = records.identityAnswer(link.artifactId, link.identity);
          return (
            answer === null ||
            answer === "refuted" ||
            answer.parentId !== link.parentId
          );
        })
      )
        return true;
    }
    return false;
  }

  return {
    dependsOnPendingMove,
    begin(intent) {
      if (disposed || dependsOnPendingMove(intent)) return null;
      const pinned = records.pinnedRow(intent.artifactId);
      const openedOn =
        intent.kind === "rename-artifact" ? intent.openedOn : undefined;
      const drawnMove =
        intent.kind === "reparent-artifact" ? intent.drawnMove : undefined;
      const sourceRow = rowWrittenFrom(intent, openedOn);
      const from = drawnMove === undefined ? sourceRow : null;
      const baselinePublication =
        sourceRow === null ? null : artifactCopyPublication(sourceRow);
      const baseline: LaneWriteBaseline | null =
        drawnMove?.source ??
        (from === null
          ? (openedOn ?? null)
          : {
              identity: identityOf(from),
              value: fieldOf(mutationKindOf(intent), from),
            });
      const drawn =
        drawnMove === undefined
          ? drawnValue(intent, from)
          : drawnMove.source.value;
      if (drawn === targetOf(intent)) return null;
      const gathered = evidence.begin(intent, baseline?.identity ?? null);
      if (gathered === null) return null;
      const release = records.hold(intent.artifactId);
      const authorityEpoch = records.authorityEpoch();
      let settled = false;
      return {
        baseline,
        identity: gathered.identity,
        destinationChain: gathered.destinationChain,
        stamp(commandId) {
          if (settled) return;
          settled = true;
          gathered.stamp(commandId);
          if (disposed) {
            release();
            return;
          }
          if (baseline !== null) {
            retireContradicted(intent, baseline, authorityEpoch);
          }
          const first = pinned?.artifact ?? from;
          if (first !== null)
            seedAnswer(
              chainKeyOf(intent, authorityEpoch),
              first,
              mutationKindOf(intent),
            );
          const next: LaneWrite = {
            intent,
            authorityEpoch,
            identity: gathered.identity,
            baselinePublication,
            folderPath:
              intent.kind === "reparent-artifact" && sourceRow !== null
                ? plainFolderPath(sourceRow.relativePath)
                : null,
            mutation:
              baseline === null
                ? null
                : laneMutation(commandId, intent, baseline.value),
            unknownOutcome: false,
            timer: null,
            committedSeq: null,
            release,
            confirmed: [],
            echoAnchor: null,
            anchors: [],
          };
          const preceding = chainOf(
            chainKeyOf(intent, authorityEpoch),
          ).findLast(
            ([, write]) =>
              write.committedSeq !== null &&
              write.identity !== null &&
              next.identity !== null &&
              sameLaneIdentity(write.identity, next.identity),
          );
          if (preceding !== undefined)
            anchorOnEcho(next, targetOf(preceding[1].intent));
          held.set(commandId, next);
          sweep();
          republish();
        },
        cancel() {
          if (settled) return;
          settled = true;
          gathered.cancel();
          release();
        },
      };
    },
    adopt(commandId, intent, authorityEpoch, confirmed) {
      const lane = carriedLaneAdmission(intent);
      if (
        disposed ||
        lane === null ||
        lane.baseline === null ||
        held.has(commandId) ||
        !evidence.adopt(commandId, intent, authorityEpoch, confirmed)
      ) {
        return false;
      }
      const release = records.hold(intent.artifactId);
      held.set(commandId, {
        intent,
        authorityEpoch,
        identity: lane.identity,
        baselinePublication: null,
        folderPath: null,
        mutation: laneMutation(commandId, intent, lane.baseline.value),
        unknownOutcome: false,
        timer: null,
        committedSeq: null,
        release,
        confirmed,
        echoAnchor: null,
        anchors: confirmed,
      });
      sweep();
      republish();
      return true;
    },
    carriedProofs: () => evidence.carriedProofs(),
    followCommands(commands) {
      evidence.followCommands(commands);
      const byId = new Map(
        commands.map((command) => [command.commandId, command]),
      );
      let changed = false;
      for (const [commandId, write] of [...held]) {
        const command = byId.get(commandId);
        if (command === undefined || write.committedSeq !== null) continue;
        const before = write.mutation;
        switch (command.state) {
          case "pending":
            if (command.delivery === "unknown-outcome") {
              write.unknownOutcome = true;
              land(commandId, write);
            } else if (write.unknownOutcome && write.mutation !== null) {
              // Retried: the write is unanswered again.
              write.unknownOutcome = false;
              write.timer?.cancel();
              write.timer = null;
              write.mutation = { ...write.mutation, landed: false };
            }
            break;
          case "committed":
            write.unknownOutcome = false;
            // A write with no baseline when it is answered draws nothing.
            if (write.mutation === null) {
              drop(commandId);
              changed = true;
            } else {
              land(commandId, write);
            }
            break;
          case "rejected":
          case "abandoned":
          case "superseded":
            drop(commandId);
            changed = true;
            break;
        }
        if (write.mutation !== before) changed = true;
      }
      if (changed) {
        sweep();
        republish();
      }
    },
    standing: (commandId, intent, lane, fieldValues) =>
      evidence.standing(commandId, intent, lane, fieldValues),
    handedOff: (commandId, attempt, intent, lane) => {
      evidence.handedOff(commandId, attempt, intent, lane);
    },
    failed: (commandId, mayRun) => evidence.failed(commandId, mayRun),
    applied: (commandId, attempt) => evidence.applied(commandId, attempt),
    noteCommitted(commandId, intent, authorityEpoch, committedSeq) {
      if (disposed || authorityEpoch !== pagedAuthority) return;
      if (intent.kind === "create-artifact") {
        const { artifactId, parentId, title } = intent;
        const receipt = { parentId, title, committedSeq };
        if (!createIsCovered(artifactId, receipt))
          creates.set(artifactId, receipt);
      } else if (intent.kind === "delete-artifact") {
        const id = intent.artifactId;
        const existing = deletes.get(id);
        const receipt = {
          committedSeq: Math.max(
            existing?.committedSeq ?? committedSeq,
            committedSeq,
          ),
          parentId:
            existing === undefined
              ? (effectiveParents().get(id) ?? null)
              : existing.parentId,
          relativePath:
            existing === undefined
              ? countRow(id)?.relativePath
              : existing.relativePath,
        };
        creates.delete(id);
        deletes.set(id, receipt);
        if (deleteIsCovered(id, receipt, hiddenDeletes())) deletes.delete(id);
      } else if (isLaneWriteIntent(intent)) {
        noteMetadataReceipt(commandId, intent, authorityEpoch, committedSeq);
        const write = held.get(commandId);
        if (write !== undefined && writeIsCovered(write, committedSeq))
          releasePublished(commandId, write);
        else sweep();
      }
      republish();
    },
    notePublication(authorityEpoch, sequence) {
      if (disposed || authorityEpoch !== pagedAuthority) return;
      publishedSequence = Math.max(publishedSequence ?? sequence, sequence);
      for (const [id, write] of held)
        if (
          write.committedSeq !== null &&
          writeIsCovered(write, write.committedSeq)
        )
          releasePublished(id, write);
      for (const [id, receipt] of creates)
        if (createIsCovered(id, receipt)) creates.delete(id);
      const hidden = hiddenDeletes();
      for (const [id, receipt] of deletes)
        if (deleteIsCovered(id, receipt, hidden)) deletes.delete(id);
      republish();
    },
    usePagedAuthority(authorityEpoch) {
      publishedSequence = null;
      if (authorityEpoch === pagedAuthority) return;
      pagedAuthority = authorityEpoch;
      for (const [id, write] of held) if (write.committedSeq !== null) drop(id);
      deletes.clear();
      creates.clear();
      republish();
    },
    writes: () => published,
    recordModeChanged: () => evidence.flush(),
    dispose() {
      disposed = true;
      unsubscribe();
      evidence.dispose();
      for (const commandId of [...held.keys()]) drop(commandId);
      deletes.clear();
      creates.clear();
      publishedSequence = null;
      published = NO_INDEX_WRITES;
    },
  };
}
