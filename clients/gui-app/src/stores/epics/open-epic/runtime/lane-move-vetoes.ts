/**
 * Each committed lane move's veto on paths through its artifact, kept by main
 * and the write queue alike and apart from the move's command: the queue
 * superseding the move, or the person dismissing it, does not lift it.
 *
 * A veto is taken once, as its move commits. It stands until an answer
 * heard after the move's mark shows the move (`shown`, which each side notes
 * from the same answers), 30 s after it was taken, or a later-issued move made
 * on the same artifact commits. Of an artifact's standing vetoes that apply to
 * a link, the latest issued decides: a shown one puts nothing ahead of the
 * rows. Issue order is the order the queue lists its commands in, numbered as
 * each side first sees them listed, never a clock, so a clock set back cannot
 * revive an older move.
 */
import type {
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { sameLaneIdentity, type LaneChainLink } from "./epic-write-command";

/** The queue's own bound for judging a committed chain. */
const MOVE_VETO_MS = 30_000;

export interface MoveVeto {
  readonly artifactId: string;
  /** The authority the move was admitted under, `null` where none was. */
  readonly authorityEpoch: string | null;
  /** The artifact the move was made on, `null` where none was known. */
  readonly identity: LaneArtifactIdentity | null;
  readonly parentId: string | null;
  /** Main's mark of the committed attempt, `null` where it marked none. */
  readonly observedThrough: number | null;
  /** Main's sighting at the reply showed the move's own artifact. */
  readonly ownAtReply: boolean;
  /** An answer heard after the mark has shown the move on its artifact. */
  shown: boolean;
}

export interface MoveVetoes {
  /**
   * The queue lists `commandIds`, in issue order: numbers those not seen
   * before, and forgets the ended vetoes and numbers of those it no longer
   * lists. Called on every list the queue publishes, before `take`.
   */
  follow(commandIds: readonly string[]): void;
  /** Whether the command's veto was taken and is still remembered. */
  has(commandId: string): boolean;
  /** Takes a committed move's veto, once. */
  take(commandId: string, veto: MoveVeto): void;
  /** The vetoes still standing. */
  standing(): readonly MoveVeto[];
  /** Whether the vetoes put `link`'s artifact under another parent. */
  conflicts(authorityEpoch: string, link: LaneChainLink): boolean;
  dispose(): void;
}

interface Kept {
  readonly commandId: string;
  readonly order: number;
  readonly veto: MoveVeto;
  readonly timer: RuntimeTimer;
}

/**
 * Whether `newer`, issued later and committed, retires `older`: on the same
 * authority, and made on the artifact `older` was made on, or `older` on none
 * known.
 */
function retires(newer: MoveVeto, older: MoveVeto): boolean {
  return (
    older.authorityEpoch === newer.authorityEpoch &&
    (older.identity === null ||
      (newer.identity !== null &&
        sameLaneIdentity(older.identity, newer.identity)))
  );
}

/**
 * Whether `veto` speaks for `identity`: made on it or on none known, or made
 * on another while main's sighting at its reply did not show its own.
 */
function speaksFor(veto: MoveVeto, identity: LaneArtifactIdentity): boolean {
  return (
    veto.identity === null ||
    sameLaneIdentity(veto.identity, identity) ||
    !veto.ownAtReply
  );
}

/**
 * `expired`, where given, is called once a veto has ended at its bound, and
 * only then: never from `take`, whatever a new veto retires.
 */
export function createMoveVetoes(
  scheduler: RuntimeScheduler,
  expired: (() => void) | null,
): MoveVetoes {
  /** Each listed command's place in issue order. */
  const orders = new Map<string, number>();
  let issued = 0;
  /** Every veto taken, standing or ended, while its command is listed. */
  const kept = new Map<string, Kept>();
  /** Each artifact's standing vetoes, in issue order. */
  const byArtifact = new Map<string, Kept[]>();

  function orderOf(commandId: string): number {
    const known = orders.get(commandId);
    if (known !== undefined) return known;
    issued += 1;
    orders.set(commandId, issued);
    return issued;
  }

  /** Kept while the queue lists the move, so it is not taken again. */
  function end(entry: Kept): void {
    entry.timer.cancel();
    const { artifactId } = entry.veto;
    const rest = (byArtifact.get(artifactId) ?? []).filter(
      (other) => other !== entry,
    );
    if (rest.length === 0) byArtifact.delete(artifactId);
    else byArtifact.set(artifactId, rest);
    if (!orders.has(entry.commandId)) kept.delete(entry.commandId);
  }

  function stands(entry: Kept): boolean {
    return (byArtifact.get(entry.veto.artifactId) ?? []).includes(entry);
  }

  return {
    follow(commandIds) {
      const listed = new Set(commandIds);
      for (const commandId of commandIds) orderOf(commandId);
      for (const commandId of [...orders.keys()]) {
        if (listed.has(commandId)) continue;
        orders.delete(commandId);
        const entry = kept.get(commandId);
        if (entry !== undefined && !stands(entry)) kept.delete(commandId);
      }
    },
    has: (commandId) => kept.has(commandId),
    take(commandId, veto) {
      if (kept.has(commandId)) return;
      const entry: Kept = {
        commandId,
        order: orderOf(commandId),
        veto,
        timer: scheduler.schedule(MOVE_VETO_MS, () => {
          end(entry);
          if (expired !== null) expired();
        }),
      };
      kept.set(commandId, entry);
      const standing = byArtifact.get(veto.artifactId) ?? [];
      const at = standing.findIndex((other) => other.order > entry.order);
      const later = at < 0 ? [] : standing.slice(at);
      const earlier = at < 0 ? standing : standing.slice(0, at);
      // A later-issued move committed first: this one stands behind it.
      if (later.some((other) => retires(other.veto, veto))) {
        end(entry);
        return;
      }
      const behind = earlier.filter((other) => retires(veto, other.veto));
      for (const other of behind) end(other);
      byArtifact.set(veto.artifactId, [
        ...earlier.filter((other) => !behind.includes(other)),
        entry,
        ...later,
      ]);
    },
    standing: () =>
      [...byArtifact.values()].flatMap((entries) =>
        entries.map(({ veto }) => veto),
      ),
    conflicts(authorityEpoch, link) {
      let parentId: string | null | undefined = undefined;
      for (const { veto } of byArtifact.get(link.artifactId) ?? []) {
        if (
          veto.authorityEpoch === authorityEpoch &&
          speaksFor(veto, link.identity)
        ) {
          parentId = veto.shown ? undefined : veto.parentId;
        }
      }
      return parentId !== undefined && parentId !== link.parentId;
    },
    dispose() {
      for (const { timer } of kept.values()) timer.cancel();
      kept.clear();
      byArtifact.clear();
      orders.clear();
    },
  };
}
