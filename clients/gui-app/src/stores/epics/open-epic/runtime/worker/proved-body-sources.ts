import type { ProvedBodyPlacement } from "@/lib/editor/place-uncovered-body-changes";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
 * The last two were seen in one copy and say nothing of another one.
 */
export type ProvedBodyBase =
  | { readonly kind: "confirmed" | "before-own-edits" }
  | { readonly kind: "credited"; readonly update: Uint8Array };

interface ProvedSource {
  readonly placement: ProvedBodyPlacement;
  readonly base: ProvedBodyBase;
}

interface PlacedEdits {
  readonly hostId: string;
  /** The source's whole state, with every edit placed so far. */
  readonly localUpdate: Uint8Array;
  /** What was written to the successor's document for them, if anything. */
  readonly update: Uint8Array | null;
  /** The copy they were written to, as a Yjs snapshot. */
  readonly seedSnapshot: Uint8Array;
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

/**
 * Forgets what was seen in another copy of the successor's document than
 * `resident`, the one this window holds now, so that this one is judged from
 * the start. True where anything was forgotten.
 *
 * Edits that were written stay recorded while `resident` still has the copy
 * they were written to: the worker then has them too, and sends them however
 * often the document is served again. Where it was built anew without that
 * copy, they can no longer be applied to it.
 */
export function forgetOtherCopies(
  {
    source,
    artifactId,
    successorDocGuid,
  }: Omit<BodySuccession, "sourceDocGuid">,
  resident: Y.Doc | null,
): boolean {
  let forgotten = false;
  for (const record of records.get(source)?.get(artifactId)?.values() ?? []) {
    const base = record.proved.get(successorDocGuid)?.base;
    if (base === undefined) continue;
    // A computer was given more since. That is settled first.
    if (openWriteOf(record, successorDocGuid) === null) {
      if (base.kind === "confirmed") continue;
      const here = record.placed.get(successorDocGuid);
      if (
        here !== undefined &&
        (resident === null || hasCopy(resident, here.seedSnapshot))
      )
        continue;
    }
    record.placed.delete(successorDocGuid);
    record.proved.delete(successorDocGuid);
    forgotten = true;
  }
  return forgotten;
}

function hasCopy(doc: Y.Doc, snapshot: Uint8Array): boolean {
  const { sv } = Y.decodeSnapshot(snapshot);
  const held = Y.snapshot(doc).sv;
  return [...sv].every(([client, clock]) => (held.get(client) ?? 0) >= clock);
}

/** Records edits of a source as written to the successor's document. */
export function notePlacedBodyEdits(
  succession: BodySuccession,
  placed: PlacedEdits,
): void {
  const record = recordOf(succession);
  // The last entry is the newest write.
  record.placed.delete(succession.successorDocGuid);
  record.placed.set(succession.successorDocGuid, placed);
}

/** Edits of a source that a lost computer was given, and never answered. */
export interface OpenBodyWrite {
  readonly hostId: string;
  readonly docGuid: string;
  /** What that computer was sent for them. */
  readonly update: Uint8Array;
  /** The source's whole state with them, and what it was without them. */
  readonly localUpdate: Uint8Array;
  readonly settledUpdate: Uint8Array | null;
}

/**
 * The edits of a source that were last written to a computer's document, where
 * it never answered and the successor serves another document.
 */
export function openBodyWrite(
  succession: BodySuccession,
): OpenBodyWrite | null {
  return openWriteOf(recordOf(succession), succession.successorDocGuid);
}

function openWriteOf(
  { placed, settledUpdate }: SourceRecord,
  successorDocGuid: string | null,
): OpenBodyWrite | null {
  const last = [...placed].at(-1);
  if (last === undefined) return null;
  const [docGuid, { hostId, update, localUpdate }] = last;
  return docGuid === successorDocGuid ||
    hostId === POOL_HOST_ID ||
    update === null ||
    (settledUpdate !== null && hasUpdate(settledUpdate, localUpdate))
    ? null
    : { hostId, docGuid, update, localUpdate, settledUpdate };
}

function hasUpdate(state: Uint8Array, update: Uint8Array): boolean {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return Y.snapshotContainsUpdate(Y.snapshot(doc), update);
  } finally {
    doc.destroy();
  }
}

/**
 * Whether a computer may hold edits of `source` that it never answered. One
 * that serves the successor's document is not lost; null leaves none out.
 */
export function hasOpenBodyWrite({
  source,
  artifactId,
  successorDocGuid,
}: {
  readonly source: object;
  readonly artifactId: string;
  readonly successorDocGuid: string | null;
}): boolean {
  return [...(records.get(source)?.get(artifactId)?.values() ?? [])].some(
    (record) => openWriteOf(record, successorDocGuid) !== null,
  );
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
