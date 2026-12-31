import {
  MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS,
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import {
  containsDeleteRanges,
  intersectRanges,
  readBodyBatchProof,
  snapshotContainsBodyProof,
  type BodyBatchProof,
  type ClockRange,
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
      readonly earlier?: true;
    }
  | {
      readonly kind: "translated";
      readonly placedIn: string;
      readonly update: Uint8Array;
      readonly earlier?: true;
    }
  | {
      /** The words were there already. Whose they are is not known. */
      readonly kind: "recognised";
      readonly placedIn: string;
      readonly earlier?: true;
    }
  | {
      /** An earlier run noted it may place other bytes in this document. */
      readonly kind: "announced";
      readonly placedIn: string;
      readonly earlier?: true;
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
  /** Whether this run noted the edit via `typed` or `place`. */
  readonly noted: boolean;
  readonly placements: readonly OwnEditPlacement[];
}

/** One edit as one document holds it. */
interface OwnEditCopy {
  readonly docGuid: string;
  readonly update: Uint8Array;
  readonly proof: BodyBatchProof;
  /** Whether it deleted there as much as the writer deleted. */
  readonly sameDeletions: boolean;
  /** What it typed that was not written there, as the writer deleted it again. */
  readonly leftOut: readonly ClockRange[];
}

/** What the servers have of the edits made in a document. */
type ServedCopies = (docGuid: string) => readonly Y.Snapshot[];

interface PlacedTarget {
  readonly docGuid: string;
  readonly holds: Y.Snapshot;
  readonly records: SessionRecords;
}

function editKey({ binding, docGuid, sequence }: OwnEditId): string {
  return JSON.stringify([binding, docGuid, sequence]);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((byte, index) => byte === right[index]))
  );
}

function samePlacement(
  left: OwnEditPlacement,
  right: OwnEditPlacement,
): boolean {
  if (left.kind !== right.kind || left.placedIn !== right.placedIn)
    return false;
  if (left.kind === "translated" && right.kind === "translated")
    return sameBytes(left.update, right.update);
  return true;
}

function dedupeEarlier(
  existingEarlier: readonly OwnEditPlacement[],
  earlier: readonly OwnEditPlacement[],
): OwnEditPlacement[] {
  const added: OwnEditPlacement[] = [];
  for (const raw of earlier) {
    const entry: OwnEditPlacement = { ...raw, earlier: true };
    if (
      existingEarlier.some((have) => samePlacement(have, entry)) ||
      added.some((have) => samePlacement(have, entry))
    )
      continue;
    added.push(entry);
  }
  return added;
}

function deletedLength({ deletes }: BodyBatchProof): number {
  let length = 0;
  for (const ranges of deletes.clients.values())
    for (const { len } of ranges) length += len;
  return length;
}

/** Deletions of anything but the edit's own letters. */
function olderDeleted(edit: BodyBatchProof): number {
  let own = 0;
  for (const [client, typed] of edit.structs)
    for (const { len } of intersectRanges(
      typed.map(({ clock, end }) => ({ clock, len: end - clock })),
      edit.deletes.clients.get(client) ?? [],
    ))
      own += len;
  return deletedLength(edit) - own;
}

/** How much of what the edit typed is still there after it. */
function left(edit: BodyBatchProof): number {
  let typed = 0;
  for (const ranges of edit.structs.values())
    for (const { clock, end } of ranges) typed += end - clock;
  return typed - (deletedLength(edit) - olderDeleted(edit));
}

/**
 * The letters an update brings in, and how many of each other kind of item,
 * without what it has at the clocks in `leftOut`.
 */
function broughtIn(update: Uint8Array, leftOut: readonly ClockRange[]) {
  const isLeftOut = (at: number) =>
    leftOut.some(({ clock, len }) => clock <= at && at < clock + len);
  let text = "";
  const others = new Map<number, number>();
  for (const struct of Y.decodeUpdate(update).structs) {
    if (!(struct instanceof Y.Item)) continue;
    const { content } = struct;
    if (content instanceof Y.ContentDeleted) continue;
    if (content instanceof Y.ContentString) {
      for (let index = 0; index < content.str.length; index += 1)
        if (!isLeftOut(struct.id.clock + index)) text += content.str[index];
      continue;
    }
    if (isLeftOut(struct.id.clock)) continue;
    const kind = content.getRef();
    others.set(kind, (others.get(kind) ?? 0) + 1);
  }
  return { text, others };
}

/**
 * Whether `written` holds everything `typed` brought in but for `leftOut`, in
 * the same order.
 */
function writesAllOf(
  written: Uint8Array,
  typed: Uint8Array,
  leftOut: readonly ClockRange[],
): boolean {
  const wrote = broughtIn(written, []);
  const wanted = broughtIn(typed, leftOut);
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

/** What the edits typed in each document deleted there. */
function deletionsOf(edits: Iterable<OwnEdit>): Map<string, DeletedRanges> {
  const sets = new Map<string, Y.Snapshot["ds"][]>();
  for (const { docGuid, typed } of edits) {
    if (typed === null) continue;
    const known = sets.get(docGuid) ?? [];
    known.push(readBodyBatchProof(typed).deletes);
    sets.set(docGuid, known);
  }
  return new Map(
    [...sets].map(([docGuid, deletes]) => [
      docGuid,
      Y.mergeDeleteSets(deletes),
    ]),
  );
}

/**
 * What an edit typed and this window deleted again. Where the server does not
 * say which edits arrived, a placing leaves both out. An edit read back from
 * the device may have been placed with it before.
 */
function takenBack(
  { restored }: OwnEdit,
  { structs }: BodyBatchProof,
  deleted: DeletedRanges | undefined,
): ClockRange[] {
  if (restored) return [];
  return [...structs].flatMap(([client, typed]) =>
    intersectRanges(
      typed.map(({ clock, end }) => ({ clock, len: end - clock })),
      deleted?.clients.get(client) ?? [],
    ),
  );
}

/** Whether nothing of an edit is left once `leftOut` is. */
function leavesNothing(
  { typed, placements }: OwnEdit,
  { structs, deletes }: BodyBatchProof,
  leftOut: readonly ClockRange[],
): boolean {
  if (typed === null || leftOut.length === 0) return false;
  const leftOutDs: DeletedRanges = {
    clients: new Map([...structs.keys()].map((client) => [client, leftOut])),
  };
  if (!containsDeleteRanges(leftOutDs, deletes)) return false;
  const { text, others } = broughtIn(typed, leftOut);
  return (
    text === "" &&
    others.size === 0 &&
    placements.every(({ kind }) => kind === "recognised")
  );
}

/**
 * The edit in every document that is known to have taken all of it, first in
 * the one it was typed in. An edit that was only recognised by its words
 * anywhere in a document is left out there.
 */
function copiesOf(
  edit: OwnEdit,
  deleted: DeletedRanges | undefined,
  served: ServedCopies,
): OwnEditCopy[] {
  const { docGuid, typed, placements } = edit;
  if (typed === null) return [];
  const proof = readBodyBatchProof(typed);
  // An edit is typed under one Yjs client. Bytes of several are not one edit.
  if (proof.structs.size > 1) return [];
  const again = takenBack(edit, proof, deleted);
  const asTyped = { update: typed, proof, sameDeletions: true, leftOut: [] };
  if (
    leavesNothing(edit, proof, again) &&
    !served(docGuid).some((copy) => snapshotContainsBodyProof(copy, proof))
  )
    return [{ ...asTyped, docGuid, leftOut: again }];
  const copies: OwnEditCopy[] = [{ ...asTyped, docGuid }];
  for (const placedIn of new Set(placements.map((entry) => entry.placedIn))) {
    const here = placements.filter((entry) => entry.placedIn === placedIn);
    const concrete = here.filter(({ kind }) => kind !== "announced");
    if (
      concrete.length === 0 ||
      concrete.some(({ kind }) => kind === "recognised")
    )
      continue;
    const written = concrete.flatMap((entry) =>
      entry.kind === "translated" ? [entry.update] : [],
    );
    if (written.length === 0) {
      copies.push({ ...asTyped, docGuid: placedIn });
      continue;
    }
    const update = written.length === 1 ? written[0] : Y.mergeUpdates(written);
    const leftOut = writesAllOf(update, typed, []) ? [] : again;
    if (!writesAllOf(update, typed, leftOut)) continue;
    const placed = readBodyBatchProof(update);
    copies.push({
      docGuid: placedIn,
      update,
      proof: placed,
      sameDeletions:
        deletedLength(placed) === deletedLength(proof) ||
        (olderDeleted(placed) === olderDeleted(proof) &&
          left(placed) === left(proof)),
      leftOut,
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

interface NamedCopy {
  readonly copy: OwnEditCopy;
  readonly deletions: boolean;
  /** What it typed that the target never got, nor its deletion. */
  readonly leftOut: readonly ClockRange[];
}

/**
 * What can be named of one edit for the target `docGuid`: nothing where no
 * server shows it there, and "lost" where somebody else deleted it since.
 */
function nameCopies(
  copies: readonly OwnEditCopy[],
  docGuid: string,
  isKept: (copy: OwnEditCopy) => boolean | undefined,
): readonly NamedCopy[] | "lost" {
  const named = copies.flatMap((copy) => {
    const kept = isKept(copy);
    return kept === undefined ? [] : [{ copy, kept }];
  });
  // Where the edit went last says whether it is still there.
  const last =
    named.find(({ copy }) => copy.docGuid === docGuid) ?? named.at(-1);
  if (last?.kept === false) return "lost";
  // Of an edit that was left out as typed, nothing was there to place.
  const leftOut = (last?.copy ?? copies.at(0))?.leftOut ?? [];
  if (last === undefined && leftOut.length === 0) return [];
  const deleted = named.some(({ copy, kept }) => kept && copy.sameDeletions);
  return copies.map((copy, index) => ({
    copy,
    deletions: deleted && copy.sameDeletions,
    // Of the document the edit was typed in, which is the first.
    leftOut: index === 0 ? leftOut : [],
  }));
}

/** What a copy deleted, with what was left out for having been deleted. */
function namedDeletions({
  copy: { proof },
  deletions,
  leftOut,
}: NamedCopy): Y.Snapshot["ds"][] {
  const again = Y.createDeleteSet();
  for (const client of proof.structs.keys())
    if (leftOut.length > 0) again.clients.set(client, [...leftOut]);
  return deletions ? [proof.deletes, again] : [again];
}

/**
 * What this window made in one earlier document and the target now holds: its
 * own Yjs clients only, each from 0 without a gap, and its own deletions. It
 * ends before the first of the `lost` edits, also where a record goes further.
 * Null where that says no more than the server's own record.
 */
function sessionSnapshot(
  copies: readonly NamedCopy[],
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
  const deletes = Y.mergeDeleteSets(copies.flatMap(namedDeletions));
  const recorded: DeletedRanges = Y.mergeDeleteSets(
    records.map(({ ds }) => ds),
  );
  return addsLetters || !containsDeleteRanges(recorded, deletes)
    ? Y.createSnapshot(deletes, clocks)
    : null;
}

/** `gone` without the letters a record reaches; null where none is left. */
function beyondRecords(
  gone: OwnEditCopy,
  records: readonly Y.Snapshot[],
): OwnEditCopy | null {
  const structs = new Map<number, OwnedRange[]>();
  const deletes = Y.createDeleteSet();
  for (const [client, ranges] of gone.proof.structs) {
    const saved = Math.max(0, ...records.map(({ sv }) => sv.get(client) ?? 0));
    const beyond = ranges.flatMap(({ clock, end }) =>
      end > saved ? [{ clock: Math.max(clock, saved), end }] : [],
    );
    if (beyond.length === 0) continue;
    structs.set(client, beyond);
    deletes.clients.set(
      client,
      beyond.map(({ clock, end }) => ({ clock, len: end - clock })),
    );
  }
  return structs.size === 0
    ? null
    : { ...gone, proof: { structs, deletes: Y.mergeDeleteSets([deletes]) } };
}

/**
 * Every edit this window typed and placed again in one artifact, for as long
 * as the task is open: the server that takes over next is told of the edits
 * placed on the way there and of those placed on the way back.
 */
export class OwnBodyEdits {
  private readonly edits = new Map<string, OwnEdit>();
  private readonly refused = new WeakSet<OwnEditPlacement>();
  private readonly gone = new Map<string, OwnEditCopy>();

  /**
   * Notes letters this window typed and deleted again in `docGuid` when both
   * edits were retired by chain position alone, so the statement bridges the
   * gap without re-placing cancelled text.
   */
  noteGone(docGuid: string, updates: readonly Uint8Array[]): void {
    const proofs = updates.map(readBodyBatchProof);
    const deleted = Y.mergeDeleteSets(proofs.map(({ deletes }) => deletes));
    const typed = new Map<number, ClockRange[]>();
    for (const { structs } of proofs) {
      // An edit is typed under one Yjs client. Bytes of several are not one edit.
      if (structs.size > 1) continue;
      for (const [client, ranges] of structs) {
        const known = typed.get(client) ?? [];
        for (const { clock, end } of ranges)
          known.push({ clock, len: end - clock });
        typed.set(client, known);
      }
    }
    const both = Y.createDeleteSet();
    for (const [client, ranges] of typed) {
      const gone = intersectRanges(
        ranges.toSorted((left, right) => left.clock - right.clock),
        deleted.clients.get(client) ?? [],
      );
      if (gone.length > 0) both.clients.set(client, gone);
    }
    if (both.clients.size === 0) return;
    const known = this.gone.get(docGuid)?.proof.deletes;
    const deletes = Y.mergeDeleteSets(
      known === undefined ? [both] : [known, both],
    );
    const structs = new Map(
      [...deletes.clients].map(([client, ranges]) => [
        client,
        ranges.map(({ clock, len }) => ({ clock, end: clock + len })),
      ]),
    );
    this.gone.set(docGuid, {
      docGuid,
      update: new Uint8Array(),
      proof: { structs, deletes },
      sameDeletions: true,
      leftOut: [],
    });
  }

  typed(id: OwnEditId, update: Uint8Array, restored: true | undefined): void {
    const key = editKey(id);
    const known = this.edits.get(key);
    if (known === undefined || known.typed === null) {
      this.edits.set(key, {
        docGuid: id.docGuid,
        typed: update,
        restored:
          known?.restored === true || restored === true ? true : undefined,
        noted: true,
        placements: known?.placements ?? [],
      });
    } else if (!known.noted) {
      // Only an earlier run's journal has named this edit so far: the bytes
      // this run types stand, as they do without that note.
      this.edits.set(key, {
        ...known,
        typed: update,
        restored:
          known.restored === true || restored === true ? true : undefined,
        noted: true,
      });
    }
  }

  /**
   * Notes the places an earlier run of the app wrote to the device journal.
   * Idempotent by value so existing placement identities (and their refused
   * marks) are preserved; earlier entries stay ahead of this run's placements.
   */
  noteEarlier(
    id: OwnEditId,
    update: Uint8Array,
    restored: true | undefined,
    earlier: readonly OwnEditPlacement[],
  ): void {
    if (earlier.length === 0) return;
    const key = editKey(id);
    const known = this.edits.get(key);
    const existing = known?.placements ?? [];
    const existingEarlier = existing.filter((entry) => entry.earlier === true);
    const added = dedupeEarlier(existingEarlier, earlier);
    const nextRestored =
      known?.restored === true || restored === true ? true : undefined;
    const nextTyped = known?.typed ?? update;
    if (
      known !== undefined &&
      added.length === 0 &&
      known.typed === nextTyped &&
      known.restored === nextRestored
    )
      return;
    const thisRun = existing.filter((entry) => entry.earlier !== true);
    this.edits.set(key, {
      docGuid: id.docGuid,
      typed: nextTyped,
      restored: nextRestored,
      noted: known?.noted ?? false,
      placements: [...existingEarlier, ...added, ...thisRun],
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
      noted: true,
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

  /**
   * Whether a server shows all of an edit where it was placed in a later
   * document. Only for the edit exactly as it was typed, and only where the
   * placing wrote all of it and deleted as much.
   */
  arrivedAsPlaced(
    id: OwnEditId,
    typed: Uint8Array,
    arrived: Pick<ArrivedEdits, "has">,
  ): boolean {
    const edit = this.edits.get(editKey(id));
    if (edit === undefined) return false;
    const rawTyped = edit.typed;
    if (rawTyped === null || !sameBytes(rawTyped, typed)) return false;
    const typedProof = readBodyBatchProof(rawTyped);
    // An edit is typed under one Yjs client. Bytes of several are not one edit.
    if (typedProof.structs.size > 1) return false;
    const typedDeletes = deletedLength(typedProof);
    const isArrivedCopy = (placedIn: string, update: Uint8Array): boolean => {
      if (!writesAllOf(update, rawTyped, [])) return false;
      const proof = readBodyBatchProof(update);
      return (
        deletedLength(proof) === typedDeletes &&
        addsAnything(proof) &&
        arrived.has(placedIn, proof, () => update)
      );
    };
    for (const placedIn of new Set(
      edit.placements.map((entry) => entry.placedIn),
    )) {
      const concrete = edit.placements.filter(
        (entry) => entry.placedIn === placedIn && entry.kind !== "announced",
      );
      if (
        concrete.length === 0 ||
        concrete.some(({ kind }) => kind === "recognised")
      )
        continue;
      // Check each individual concrete placement first so a refused or stale
      // earlier update in the same document cannot poison a valid one.
      for (const entry of concrete) {
        if (entry.kind === "native") {
          if (
            addsAnything(typedProof) &&
            arrived.has(placedIn, typedProof, () => rawTyped)
          )
            return true;
        } else if (entry.kind === "translated") {
          if (isArrivedCopy(placedIn, entry.update)) return true;
        }
      }
      // Split-interval fallback: keep only translated parts that individually
      // arrived in `placedIn` before merging them.
      const arrivedParts = concrete.flatMap((entry) => {
        if (entry.kind !== "translated") return [];
        const proof = readBodyBatchProof(entry.update);
        return addsAnything(proof) &&
          arrived.has(placedIn, proof, () => entry.update)
          ? [entry.update]
          : [];
      });
      if (arrivedParts.length > 1) {
        const merged = Y.mergeUpdates(arrivedParts);
        if (isArrivedCopy(placedIn, merged)) return true;
      }
    }
    return false;
  }

  /** Pass 1 of `holdPlaced`: registers held deletions from all surviving placements. */
  holdPlacedHolds(arrived: Pick<ArrivedEdits, "hold">): void {
    for (const { typed, placements } of this.edits.values()) {
      for (const placement of placements) {
        if (placement.kind === "recognised") continue;
        if (placement.kind === "translated") {
          const { update } = placement;
          arrived.hold({ sourceDocGuid: placement.placedIn }, () =>
            readBodyBatchProof(update),
          );
        } else if (typed !== null) {
          arrived.hold({ sourceDocGuid: placement.placedIn }, () =>
            readBodyBatchProof(typed),
          );
        }
      }
    }
  }

  /**
   * Pass 2 of `holdPlaced`: asks of each edit an earlier run noted places
   * for what `OwedBodyWork` asks while it follows the edit, so the answer is
   * the same once that work is dropped. An `announced` place can show the
   * typed bytes; it can never show that nothing arrived.
   */
  settleEarlier(
    arrived: Pick<
      ArrivedEdits,
      "knows" | "showsAll" | "has" | "settle" | "doubt"
    >,
  ): void {
    for (const { docGuid, typed, placements } of this.edits.values()) {
      if (typed === null) continue;
      const earlier = placements.filter((entry) => entry.earlier === true);
      if (earlier.length === 0) continue;
      const shows = (placedIn: string, update: Uint8Array): boolean => {
        if (!arrived.knows(placedIn)) return false;
        const proof = readBodyBatchProof(update);
        return (
          addsAnything(proof) && arrived.has(placedIn, proof, () => update)
        );
      };
      if (
        shows(docGuid, typed) ||
        earlier.some(
          (entry) =>
            entry.kind !== "recognised" &&
            shows(
              entry.placedIn,
              entry.kind === "translated" ? entry.update : typed,
            ),
        )
      ) {
        arrived.settle(docGuid, readBodyBatchProof(typed));
      } else if (
        earlier.some(
          (entry) =>
            entry.kind === "announced" || !arrived.showsAll(entry.placedIn),
        )
      ) {
        arrived.doubt(docGuid);
      }
    }
  }

  /** The documents these edits were typed or placed in, earlier runs first. */
  documents(): string[] {
    const documents = new Set<string>();
    for (const { placements } of this.edits.values())
      for (const entry of placements)
        if (entry.earlier === true) documents.add(entry.placedIn);
    for (const { docGuid, placements } of this.edits.values()) {
      documents.add(docGuid);
      for (const entry of placements)
        if (entry.earlier !== true) documents.add(entry.placedIn);
    }
    for (const docGuid of this.gone.keys()) documents.add(docGuid);
    return [...documents];
  }

  /**
   * An earlier edit can fill the gaps between held deletions. A letter
   * left out by a translation was itself deleted in the typed document.
   * Defer to readPlaced if another placement could also contribute.
   */
  mayBridge(docGuid: string, required: DeletedRanges): boolean {
    const gone = this.gone.get(docGuid);
    if (gone && !containsDeleteRanges(required, gone.proof.deletes))
      return true;
    for (const edit of this.edits.values()) {
      if (edit.placements.some((entry) => entry.placedIn === docGuid))
        return true;
      if (
        edit.docGuid === docGuid &&
        edit.typed &&
        !containsDeleteRanges(required, Y.decodeUpdate(edit.typed).ds)
      )
        return true;
    }
    return false;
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
    const served: ServedCopies = (session) =>
      session === docGuid ? [holds] : (records.get(session) ?? []);
    const isTaken = (placement: OwnEditPlacement): boolean => {
      if (placement.kind !== "translated" || !this.refused.has(placement))
        return true;
      const { placedIn, update } = placement;
      const proof = readBodyBatchProof(update);
      return served(placedIn).some((copy) =>
        snapshotContainsBodyProof(copy, proof),
      );
    };
    const noted = [...this.edits].filter(([, edit]) => edit.noted);
    const deletions = deletionsOf(noted.map(([, edit]) => edit));
    const edits = noted.map(([key, edit]) =>
      copiesOf(
        {
          ...edit,
          placements: [
            ...edit.placements.filter(
              (placement) => placement.earlier !== true && isTaken(placement),
            ),
            ...(offered.get(key) ?? []),
          ],
        },
        deletions.get(edit.docGuid),
        served,
      ),
    );
    const arrived = new ArrivedEdits(records, null);
    for (const copy of edits.flat())
      if (copy.docGuid === docGuid || records.has(copy.docGuid))
        arrived.holdPlacing(copy.docGuid, () => copy.proof);
    const allHeld = holdsAll(
      holds,
      edits.flat().filter((copy) => copy.docGuid === docGuid),
    );
    // Undefined where neither the target nor a record names the copy.
    const isKept = (copy: OwnEditCopy): boolean | undefined => {
      if (!addsAnything(copy.proof)) return undefined;
      const naming = served(copy.docGuid).filter(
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

    const bySession = new Map<string, NamedCopy[]>();
    const lost: OwnEditCopy[] = [];
    for (const copies of edits) {
      const names = nameCopies(copies, docGuid, isKept);
      if (names === "lost") {
        lost.push(...copies);
        continue;
      }
      for (const name of names) {
        if (name.copy.docGuid === docGuid) continue;
        const session = bySession.get(name.copy.docGuid) ?? [];
        session.push(name);
        bySession.set(name.copy.docGuid, session);
      }
    }
    // First, as the oldest: the statement keeps the latest sessions.
    const goneOnly = new Map<string, NamedCopy[]>();
    for (const [session, copy] of this.gone) {
      if (session === docGuid) continue;
      const unrecorded = beyondRecords(copy, records.get(session) ?? []);
      if (unrecorded === null) continue;
      const name = { copy: unrecorded, deletions: true, leftOut: [] };
      const named = bySession.get(session);
      if (named === undefined) goneOnly.set(session, [name]);
      else named.push(name);
    }
    return [...goneOnly, ...bySession].flatMap(([session, copies]) => {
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
