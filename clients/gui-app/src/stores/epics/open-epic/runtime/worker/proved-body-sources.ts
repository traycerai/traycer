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

interface PlacedEdits {
  /** The source's whole state, with every edit placed so far. */
  readonly localUpdate: Uint8Array;
  /** What was written to the successor's document for them, if anything. */
  readonly update: Uint8Array | null;
  /** The first placement was made while the outgoing batch was unanswered. */
  readonly unanswered: boolean;
}

interface SourceRecord {
  /** By successor document: how an edit of this source is placed on it. */
  readonly proved: Map<string, ProvedBodyPlacement>;
  readonly placed: Map<string, PlacedEdits>;
  /** The source's state whose edits a later server has confirmed. */
  settledUpdate: Uint8Array | null;
}

const records = new WeakMap<object, Map<string, SourceRecord>>();

function recordOf({
  source,
  artifactId,
  sourceDocGuid,
}: BodySource): SourceRecord {
  const bySource = records.get(source) ?? new Map<string, SourceRecord>();
  records.set(source, bySource);
  const key = JSON.stringify([artifactId, sourceDocGuid]);
  const record = bySource.get(key) ?? {
    proved: new Map(),
    placed: new Map(),
    settledUpdate: null,
  };
  bySource.set(key, record);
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
  placement: ProvedBodyPlacement,
): void {
  const { proved } = recordOf(succession);
  // "by-word" is the stronger proof, so it is never taken back.
  if (proved.get(succession.successorDocGuid) !== "by-word")
    proved.set(succession.successorDocGuid, placement);
}

export function provedBodyPlacement(
  succession: BodySuccession,
): ProvedBodyPlacement | null {
  return recordOf(succession).proved.get(succession.successorDocGuid) ?? null;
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
 * was placed before goes into both sides, and `written` is what was written
 * for it, which the server may not have taken yet.
 */
export function readUnplacedBodyEdits(
  succession: BodySuccession,
  capture: ArtifactBodyReplaySource,
  includeSettled: boolean,
): {
  readonly source: ArtifactBodyReplaySource;
  readonly written: Uint8Array | null;
  readonly placedUnanswered: boolean;
} {
  const { placed, settledUpdate } = recordOf(succession);
  const here = placed.get(succession.successorDocGuid);
  const handled = here?.localUpdate ?? (includeSettled ? settledUpdate : null);
  if (handled === null)
    return { source: capture, written: null, placedUnanswered: false };
  return {
    source: {
      ...capture,
      baseUpdate: Y.mergeUpdates([capture.baseUpdate, handled]),
      localUpdate: Y.mergeUpdates([capture.localUpdate, handled]),
    },
    written: here?.update ?? null,
    placedUnanswered: here?.unanswered ?? false,
  };
}
