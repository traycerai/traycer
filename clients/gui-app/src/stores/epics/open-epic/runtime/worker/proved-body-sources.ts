import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";

/** One document that an outgoing session served. */
export interface BodySource {
  /** The outgoing session, told apart by identity. */
  readonly source: object;
  readonly artifactId: string;
  readonly sourceDocGuid: string;
}

/** The same, and the document of the new session that replaces it. */
export interface BodySuccession extends BodySource {
  readonly successorDocGuid: string;
}

/**
 * What the new session's document is taken to hold of the old one:
 * - `confirmed`: what its server confirmed, which a capture names as its base;
 * - `credited`: that, and the batches found there that it never answered;
 * - `before-own-edits`: not even this window's edits that it confirmed, which
 *   are placed again.
 *
 * The last two were seen in one copy and say nothing of another one: the edits
 * between `before` and `update` are there, or they are missing.
 */
export type ProvedBodyBase =
  | { readonly kind: "confirmed" }
  | {
      readonly kind: "credited" | "before-own-edits";
      readonly before: Uint8Array;
      readonly update: Uint8Array;
    };

interface ProvedSource {
  readonly placement: ProvedBodyPlacement;
  readonly base: ProvedBodyBase;
}

interface PlacedEdits {
  /** The source's whole state, with every edit placed so far. */
  readonly localUpdate: Uint8Array;
  /** What was written to the successor's document for them, if anything. */
  readonly update: Uint8Array | null;
  /** The generation of the successor's copy they were written to. */
  readonly generation: number | undefined;
}

interface SourceRecord {
  /** By successor document: how an edit of this source is placed on it. */
  readonly proved: Map<string, ProvedSource>;
  readonly placed: Map<string, PlacedEdits>;
  /** The source's state whose edits a later server has confirmed. */
  settledUpdate: Uint8Array | null;
}

/** By source, then by artifact and by the source's document. */
const records = new WeakMap<object, Map<string, Map<string, SourceRecord>>>();

function recordOf({
  source,
  artifactId,
  sourceDocGuid,
}: BodySource): SourceRecord {
  const byArtifact =
    records.get(source) ?? new Map<string, Map<string, SourceRecord>>();
  records.set(source, byArtifact);
  const byDocument =
    byArtifact.get(artifactId) ?? new Map<string, SourceRecord>();
  byArtifact.set(artifactId, byDocument);
  const record = byDocument.get(sourceDocGuid) ?? {
    proved: new Map(),
    placed: new Map(),
    settledUpdate: null,
  };
  byDocument.set(sourceDocGuid, record);
  return record;
}

/**
 * Records that the successor's document holds everything the source's server
 * confirmed. True of every later copy of that document too, and the source's
 * lane is gone, so its server confirms nothing more to this window. Kept
 * because a later copy cannot always show it: with no position the proof is
 * the same text, and the next word typed there ends that.
 */
export function noteProvedBodySource(
  succession: BodySuccession,
  source: ProvedSource,
): void {
  const { proved } = recordOf(succession);
  const known = proved.get(succession.successorDocGuid);
  // "by-word" is the stronger proof, so it is never taken back.
  if (
    known === undefined ||
    (known.placement === "by-block" && source.placement === "by-word")
  )
    proved.set(succession.successorDocGuid, source);
}

export function provedBodySource(
  succession: BodySuccession,
): ProvedSource | null {
  return recordOf(succession).proved.get(succession.successorDocGuid) ?? null;
}

/** The copy of the successor's document that an attempt places on. */
interface SuccessorCopy extends Omit<BodySuccession, "sourceDocGuid"> {
  readonly generation: number | undefined;
}

interface SeenInCopy {
  readonly record: SourceRecord;
  readonly base: Exclude<ProvedBodyBase, { kind: "confirmed" }>;
  readonly here: PlacedEdits | undefined;
}

/** What was seen in an earlier copy, or in this one with nothing written yet. */
function seenBefore({
  source,
  artifactId,
  successorDocGuid,
  generation,
}: SuccessorCopy): readonly SeenInCopy[] {
  const byDocument = records.get(source)?.get(artifactId);
  return [...(byDocument?.values() ?? [])].flatMap((record) => {
    const base = record.proved.get(successorDocGuid)?.base;
    const here = record.placed.get(successorDocGuid);
    return base === undefined ||
      base.kind === "confirmed" ||
      (here !== undefined && here.generation === generation)
      ? []
      : [{ record, base, here }];
  });
}

/** Whether edits were written on what another copy of the document showed. */
export function placedOnOlderCopy(copy: SuccessorCopy): boolean {
  return seenBefore(copy).some(({ here }) => here !== undefined);
}

/**
 * Forgets what was seen in another copy of the document, so that this one is
 * judged from the start. What was written on it is kept where this copy shows
 * all of it, which is then not written again, or still shows what it was
 * written on. True where anything is not as it was.
 */
export function reviewSeenCopies(
  copy: SuccessorCopy,
  isShown: (before: Uint8Array, after: Uint8Array) => boolean,
): boolean {
  const { successorDocGuid, generation } = copy;
  let changed = false;
  for (const { record, base, here } of seenBefore(copy)) {
    if (here !== undefined && isShown(base.before, here.localUpdate)) {
      record.placed.set(successorDocGuid, {
        ...here,
        generation,
        update: null,
      });
      changed = true;
    } else if (
      here !== undefined &&
      isShown(base.before, base.update) === (base.kind === "credited")
    ) {
      record.placed.set(successorDocGuid, { ...here, generation });
    } else {
      record.placed.delete(successorDocGuid);
      record.proved.delete(successorDocGuid);
      changed = true;
    }
  }
  return changed;
}

/** Records edits of a source as written to the successor's document. */
export function notePlacedBodyEdits(
  succession: BodySuccession,
  placed: PlacedEdits,
): void {
  recordOf(succession).placed.set(succession.successorDocGuid, placed);
}

/** Records that a later server confirmed every edit in `localUpdate`. */
export function noteSettledBodyEdits(
  source: BodySource,
  localUpdate: Uint8Array,
): void {
  const record = recordOf(source);
  record.settledUpdate =
    record.settledUpdate === null
      ? localUpdate
      : Y.mergeUpdates([record.settledUpdate, localUpdate]);
}

/**
 * The part of a capture that is still to be placed. Captures of one source
 * overlap: one taken after more typing states all of its unconfirmed work at
 * once, and an edit of its own can be captured after a whole that held it. What
 * was placed before, or found there, goes into both sides, and `written` is
 * what was written for it, which the server may not have taken yet.
 */
export function readUnplacedBodyEdits(
  succession: BodySuccession,
  capture: ArtifactBodyReplaySource,
): {
  readonly source: ArtifactBodyReplaySource;
  readonly written: Uint8Array | null;
} {
  const { placed, settledUpdate, proved } = recordOf(succession);
  const here = placed.get(succession.successorDocGuid);
  const base = proved.get(succession.successorDocGuid)?.base;
  const handled = [
    here?.localUpdate ?? settledUpdate,
    base?.kind === "credited" ? base.update : null,
  ].filter((update) => update !== null);
  return {
    source: {
      ...capture,
      baseUpdate: mergeInto(capture.baseUpdate, handled),
      localUpdate: mergeInto(capture.localUpdate, handled),
    },
    written: here?.update ?? null,
  };
}

function mergeInto(
  update: Uint8Array,
  handled: readonly Uint8Array[],
): Uint8Array {
  return handled.length === 0 ? update : Y.mergeUpdates([update, ...handled]);
}
