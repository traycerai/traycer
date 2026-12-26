import {
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import {
  containsDeleteRanges,
  intersectRanges,
  snapshotContainsBodyProof,
  type BodyBatchProof,
  type ClockRange,
} from "./body-update-coverage";

/**
 * What the server says the document it serves took in of other documents, by
 * the document the edits were made in. Only this shows that a held edit
 * arrived. An edit it does not name is placed again, whatever the text says.
 */
export interface SessionRecords extends ReadonlyMap<
  string,
  readonly Y.Snapshot[]
> {
  /** Set by `outdatedRecords`: an edit not named here may have arrived. */
  readonly outdated?: true;
}

export const NO_SESSION_RECORDS: SessionRecords = new Map();

/**
 * How long held edits wait for the server to say which of them arrived. The
 * person goes on typing meanwhile, and without the answer words they typed can
 * stand twice.
 */
export const SESSION_RECORDS_WAIT_MS = 60_000;

/**
 * How long the app pauses before asking again when a computer could not read
 * an earlier document's records and said asking again may help.
 */
export const SESSION_RECORDS_ASK_AGAIN_MS = 2_000;

/**
 * `records` for a document that changed after the server gave them. The edits
 * they name are in it. The others cannot be taken as missing: the change may
 * have been another server's version that holds them, which looks here just
 * like someone typing. Repeating their deletions could then take what someone
 * else wrote.
 */
export function outdatedRecords(records: SessionRecords): SessionRecords {
  return Object.assign(new Map(records), { outdated: true as const });
}

/** Null for anything but the exact encoding of one snapshot. */
function decodeSnapshot(base64: string): Y.Snapshot | null {
  try {
    const decoded = atob(base64);
    if (btoa(decoded) !== base64) return null;
    const bytes = Uint8Array.from(decoded, (character) =>
      character.charCodeAt(0),
    );
    const snapshot = Y.decodeSnapshot(bytes);
    const encoded = Y.encodeSnapshot(snapshot);
    if (
      encoded.length !== bytes.length ||
      encoded.some((byte, index) => byte !== bytes[index])
    ) {
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}

/** A record this app cannot read is left out, and then names nothing. */
export function readSessionRecords(
  records: readonly ArtifactSeedCoverage[],
): SessionRecords {
  const read = new Map<string, Y.Snapshot[]>();
  for (const { docGuid, snapshotBase64 } of records) {
    const snapshot = decodeSnapshot(snapshotBase64);
    if (snapshot === null) continue;
    read.set(docGuid, [...(read.get(docGuid) ?? []), snapshot]);
  }
  return read;
}

/**
 * The documents of `sessions` that a question about `docGuid` names: the
 * latest ones, where there are more than it can hold. Of the others it stays
 * unknown what arrived.
 */
export function askedDocuments(
  docGuid: string,
  sessions: Iterable<string>,
): readonly string[] {
  return [...new Set(sessions)]
    .filter((session) => session !== docGuid)
    .slice(-MAX_ARTIFACT_SESSION_RECORDS);
}

/**
 * `documents` with those of the held edits last, which is where a question
 * that cannot name them all still names them.
 */
export function heldLast(
  documents: Iterable<string>,
  held: Iterable<string>,
): Set<string> {
  const ordered = new Set(documents);
  for (const docGuid of held) {
    ordered.delete(docGuid);
    ordered.add(docGuid);
  }
  return ordered;
}

/** The records, and the one a seed frame brought with it. */
export function withReceipt(
  records: SessionRecords,
  receipt: ArtifactSeedCoverage | undefined,
): SessionRecords {
  if (receipt === undefined) return records;
  const read = new Map(records);
  for (const [docGuid, snapshots] of readSessionRecords([receipt]))
    read.set(docGuid, [...(read.get(docGuid) ?? []), ...snapshots]);
  return read;
}

/** The document held edits are placed in, and what it holds now. */
interface ServedDocument {
  readonly docGuid: string;
  readonly holds: Y.Snapshot;
}

/**
 * The letters, blocks, images and the like an edit brought in. Marks and
 * attributes are left out: Yjs removes those by itself when someone types or
 * formats next to them.
 */
function broughtIn(update: Uint8Array): Map<number, ClockRange[]> {
  const content = new Map<number, ClockRange[]>();
  for (const struct of Y.decodeUpdate(update).structs) {
    if (
      !(struct instanceof Y.Item) ||
      !(
        struct.content instanceof Y.ContentString ||
        struct.content instanceof Y.ContentType ||
        struct.content instanceof Y.ContentEmbed
      )
    )
      continue;
    const { client, clock } = struct.id;
    const ranges = content.get(client) ?? [];
    ranges.push({ clock, len: struct.length });
    content.set(client, ranges);
  }
  return content;
}

type HeldSource = Pick<ArtifactBodyReplaySource, "sourceDocGuid" | "restored"> &
  Partial<
    Pick<ArtifactBodyReplaySource, "includedLocalSequence" | "localUpdate">
  >;

/** What an edit typed, as the ranges its deletions are written in. */
function asClockRanges(
  typed: readonly { readonly clock: number; readonly end: number }[],
): ClockRange[] {
  return typed.map(({ clock, end }) => ({ clock, len: end - clock }));
}

/** What `edits` typed as `client`, in the order of its clocks. */
function typedRanges(
  edits: readonly BodyBatchProof[],
  client: number,
): ClockRange[] {
  return edits
    .flatMap(({ structs }) => asClockRanges(structs.get(client) ?? []))
    .toSorted((left, right) => left.clock - right.clock);
}

/** What the held edits of a document delete, where it is not known what arrived. */
export interface UnansweredDeletes {
  /** Source blocks whose deletion this pass left out of a changed line. */
  readonly skippedDeletes: Set<string>;
  /**
   * All that was gone from the document once the last of them was made, whoever
   * deleted it, whichever of them is placed first.
   */
  readonly all: Y.Snapshot["ds"];
  /**
   * What the writer typed and deleted again, without what is shown to have
   * arrived: that still has to be deleted there. It is not typed again.
   */
  readonly takenBack: Y.Snapshot["ds"];
}

/** Which of a pass's held edits the document it places them in already has. */
export class ArrivedEdits {
  /** What the held edits themselves hold, by the document they are of. */
  private readonly held = new Map<string, (() => BodyBatchProof)[]>();
  /** The last held edit of each document. */
  private readonly last = new Map<string, HeldSource>();
  /** Placement continues across steps even when hold or settle changes the proofs. */
  private readonly skippedDeletes = new Map<string, Set<string>>();
  private readonly unanswered = new Map<string, UnansweredDeletes>();
  /** What the held edits typed that are shown to have arrived. */
  private readonly arrived = new Map<string, BodyBatchProof[]>();
  /** The documents some held edits of which were read back from the device. */
  private readonly restored = new Set<string>();

  constructor(
    private readonly records: SessionRecords,
    private readonly served: ServedDocument | null,
  ) {}

  /** Whether anything is known of edits made in `docGuid`. */
  knows(docGuid: string): boolean {
    return this.records.has(docGuid) || this.served?.docGuid === docGuid;
  }

  /** Whether an edit of `docGuid` would be shown if it had arrived. */
  showsAll(docGuid: string): boolean {
    return (
      this.served?.docGuid === docGuid ||
      (this.records.has(docGuid) && this.records.outdated !== true)
    );
  }

  /**
   * Every held edit is told before the first question. That a `restored` one
   * did not arrive as it was typed does not say that it did not arrive where
   * it was placed before the app closed.
   */
  hold(source: HeldSource, read: () => BodyBatchProof): void {
    const { sourceDocGuid: docGuid, restored } = source;
    const { includedLocalSequence = -1 } = source;
    if (
      includedLocalSequence >
      (this.last.get(docGuid)?.includedLocalSequence ?? -1)
    )
      this.last.set(docGuid, source);
    if (restored) this.doubt(docGuid);
    const held = this.held.get(docGuid) ?? [];
    held.push(read);
    this.held.set(docGuid, held);
    this.unanswered.delete(docGuid);
  }

  /** A held edit of `docGuid` may have arrived where nothing shows it. */
  doubt(docGuid: string): void {
    this.restored.add(docGuid);
  }

  /** The held `edit` of `docGuid` is in the document: it is not placed again. */
  settle(docGuid: string, edit: BodyBatchProof): void {
    const settled = this.arrived.get(docGuid) ?? [];
    settled.push(edit);
    this.arrived.set(docGuid, settled);
    this.unanswered.delete(docGuid);
  }

  /** Undefined where it is known which edits of `docGuid` arrived. */
  unansweredDeletes(docGuid: string): UnansweredDeletes | undefined {
    if (this.answers(docGuid)) return undefined;
    const known = this.unanswered.get(docGuid);
    if (known !== undefined) return known;
    const held = this.heldEdits(docGuid);
    const deleted = Y.mergeDeleteSets(held.map(({ deletes }) => deletes));
    const settled = this.arrived.get(docGuid) ?? [];
    const takenBack = Y.createDeleteSet();
    for (const [client, ranges] of deleted.clients) {
      const there = typedRanges(settled, client);
      const typed = typedRanges(held, client).filter(
        ({ clock, len }) =>
          !there.some(
            (range) =>
              range.clock <= clock && clock + len <= range.clock + range.len,
          ),
      );
      const both = intersectRanges(typed, ranges);
      if (both.length > 0) takenBack.clients.set(client, both);
    }
    const shown = this.last.get(docGuid)?.localUpdate;
    const all =
      shown === undefined
        ? deleted
        : Y.mergeDeleteSets([deleted, Y.decodeUpdate(shown).ds]);
    const skippedDeletes =
      this.skippedDeletes.get(docGuid) ?? new Set<string>();
    this.skippedDeletes.set(docGuid, skippedDeletes);
    const deletes = { all, takenBack, skippedDeletes };
    this.unanswered.set(docGuid, deletes);
    return deletes;
  }

  /**
   * Whether the edit made in `docGuid` is in the document. A record names an
   * edit by its clocks, also when another version of the words won over it and
   * its letters were deleted: then the edit is not in the document, unless the
   * writer deleted them.
   */
  has(
    docGuid: string,
    edit: BodyBatchProof,
    update: () => Uint8Array,
  ): boolean {
    if (
      this.served?.docGuid === docGuid &&
      snapshotContainsBodyProof(this.served.holds, edit)
    )
      return true;
    return (this.records.get(docGuid) ?? []).some(
      (record) =>
        snapshotContainsBodyProof(record, edit) &&
        this.keepsContent(docGuid, record, update()),
    );
  }

  /**
   * Whether something was deleted up to a later edit that was still there for
   * the held ones, and it is not known which of those arrived. They are then
   * placed differently: without it, or not in the line it was deleted from.
   */
  deletesMore({
    sourceDocGuid: docGuid,
    localUpdate,
  }: ArtifactBodyReplaySource): boolean {
    if (!this.held.has(docGuid)) return false;
    const known = this.unansweredDeletes(docGuid);
    return (
      known !== undefined &&
      !containsDeleteRanges(known.all, Y.decodeUpdate(localUpdate).ds)
    );
  }

  /** Whether an edit of `docGuid` that is not shown to have arrived did not. */
  private answers(docGuid: string): boolean {
    return this.showsAll(docGuid) && !this.restored.has(docGuid);
  }

  private heldEdits(docGuid: string): BodyBatchProof[] {
    return (this.held.get(docGuid) ?? []).map((read) => read());
  }

  /**
   * Whether `record` still has every letter of an edit made in `docGuid`, but
   * for those the held edits deleted themselves.
   */
  keepsContent(
    docGuid: string,
    record: Y.Snapshot,
    update: Uint8Array,
  ): boolean {
    const gone = new Map<number, ClockRange[]>();
    for (const [client, ranges] of broughtIn(update)) {
      const deletions = record.ds.clients.get(client) ?? [];
      const shared = intersectRanges(ranges, deletions);
      if (shared.length > 0) gone.set(client, shared);
    }
    return (
      gone.size === 0 ||
      containsDeleteRanges(
        Y.mergeDeleteSets(
          this.heldEdits(docGuid).map(({ deletes }) => deletes),
        ),
        { clients: gone },
      )
    );
  }
}
