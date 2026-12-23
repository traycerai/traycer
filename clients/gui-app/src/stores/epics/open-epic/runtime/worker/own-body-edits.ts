import {
  MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS,
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import {
  containsDeleteRanges,
  readBodyBatchProof,
  snapshotContainsBodyProof,
  type BodyBatchProof,
  type DeletedRanges,
} from "../body-update-coverage";
import { encodeBase64 } from "../dirty-watermark";
import { ArrivedEdits, type SessionRecords } from "../session-records";

export type PlacedSessions = ArtifactPlacing["sessions"];

/** What a placing did for one edit in one document. */
export type OwnEditPlacement =
  | {
      /** The document took the edit exactly as it was typed. */
      readonly kind: "native";
      readonly placedIn: string;
    }
  | {
      readonly kind: "translated";
      readonly placedIn: string;
      readonly update: Uint8Array;
    }
  | {
      /** The words were there already. Whose they are is not known. */
      readonly kind: "recognised";
      readonly placedIn: string;
    };

export interface OwnEditId {
  readonly binding: string | undefined;
  readonly docGuid: string;
  readonly sequence: number;
}

interface OwnEdit {
  readonly docGuid: string;
  /** Null for an edit whose own bytes were never seen. */
  readonly typed: Uint8Array | null;
  /** As the edit's source has it. */
  readonly restored: true | undefined;
  readonly placements: readonly OwnEditPlacement[];
}

/** One edit as one document holds it. */
interface OwnEditCopy {
  readonly docGuid: string;
  readonly update: Uint8Array;
  readonly proof: BodyBatchProof;
  /** Whether it deleted there as much as the writer deleted. */
  readonly sameDeletions: boolean;
}

interface PlacedTarget {
  readonly docGuid: string;
  readonly holds: Y.Snapshot;
  readonly records: SessionRecords;
}

function editKey({ binding, docGuid, sequence }: OwnEditId): string {
  return JSON.stringify([binding, docGuid, sequence]);
}

function deletedLength({ deletes }: BodyBatchProof): number {
  let length = 0;
  for (const ranges of deletes.clients.values())
    for (const { len } of ranges) length += len;
  return length;
}

/** The letters an update brings in, and how many of each other kind of item. */
function broughtIn(update: Uint8Array) {
  let text = "";
  const others = new Map<number, number>();
  for (const struct of Y.decodeUpdate(update).structs) {
    if (!(struct instanceof Y.Item)) continue;
    const { content } = struct;
    if (content instanceof Y.ContentDeleted) continue;
    if (content instanceof Y.ContentString) {
      text += content.str;
      continue;
    }
    const kind = content.getRef();
    others.set(kind, (others.get(kind) ?? 0) + 1);
  }
  return { text, others };
}

/** Whether `written` holds everything `typed` brought in, in the same order. */
function writesAllOf(written: Uint8Array, typed: Uint8Array): boolean {
  const wrote = broughtIn(written);
  const wanted = broughtIn(typed);
  for (const [kind, count] of wanted.others)
    if ((wrote.others.get(kind) ?? 0) < count) return false;
  let from = 0;
  for (const letter of wanted.text) {
    const at = wrote.text.indexOf(letter, from);
    if (at === -1) return false;
    from = at + letter.length;
  }
  return true;
}

/**
 * The edit in every document that is known to have taken all of it. An edit
 * that was only recognised by its words anywhere in a document is left out
 * there.
 */
function copiesOf({ docGuid, typed, placements }: OwnEdit): OwnEditCopy[] {
  if (typed === null) return [];
  const proof = readBodyBatchProof(typed);
  // An edit is typed under one Yjs client. Bytes of several are not one edit.
  if (proof.structs.size > 1) return [];
  const copies = [{ docGuid, update: typed, proof, sameDeletions: true }];
  for (const placedIn of new Set(placements.map((entry) => entry.placedIn))) {
    const here = placements.filter((entry) => entry.placedIn === placedIn);
    if (here.some(({ kind }) => kind === "recognised")) continue;
    const written = here.flatMap((entry) =>
      entry.kind === "translated" ? [entry.update] : [],
    );
    if (written.length === 0) {
      copies.push({
        docGuid: placedIn,
        update: typed,
        proof,
        sameDeletions: true,
      });
      continue;
    }
    const update = written.length === 1 ? written[0] : Y.mergeUpdates(written);
    if (!writesAllOf(update, typed)) continue;
    const placed = readBodyBatchProof(update);
    copies.push({
      docGuid: placedIn,
      update,
      proof: placed,
      sameDeletions: deletedLength(placed) === deletedLength(proof),
    });
  }
  return copies;
}

type OwnedRange = { readonly clock: number; readonly end: number };

/** The ranges of every copy by client, in clock order. */
function rangesOf(copies: readonly OwnEditCopy[]): Map<number, OwnedRange[]> {
  const ranges = new Map<number, OwnedRange[]>();
  for (const { proof } of copies)
    for (const [client, own] of proof.structs) {
      const known = ranges.get(client) ?? [];
      known.push(...own);
      ranges.set(client, known);
    }
  for (const known of ranges.values())
    known.sort((left, right) => left.end - right.end);
  return ranges;
}

/** Asks once for all of them: a document mostly holds everything placed in it. */
function holdsAll(holds: Y.Snapshot, copies: readonly OwnEditCopy[]): boolean {
  return snapshotContainsBodyProof(holds, {
    structs: rangesOf(copies),
    deletes: Y.mergeDeleteSets(copies.map(({ proof }) => proof.deletes)),
  });
}

function addsAnything({ structs, deletes }: BodyBatchProof): boolean {
  return structs.size > 0 || deletes.clients.size > 0;
}

/** The end of the gapless range from 0 that `ranges` extend `saved` to. */
function gaplessEnd(saved: number, ranges: readonly OwnedRange[]): number {
  let end = saved;
  for (const range of ranges.toSorted((a, b) => a.clock - b.clock)) {
    if (range.clock > end) break;
    end = Math.max(end, range.end);
  }
  return end;
}

/**
 * What this window made in one earlier document and the target now holds: its
 * own Yjs clients only, each from 0 without a gap, and its own deletions. It
 * ends before the first of the `lost` edits, also where a record goes further.
 * Null where that says no more than the server's own record.
 */
function sessionSnapshot(
  copies: readonly { copy: OwnEditCopy; deletions: boolean }[],
  lost: readonly OwnEditCopy[],
  records: readonly Y.Snapshot[],
): Y.Snapshot | null {
  const ranges = rangesOf(copies.map(({ copy }) => copy));
  const lostRanges = rangesOf(lost);
  const clocks = new Map<number, number>();
  let addsLetters = false;
  for (const [client, own] of ranges) {
    const recordedEnd = Math.max(
      0,
      ...records.map(({ sv }) => sv.get(client) ?? 0),
    );
    const saved = Math.min(
      recordedEnd,
      ...(lostRanges.get(client) ?? []).map(({ clock }) => clock),
    );
    const end = gaplessEnd(saved, own);
    if (end > 0) clocks.set(client, end);
    addsLetters ||= end > saved;
  }
  const deletes = Y.mergeDeleteSets(
    copies.flatMap(({ copy, deletions }) =>
      deletions ? [copy.proof.deletes] : [],
    ),
  );
  const recorded: DeletedRanges = Y.mergeDeleteSets(
    records.map(({ ds }) => ds),
  );
  return addsLetters || !containsDeleteRanges(recorded, deletes)
    ? Y.createSnapshot(deletes, clocks)
    : null;
}

/**
 * Every edit this window typed and placed again in one artifact, for as long
 * as the task is open: the server that takes over next is told of the edits
 * placed on the way there and of those placed on the way back.
 */
export class OwnBodyEdits {
  private readonly edits = new Map<string, OwnEdit>();
  private readonly refused = new WeakSet<OwnEditPlacement>();

  typed(id: OwnEditId, update: Uint8Array, restored: true | undefined): void {
    const key = editKey(id);
    const known = this.edits.get(key);
    if (known === undefined || known.typed === null)
      this.edits.set(key, {
        docGuid: id.docGuid,
        typed: update,
        restored,
        placements: known?.placements ?? [],
      });
  }

  read(id: OwnEditId): Pick<OwnEdit, "typed" | "restored"> | undefined {
    return this.edits.get(editKey(id));
  }

  place(id: OwnEditId, placement: OwnEditPlacement): void {
    const key = editKey(id);
    const known = this.edits.get(key);
    this.edits.set(key, {
      docGuid: id.docGuid,
      typed: known?.typed ?? null,
      restored: known?.restored,
      placements: [...(known?.placements ?? []), placement],
    });
  }

  /**
   * The server refused a placing in `docGuid`. What was placed there counts
   * from now on only where a server holds it.
   */
  refuse(docGuid: string): void {
    for (const { placements } of this.edits.values())
      for (const placement of placements)
        if (placement.placedIn === docGuid) this.refused.add(placement);
  }

  /** The documents these edits were typed or placed in, the oldest first. */
  documents(): string[] {
    const documents = new Set<string>();
    for (const { docGuid, placements } of this.edits.values()) {
      documents.add(docGuid);
      for (const { placedIn } of placements) documents.add(placedIn);
    }
    return [...documents];
  }

  /**
   * For each earlier document, what this window made there that `target`
   * holds now: placed by this window, or named by the server's records.
   * An edit somebody else has deleted since is not named again.
   * `reserved` are the placements this pass has not offered yet.
   */
  readPlaced(
    { docGuid, holds, records }: PlacedTarget,
    reserved: readonly (readonly [OwnEditId, OwnEditPlacement])[],
  ): PlacedSessions {
    const offered = new Map<string, OwnEditPlacement[]>();
    for (const [id, placement] of reserved) {
      const key = editKey(id);
      offered.set(key, [...(offered.get(key) ?? []), placement]);
    }
    const isTaken = (placement: OwnEditPlacement): boolean => {
      if (placement.kind !== "translated" || !this.refused.has(placement))
        return true;
      const { placedIn, update } = placement;
      const served =
        placedIn === docGuid ? [holds] : (records.get(placedIn) ?? []);
      const proof = readBodyBatchProof(update);
      return served.some((copy) => snapshotContainsBodyProof(copy, proof));
    };
    const edits = [...this.edits].map(([key, edit]) =>
      copiesOf({
        ...edit,
        placements: [
          ...edit.placements.filter(isTaken),
          ...(offered.get(key) ?? []),
        ],
      }),
    );
    const arrived = new ArrivedEdits(records, null);
    for (const copy of edits.flat())
      if (copy.docGuid === docGuid || records.has(copy.docGuid))
        arrived.hold({ sourceDocGuid: copy.docGuid }, () => copy.proof);
    const allHeld = holdsAll(
      holds,
      edits.flat().filter((copy) => copy.docGuid === docGuid),
    );
    // Undefined where neither the target nor a record names the copy.
    const isKept = (copy: OwnEditCopy): boolean | undefined => {
      if (!addsAnything(copy.proof)) return undefined;
      const served =
        copy.docGuid === docGuid ? [holds] : (records.get(copy.docGuid) ?? []);
      const naming = served.filter(
        (snapshot) =>
          (allHeld && snapshot === holds) ||
          snapshotContainsBodyProof(snapshot, copy.proof),
      );
      return naming.length === 0
        ? undefined
        : naming.some((snapshot) =>
            arrived.keepsContent(copy.docGuid, snapshot, copy.update),
          );
    };

    const bySession = new Map<
      string,
      { copy: OwnEditCopy; deletions: boolean }[]
    >();
    const lost: OwnEditCopy[] = [];
    for (const copies of edits) {
      const named = copies.flatMap((copy) => {
        const kept = isKept(copy);
        return kept === undefined ? [] : [{ copy, kept }];
      });
      // Where the edit went last says whether it is still there.
      const last =
        named.find(({ copy }) => copy.docGuid === docGuid) ?? named.at(-1);
      if (last === undefined) continue;
      if (!last.kept) {
        lost.push(...copies);
        continue;
      }
      const deleted = named.some(
        ({ copy, kept }) => kept && copy.sameDeletions,
      );
      for (const copy of copies) {
        if (copy.docGuid === docGuid) continue;
        const session = bySession.get(copy.docGuid) ?? [];
        session.push({ copy, deletions: deleted && copy.sameDeletions });
        bySession.set(copy.docGuid, session);
      }
    }
    return [...bySession].flatMap(([session, copies]) => {
      const snapshot = sessionSnapshot(
        copies,
        lost.filter((copy) => copy.docGuid === session),
        records.get(session) ?? [],
      );
      if (snapshot === null) return [];
      const snapshotBase64 = encodeBase64(Y.encodeSnapshot(snapshot));
      return snapshotBase64.length > MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS
        ? []
        : [{ docGuid: session, snapshotBase64 }];
    });
  }
}

/**
 * What is stated with a placing, or undefined when there is nothing to state
 * or the server named no position for the copy the edits were placed on.
 */
export function statePlacing(
  onPublishedSeq: number | undefined,
  readSessions: (() => PlacedSessions) | undefined,
): ArtifactPlacing | undefined {
  if (onPublishedSeq === undefined) return undefined;
  const sessions = (readSessions?.() ?? []).slice(
    -MAX_ARTIFACT_SESSION_RECORDS,
  );
  return sessions.length === 0
    ? undefined
    : { placedId: crypto.randomUUID(), onPublishedSeq, sessions };
}
