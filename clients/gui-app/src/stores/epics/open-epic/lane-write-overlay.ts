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
 *   still draws the acknowledged value, until the pin moves off it;
 * - all answered, it is dropped at once 30 s after its last-stamped write
 *   lands, never while a write in it is unanswered.
 * A write made from a row at a peer's value for the chain's earlier writes on
 * that artifact drops them, and is judged from its own baseline. A write
 * carried unsent from a replaced pool session draws from the baseline it was
 * made on, under the authority this session bound it to, and from each value
 * its proof confirms an earlier write committed, drawn as that write landed;
 * a pin informs only what is drawn, never whether it may go out. A command
 * the queue refuses, abandons or supersedes drops its own write, and a
 * dropped write never returns.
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
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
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
  sameLaneIdentity,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteBaseline,
  type LaneWriteIntent,
} from "./runtime/epic-write-command";

/**
 * How long an answered write may keep drawing while the pin has not echoed
 * it: the projection overlay's bound (`LANDED_MUTATION_TTL_MS`), past which a
 * pin at the baseline is more plausibly a peer's write back than a stale one.
 */
const LANDED_LANE_WRITE_TTL_MS = 30_000;

type LaneMutation = PendingRename | PendingArtifactStatus | PendingReparent;

/** One artifact's drawn moves, in stamp order. */
interface ArtifactMoves {
  readonly identity: LaneArtifactIdentity;
  readonly mutations: PendingReparent[];
  /** See `LaneWrite.confirmed`. */
  readonly confirmed: PendingMetadataValue[];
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
  /** Whether the queue's outcome is unknown, drawn as answered meanwhile. */
  unknownOutcome: boolean;
  timer: RuntimeTimer | null;
  readonly release: () => void;
  /**
   * For a write carried here, its proof's `confirmedTargets`, each as a write
   * of its field from its baseline that landed: values its field may show
   * from writes committed before it, never a peer's. Readers draw them just
   * ahead of it, so a row showing one still draws the write.
   */
  readonly anchors: readonly LaneMutation[];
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

export interface LaneWriteOverlay {
  /**
   * Holds the pins the write names and takes its baseline, now. `null`
   * refuses it: the display already shows its value, or it is a move whose
   * destination path raw rows do not show.
   */
  begin(intent: LaneWriteIntent): LaneWriteStart | null;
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
  /** See `LaneWriteEvidence.dispatch`. */
  dispatch(
    commandId: string,
    attempt: number,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): boolean;
  /** See `LaneWriteEvidence.applied`. */
  applied(commandId: string, attempt: number): LaneReplySighting | null;
  /** What readers draw; the same reference while nothing drawn changes. */
  writes(): IndexWrites;
  /** The record mode moved: evidence is sent again under the new one. */
  recordModeChanged(): void;
  dispose(): void;
}

export interface LaneWriteOverlaySources {
  readonly records: ArtifactRecordPort;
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
 * `mutation`'s write as one that landed at `value`, under `requestId`.
 * `null` where `value` cannot be the field's.
 */
function landedAt(
  mutation: LaneMutation,
  requestId: string,
  value: PendingMetadataValue,
): LaneMutation | null {
  switch (mutation.kind) {
    case "rename":
      return typeof value === "string"
        ? { ...mutation, requestId, title: value, landed: true }
        : null;
    case "status":
      return typeof value === "number"
        ? { ...mutation, requestId, status: value, landed: true }
        : null;
    case "reparent":
      return value === null || typeof value === "string"
        ? { ...mutation, requestId, parentId: value, landed: true }
        : null;
  }
}

/**
 * What `value`, as a row shows it, is to the writes of one chain: a peer's
 * (off every anchor, no unanswered write's own target, since the host can
 * apply a write before its answer arrives, and none of the chain's
 * `confirmed` values), their echo, or neither.
 */
function judgeValue(
  chain: {
    readonly mutations: readonly LaneMutation[];
    readonly confirmed: readonly PendingMetadataValue[];
  },
  kind: LaneMutation["kind"],
  nodeId: string,
  value: PendingMetadataValue,
): "peer" | "echo" | null {
  const { mutations, confirmed } = chain;
  const resolved = resolvePendingField(
    new Map(mutations.map((mutation) => [mutation.requestId, mutation])),
    kind,
    nodeId,
    value,
  );
  if (resolved.deadReason === "echo") return "echo";
  const ownUnanswered = mutations.some(
    (mutation) => !mutation.landed && mutationTarget(mutation) === value,
  );
  return resolved.deadReason === "superseded" &&
    !ownUnanswered &&
    !confirmed.includes(value)
    ? "peer"
    : null;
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
  /** Chains whose settled value the pin has shown, by chain key. */
  const echoed = new Map<string, PendingMetadataValue>();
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
    if (chainOf(key).length === 0) echoed.delete(key);
  }

  function dropChain(key: string): void {
    for (const [commandId] of chainOf(key)) drop(commandId);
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
        chain.some(([, other]) => other.mutation?.landed !== true)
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
      if (isDeleted(write.intent.artifactId)) {
        drop(commandId);
        changed = true;
        continue;
      }
      const pinned = records.pinnedRow(write.intent.artifactId);
      if (pinned === null) continue;
      // A late baseline comes only from the artifact the write was made on;
      // the chain's judgement drops it for another one.
      const identity = identityOf(pinned.artifact);
      if (
        write.identity !== null &&
        !sameLaneIdentity(write.identity, identity)
      )
        continue;
      write.identity = identity;
      write.mutation = laneMutation(
        commandId,
        write.intent,
        fieldOf(mutationKindOf(write.intent), pinned.artifact),
      );
      if (write.unknownOutcome) land(commandId, write);
      changed = true;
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
  function dropReplaced(key: string, pinned: EpicIndexPinnedRow): boolean {
    const identity = identityOf(pinned.artifact);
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
      write.mutation !== null &&
      write.identity !== null &&
      sameLaneIdentity(write.identity, baseline.identity)
        ? [{ commandId, mutation: write.mutation, anchors: write.anchors }]
        : [],
    );
    const verdict = judgeValue(
      {
        mutations: drawn.map(({ mutation }) => mutation),
        confirmed: drawn.flatMap(({ anchors }) => anchors.map(mutationTarget)),
      },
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
    const first = chainOf(key).at(0)?.[1];
    if (
      first === undefined ||
      first.authorityEpoch !== records.authorityEpoch()
    ) {
      return false;
    }
    const { artifactId } = first.intent;
    if (isDeleted(artifactId)) {
      dropChain(key);
      return true;
    }
    const pinned = records.pinnedRow(artifactId);
    if (pinned === null) return false;
    const replaced = dropReplaced(key, pinned);
    const chain = chainOf(key);
    const kind = mutationKindOf(first.intent);
    const value = fieldOf(kind, pinned.artifact);
    const mutations = chain.flatMap(([, write]) =>
      write.mutation === null ? [] : [write.mutation],
    );
    if (mutations.length === 0) return replaced;
    const confirmed = chain.flatMap(([, write]) =>
      write.anchors.map(mutationTarget),
    );
    const verdict = judgeValue(
      { mutations, confirmed },
      kind,
      artifactId,
      value,
    );
    const settledEcho = echoed.get(key);
    const answered = mutations.every((mutation) => mutation.landed);
    if (
      verdict === "peer" ||
      (answered && settledEcho !== undefined && settledEcho !== value)
    ) {
      dropChain(key);
      return true;
    }
    if (verdict === "echo") echoed.set(key, value);
    return replaced;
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

  /**
   * The drawn moves of each artifact, apart from another's under its id,
   * under the authority the pins answer for.
   */
  function drawnMoves(): readonly ArtifactMoves[] {
    const moves = new Map<string, ArtifactMoves>();
    const current = records.authorityEpoch();
    for (const {
      intent,
      authorityEpoch,
      identity,
      mutation,
      anchors,
    } of held.values()) {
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
        mutations: [],
        confirmed: [],
      };
      group.mutations.push(mutation);
      group.confirmed.push(...anchors.map(mutationTarget));
      moves.set(key, group);
    }
    return [...moves.values()];
  }

  /**
   * How far each parent's `childCount` moves for the moves no source shows
   * yet, answered or not, of each artifact the id still holds: from the
   * parent its row shows (the pin's, else while the pin is silent a current
   * level's, else its first move's baseline) to its last move's target, until
   * the pin or a current level shows that artifact there. Once that row shows
   * another artifact under the id, the moves made on the one it replaced
   * count nowhere, and once it shows a peer's parent, as readers then draw
   * it, neither do its own.
   */
  function childDeltas(): Map<string, number> {
    const deltas = new Map<string, number>();
    const add = (id: string | null, by: number): void => {
      if (id !== null) deltas.set(id, (deltas.get(id) ?? 0) + by);
    };
    for (const { identity, mutations, confirmed } of drawnMoves()) {
      const first = mutations.at(0);
      const last = mutations.at(-1);
      if (first === undefined || last === undefined) continue;
      const holder =
        records.pinnedRow(first.nodeId)?.artifact ??
        records.listedArtifact(first.nodeId);
      if (holder !== null && !sameLaneIdentity(identityOf(holder), identity)) {
        continue;
      }
      const shown = holder === null ? first.baseline : holder.parentId;
      if (
        judgeValue(
          { mutations, confirmed },
          "reparent",
          first.nodeId,
          shown,
        ) === "peer" ||
        shown === last.parentId ||
        records.listedUnder(first.nodeId, last.parentId, identity)
      ) {
        continue;
      }
      add(shown, -1);
      add(last.parentId, 1);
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

  function republish(): void {
    if (disposed) return;
    const overlay = new Map<string, LaneMutation>();
    const identities = new Map<string, LaneArtifactIdentity>();
    const pinnedRows = new Map<string, EpicIndexPinnedRow>();
    const current = records.authorityEpoch();
    for (const [commandId, write] of held) {
      // Drawn from its baseline on, which names its artifact, and only under
      // the authority it was made under.
      if (
        write.mutation === null ||
        write.identity === null ||
        write.authorityEpoch !== current
      ) {
        continue;
      }
      for (const anchor of write.anchors) {
        overlay.set(anchor.requestId, anchor);
        identities.set(anchor.requestId, write.identity);
      }
      overlay.set(commandId, write.mutation);
      identities.set(commandId, write.identity);
      if (write.intent.kind !== "reparent-artifact") continue;
      const pinned = records.pinnedRow(write.intent.artifactId);
      if (pinned !== null) pinnedRows.set(write.intent.artifactId, pinned);
    }
    const deltas = childDeltas();
    if (
      sameEntries(overlay, published.overlay) &&
      sameEntries(identities, published.identities) &&
      sameEntries(pinnedRows, published.pinnedRows) &&
      sameEntries(deltas, published.childDeltas)
    ) {
      return;
    }
    published =
      overlay.size === 0
        ? NO_INDEX_WRITES
        : { overlay, identities, pinnedRows, childDeltas: deltas };
    sources.publish(published);
  }

  return {
    begin(intent) {
      if (disposed) return null;
      const from =
        records.pinnedRow(intent.artifactId)?.artifact ??
        records.listedArtifact(intent.artifactId);
      if (drawnValue(intent, from) === targetOf(intent)) return null;
      const baseline: LaneWriteBaseline | null =
        from === null
          ? null
          : {
              identity: identityOf(from),
              value: fieldOf(mutationKindOf(intent), from),
            };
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
          echoed.delete(chainKeyOf(intent, authorityEpoch));
          if (baseline !== null) {
            retireContradicted(intent, baseline, authorityEpoch);
          }
          held.set(commandId, {
            intent,
            authorityEpoch,
            identity: gathered.identity,
            mutation:
              baseline === null
                ? null
                : laneMutation(commandId, intent, baseline.value),
            unknownOutcome: false,
            timer: null,
            release,
            anchors: [],
          });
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
      const mutation = laneMutation(commandId, intent, lane.baseline.value);
      held.set(commandId, {
        intent,
        authorityEpoch,
        identity: lane.identity,
        mutation,
        unknownOutcome: false,
        timer: null,
        release,
        anchors:
          mutation === null
            ? []
            : confirmed.flatMap((value, index) => {
                const anchor = landedAt(
                  mutation,
                  `${commandId}:confirmed:${index}`,
                  value,
                );
                return anchor === null ? [] : [anchor];
              }),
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
        if (command === undefined) continue;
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
    dispatch: (commandId, attempt, intent, lane) =>
      evidence.dispatch(commandId, attempt, intent, lane),
    applied: (commandId, attempt) => evidence.applied(commandId, attempt),
    writes: () => published,
    recordModeChanged: () => evidence.flush(),
    dispose() {
      disposed = true;
      unsubscribe();
      evidence.dispose();
      for (const commandId of [...held.keys()]) drop(commandId);
      published = NO_INDEX_WRITES;
    },
  };
}
