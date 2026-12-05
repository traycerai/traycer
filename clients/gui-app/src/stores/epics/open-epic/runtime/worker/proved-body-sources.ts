import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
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

interface SourceRecord {
  /** By successor document: how an edit of this source is placed on it. */
  readonly proved: Map<string, ProvedBodyPlacement>;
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
