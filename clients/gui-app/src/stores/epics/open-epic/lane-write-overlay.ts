/**
 * This device's renames, status changes and moves on a task whose artifact
 * rows come from the index lane, kept as metadata overlay chains for the
 * readers to draw (`index-write-overlay.ts`), and the row pins those writes
 * name, forwarded raw to the write queue as the evidence it settles them on.
 * Display only otherwise: a selection, an export and every authority check
 * read the lane's own rows and pins.
 *
 * Each write holds its artifact's row pin from the moment it goes to the
 * queue until it is dropped. Its baseline is the value the pin answers live
 * then, else the value a current range of a held level lists, and travels in
 * the write's intent. A write with no baseline then takes the pin's first
 * live answer from the same authority for drawing, while it is unanswered;
 * one answered first draws nothing.
 *
 * A chain (one field of one artifact) is drawn while the pin allows it:
 * - a peer's value, the artifact deleted, or another artifact under its id
 *   drops it at once; the target of a write still unanswered is never a
 *   peer's value, and an id the lane does not know decides nothing;
 * - the pin echoing it keeps it, so a level row the lane has not read again
 *   still draws the acknowledged value, until the pin moves off it;
 * - all answered, it is dropped at once 30 s after its last-stamped write
 *   lands, never while a write in it is unanswered.
 * A command the queue refuses, abandons or supersedes drops its own write, and
 * a dropped write never returns.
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
  LanePinObservation,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  NO_INDEX_WRITES,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import type { ArtifactRecordPort } from "./artifact-record";
import {
  mutationTarget,
  resolvePendingField,
  type PendingArtifactStatus,
  type PendingMetadataValue,
  type PendingRename,
  type PendingReparent,
} from "./pending-metadata-overlay";
import type {
  EpicWriteCommandIntent,
  LaneWriteBaseline,
} from "./runtime/epic-write-command";

/**
 * How long an answered write may keep drawing while the pin has not echoed
 * it: the projection overlay's bound (`LANDED_MUTATION_TTL_MS`), past which a
 * pin at the baseline is more plausibly a peer's write back than a stale one.
 */
const LANDED_LANE_WRITE_TTL_MS = 30_000;

/** The writes this overlay draws. */
export type LaneWriteIntent = Extract<
  EpicWriteCommandIntent,
  {
    readonly kind:
      | "rename-artifact"
      | "update-artifact-status"
      | "reparent-artifact";
  }
>;

type LaneMutation = PendingRename | PendingArtifactStatus | PendingReparent;

interface LaneWrite {
  readonly intent: LaneWriteIntent;
  /** The authority a baseline taken later must come from. */
  readonly authorityEpoch: string | null;
  /** The artifact the write was made against, `null` until a row says. */
  identity: LaneArtifactIdentity | null;
  /** `null` while the baseline waits on the pin's first live answer. */
  mutation: LaneMutation | null;
  /** Whether the queue's outcome is unknown, drawn as answered meanwhile. */
  unknownOutcome: boolean;
  timer: RuntimeTimer | null;
  readonly release: () => void;
}

/** A write on its way to the queue, before the queue names it. */
export interface LaneWriteStart {
  /** The written field's value when the write began, for its intent. */
  readonly baseline: LaneWriteBaseline | null;
  /** The queue took it as `commandId`. */
  stamp(commandId: string): void;
  /** The queue refused it. */
  cancel(): void;
}

export interface LaneWriteOverlay {
  /** Holds the written artifact's pin and takes its baseline, now. */
  begin(intent: LaneWriteIntent): LaneWriteStart;
  /** Follows the queue's records of the writes this overlay holds. */
  followCommands(
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void;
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
  /** Called with the pin answers that changed for the written artifacts. */
  readonly observe: (evidence: LanePinEvidence) => void;
}

export function isLaneWriteIntent(
  intent: EpicWriteCommandIntent,
): intent is LaneWriteIntent {
  return (
    intent.kind === "rename-artifact" ||
    intent.kind === "update-artifact-status" ||
    intent.kind === "reparent-artifact"
  );
}

function statusOf(artifact: EpicIndexArtifact): number | null {
  return artifact.kind === "ticket" || artifact.kind === "story"
    ? artifact.status
    : null;
}

function identityOf(artifact: EpicIndexArtifact): LaneArtifactIdentity {
  return { kind: artifact.kind, createdAt: artifact.createdAt };
}

function sameIdentity(
  a: LaneArtifactIdentity,
  b: LaneArtifactIdentity,
): boolean {
  return a.kind === b.kind && a.createdAt === b.createdAt;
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

function chainKeyOf(intent: LaneWriteIntent): string {
  return JSON.stringify([mutationKindOf(intent), intent.artifactId]);
}

function sameAnswer(
  a: LanePinObservation["answer"],
  b: LanePinObservation["answer"],
): boolean {
  if (a.state === "live" && b.state === "live") {
    return (
      sameIdentity(a.identity, b.identity) &&
      a.title === b.title &&
      a.status === b.status &&
      a.parentId === b.parentId
    );
  }
  return a.state === b.state;
}

export function createLaneWriteOverlay(
  sources: LaneWriteOverlaySources,
): LaneWriteOverlay {
  const { records, scheduler } = sources;
  /** In stamp order, which the chain rule reads. */
  const held = new Map<string, LaneWrite>();
  /** Chains whose settled value the pin has shown, by chain key. */
  const echoed = new Map<string, PendingMetadataValue>();
  /** The answers last sent as evidence, and the authority they came from. */
  let observed: {
    readonly authorityEpoch: string;
    readonly cycle: number;
    readonly answers: Map<string, LanePinObservation["answer"]>;
  } | null = null;
  let published: IndexWrites = NO_INDEX_WRITES;
  let disposed = false;
  const unsubscribe = records.subscribe(() => {
    // Evidence first: what drops a chain here, a deletion included, is what
    // the queue settles on, and the drop releases the pin that heard it.
    observePins();
    sweep();
    // A moved artifact's pin or listing can change what is drawn with no
    // chain changing.
    republish();
  });

  function chainOf(key: string): [string, LaneWrite][] {
    return [...held].filter(([, write]) => chainKeyOf(write.intent) === key);
  }

  function drop(commandId: string): void {
    const write = held.get(commandId);
    if (write === undefined) return;
    held.delete(commandId);
    write.timer?.cancel();
    write.release();
    if (chainOf(chainKeyOf(write.intent)).length === 0) {
      echoed.delete(chainKeyOf(write.intent));
    }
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
      const key = chainKeyOf(write.intent);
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
      if (write.mutation !== null) continue;
      if (isDeleted(write.intent.artifactId)) {
        drop(commandId);
        changed = true;
        continue;
      }
      const pinned = records.pinnedRow(write.intent.artifactId);
      if (pinned === null || records.authorityEpoch() !== write.authorityEpoch)
        continue;
      write.identity = identityOf(pinned.artifact);
      write.mutation = laneMutation(
        commandId,
        write.intent,
        fieldOf(mutationKindOf(write.intent), pinned.artifact),
      );
      if (write.unknownOutcome) land(commandId, write);
      changed = true;
    }
    const keys = new Set(
      [...held.values()].map((write) => chainKeyOf(write.intent)),
    );
    for (const key of keys) {
      if (judgeChain(key)) changed = true;
    }
    return changed;
  }

  /** `true` when the chain was dropped. */
  function judgeChain(key: string): boolean {
    const chain = chainOf(key);
    const first = chain.at(0)?.[1];
    if (first === undefined) return false;
    const { artifactId } = first.intent;
    const pinned = records.pinnedRow(artifactId);
    const replaced =
      pinned !== null &&
      chain.some(
        ([, write]) =>
          write.identity !== null &&
          !sameIdentity(write.identity, identityOf(pinned.artifact)),
      );
    if (isDeleted(artifactId) || replaced) {
      dropChain(key);
      return true;
    }
    if (pinned === null) return false;
    const kind = mutationKindOf(first.intent);
    const value = fieldOf(kind, pinned.artifact);
    const mutations = chain.flatMap(([, write]) =>
      write.mutation === null ? [] : [write.mutation],
    );
    if (mutations.length === 0) return false;
    const resolved = resolvePendingField(
      new Map(mutations.map((mutation) => [mutation.requestId, mutation])),
      kind,
      artifactId,
      value,
    );
    // The host can apply a write before its answer arrives.
    const ownUnanswered = mutations.some(
      (mutation) => !mutation.landed && mutationTarget(mutation) === value,
    );
    const settledEcho = echoed.get(key);
    const answered = mutations.every((mutation) => mutation.landed);
    if (
      (resolved.deadReason === "superseded" && !ownUnanswered) ||
      (answered && settledEcho !== undefined && settledEcho !== value)
    ) {
      dropChain(key);
      return true;
    }
    if (resolved.deadReason === "echo") echoed.set(key, value);
    return false;
  }

  function observationOf(artifactId: string): LanePinObservation["answer"] {
    const record = records.read(artifactId);
    if (record?.state === "deleted") return { state: "deleted" };
    if (record?.state === "unknown") return { state: "unknownId" };
    const pinned = records.pinnedRow(artifactId);
    if (pinned === null) return { state: "unanswered" };
    const { artifact } = pinned;
    return {
      state: "live",
      identity: identityOf(artifact),
      title: artifact.title,
      status: statusOf(artifact),
      parentId: artifact.parentId,
    };
  }

  /**
   * Sends the answers that moved since the last evidence, under the current
   * record mode, and only while the pins answer for that mode's authority.
   */
  function observePins(): void {
    if (disposed) return;
    const scope = sources.scope();
    if (scope === null || records.authorityEpoch() !== scope.authorityEpoch) {
      return;
    }
    const { authorityEpoch, cycle } = scope;
    if (
      observed?.authorityEpoch !== authorityEpoch ||
      observed.cycle !== cycle
    ) {
      observed = { authorityEpoch, cycle, answers: new Map() };
    }
    const artifactIds = new Set(
      [...held.values()].map((write) => write.intent.artifactId),
    );
    for (const artifactId of [...observed.answers.keys()]) {
      if (!artifactIds.has(artifactId)) observed.answers.delete(artifactId);
    }
    const pins: LanePinObservation[] = [];
    for (const artifactId of artifactIds) {
      const answer = observationOf(artifactId);
      const previous = observed.answers.get(artifactId);
      if (previous !== undefined && sameAnswer(previous, answer)) continue;
      observed.answers.set(artifactId, answer);
      pins.push({ artifactId, answer });
    }
    if (pins.length > 0) sources.observe({ authorityEpoch, cycle, pins });
  }

  /**
   * How far each parent's `childCount` moves for the moves no source shows
   * yet: unanswered, the moved artifact's pin at its old parent or silent,
   * and no current level listing it under its new parent.
   */
  function childDeltas(): Map<string, number> {
    const deltas = new Map<string, number>();
    const add = (id: string | null, by: number): void => {
      if (id !== null) deltas.set(id, (deltas.get(id) ?? 0) + by);
    };
    const keys = new Set(
      [...held.values()]
        .filter((write) => write.intent.kind === "reparent-artifact")
        .map((write) => chainKeyOf(write.intent)),
    );
    for (const key of keys) {
      const mutations = chainOf(key).flatMap(([, write]) =>
        write.mutation?.kind === "reparent" ? [write.mutation] : [],
      );
      const first = mutations.at(0);
      const last = mutations.at(-1);
      if (
        first === undefined ||
        last === undefined ||
        mutations.every((mutation) => mutation.landed) ||
        first.baseline === last.parentId
      ) {
        continue;
      }
      const pinned = records.pinnedRow(first.nodeId);
      if (
        (pinned !== null && pinned.artifact.parentId !== first.baseline) ||
        records.listedUnder(first.nodeId, last.parentId)
      ) {
        continue;
      }
      add(first.baseline, -1);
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
    const pinnedRows = new Map<string, EpicIndexPinnedRow>();
    for (const [commandId, write] of held) {
      if (write.mutation === null) continue;
      overlay.set(commandId, write.mutation);
      if (write.intent.kind !== "reparent-artifact") continue;
      const pinned = records.pinnedRow(write.intent.artifactId);
      if (pinned !== null) pinnedRows.set(write.intent.artifactId, pinned);
    }
    const deltas = childDeltas();
    if (
      sameEntries(overlay, published.overlay) &&
      sameEntries(pinnedRows, published.pinnedRows) &&
      sameEntries(deltas, published.childDeltas)
    ) {
      return;
    }
    published =
      overlay.size === 0
        ? NO_INDEX_WRITES
        : { overlay, pinnedRows, childDeltas: deltas };
    sources.publish(published);
  }

  return {
    begin(intent) {
      const release = records.hold(intent.artifactId);
      const authorityEpoch = records.authorityEpoch();
      const from =
        records.pinnedRow(intent.artifactId)?.artifact ??
        records.listedArtifact(intent.artifactId);
      const baseline: LaneWriteBaseline | null =
        from === null
          ? null
          : {
              identity: identityOf(from),
              value: fieldOf(mutationKindOf(intent), from),
            };
      let settled = false;
      return {
        baseline,
        stamp(commandId) {
          if (settled) return;
          settled = true;
          if (disposed) {
            release();
            return;
          }
          echoed.delete(chainKeyOf(intent));
          // The queue forgets what it heard of the artifact when it admits a
          // write on it, so its current answer goes again.
          observed?.answers.delete(intent.artifactId);
          held.set(commandId, {
            intent,
            authorityEpoch,
            identity: baseline?.identity ?? null,
            mutation:
              baseline === null
                ? null
                : laneMutation(commandId, intent, baseline.value),
            unknownOutcome: false,
            timer: null,
            release,
          });
          observePins();
          sweep();
          republish();
        },
        cancel() {
          if (settled) return;
          settled = true;
          release();
        },
      };
    },
    followCommands(commands) {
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
        observePins();
        sweep();
        republish();
      }
    },
    writes: () => published,
    recordModeChanged: observePins,
    dispose() {
      disposed = true;
      unsubscribe();
      for (const commandId of [...held.keys()]) drop(commandId);
      published = NO_INDEX_WRITES;
    },
  };
}
