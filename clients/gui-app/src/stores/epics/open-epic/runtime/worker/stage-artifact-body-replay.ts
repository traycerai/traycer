import {
  bodyChildIdentity,
  placeAuthoredBodyChanges,
  type ReplayBody,
} from "@/lib/editor/place-uncovered-body-changes";
import {
  authoredUpdate,
  BodyCarryAttempt,
  BodyCarryStaging,
  completeUpdatesEqual,
  PassOutput,
  type BodyReplayBlocks,
  type OwedBodyWork,
  type RefusedEdit,
} from "./owed-body-work";
import { intersectRanges, readBodyBatchProof } from "../body-update-coverage";
import {
  ArrivedEdits,
  withoutNothing,
  NO_SESSION_RECORDS,
  type SessionRecords,
  type UnansweredDeletes,
} from "../session-records";
import { ServedBody } from "./served-body";
import { checkedPlacing } from "../held-deletion";
import { statePlacing } from "./own-body-edits";
import { BodyCarrySourceReader } from "./body-carry-source-reader";
import {
  AcknowledgedBodyCutReader,
  SequentialRendererCut,
} from "./renderer-body-cut";
import { writeBodyChildren } from "./write-body-splices";
import {
  artifactProofSchema,
  artifactReplaySchema,
} from "./artifact-replay-schema";
import {
  readArtifactDocument,
  undeclaredArtifactContent,
} from "@/editor-core/read-artifact-document";
import {
  Fragment,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import type {
  ArtifactBodyReplaySource,
  BodyTarget,
  CutId,
  OwedSource,
  ReplayCompletion,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  OwedRendererEdit,
  StagedBodySettlement,
} from "./named-body-obligations";

type ArtifactBodyReplayPlacement =
  | { readonly kind: "placed"; readonly update: Uint8Array | null }
  | { readonly kind: "unplaced" };

/** Reads `update` into `doc`, without what the writer typed and took back. */
function readWithout(
  doc: Y.Doc,
  update: Uint8Array,
  unanswered: UnansweredDeletes | undefined,
): void {
  const takenBack = unanswered?.takenBack;
  if (!takenBack?.clients.size) {
    Y.applyUpdate(doc, update);
    return;
  }
  const whole = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(whole, update);
    const { sv, ds } = Y.snapshot(whole);
    const gone = Y.createDeleteSet();
    for (const [client, ranges] of takenBack.clients) {
      const there = [{ clock: 0, len: sv.get(client) ?? 0 }];
      const deleted = intersectRanges(ranges, there);
      if (deleted.length > 0) gone.clients.set(client, deleted);
    }
    Y.createDocFromSnapshot(
      whole,
      Y.createSnapshot(Y.mergeDeleteSets([ds, gone]), sv),
      doc,
    );
  } finally {
    whole.destroy();
  }
}

/** Stage a new-lineage edit without rebroadcasting old-lineage update bytes. */
export function stageArtifactBodyReplay(
  artifactId: string,
  fresh: Y.Doc,
  source: ArtifactBodyReplaySource,
  replay: readonly Uint8Array[] | BodyReplayBlocks,
): ArtifactBodyReplayPlacement {
  const unanswered = "translated" in replay ? replay.unanswered : undefined;
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    try {
      readWithout(base, source.baseUpdate, unanswered);
      readWithout(local, source.localUpdate, unanswered);
      if (!("translated" in replay))
        for (const update of replay) Y.applyUpdate(local, update);
    } catch {
      return { kind: "unplaced" };
    }
    if (![base, local, fresh].every(hasCompleteHistory))
      return { kind: "unplaced" };
    const bodyName = artifactBodyFragmentName(artifactId);
    if (
      [...base.share.keys(), ...local.share.keys()].some(
        (key) => key !== bodyName,
      )
    ) {
      return { kind: "unplaced" };
    }
    // Without the full authored basis, absent element IDs do not prove a deletion.
    if (
      (base.share.has(bodyName) || local.share.has(bodyName)) &&
      !Y.snapshotContainsUpdate(Y.snapshot(local), source.baseUpdate)
    )
      return { kind: "unplaced" };
    const applyMarkdown =
      base.share.has(bodyName) || local.share.has(bodyName)
        ? prepareMarkdownPlacement({
            base,
            local,
            fresh,
            bodyName,
            blocks: "translated" in replay ? replay : undefined,
          })
        : undefined;
    if (applyMarkdown === null) return { kind: "unplaced" };

    const updates: Uint8Array[] = [];
    const record = (update: Uint8Array): void => {
      updates.push(update);
    };
    fresh.on("update", record);
    try {
      applyMarkdown?.();
    } finally {
      fresh.off("update", record);
    }
    return {
      kind: "placed",
      update: updates.length === 0 ? null : Y.mergeUpdates(updates),
    };
  } finally {
    base.destroy();
    local.destroy();
  }
}

function groupRendererEdits(
  target: BodyTarget,
  sources: readonly OwedSource[],
  edits: readonly OwedRendererEdit[],
) {
  const cutByAttachment = new Map(
    sources.flatMap((source) =>
      source.sourceAttachment === undefined
        ? []
        : [[source.sourceAttachment, source.cutId] as const],
    ),
  );
  const legacyCuts = new Map(
    sources
      .filter((source) => source.sourceAttachment === undefined)
      .map((source) => [source.sourceDocGuid, source.cutId]),
  );
  const tailByCut = new Map<CutId, OwedRendererEdit[]>();
  const standalone: OwedRendererEdit[] = [];
  for (const edit of edits) {
    if (
      edit.cut !== undefined ||
      edit.source.attachment === target.attachment
    ) {
      standalone.push(edit);
      continue;
    }
    const cut =
      cutByAttachment.get(edit.source.attachment) ??
      legacyCuts.get(edit.source.docGuid);
    if (cut === undefined)
      throw new Error("No captured body basis for this local edit");
    const tail = tailByCut.get(cut) ?? [];
    tail.push(edit);
    tailByCut.set(cut, tail);
  }
  return { tailByCut, standalone };
}

/** Renderer tail frames can depend on a translated item installed in their source attachment. */
function previousPlacementFor(
  source: OwedSource,
  previous: StagedBodySettlement | null,
): Uint8Array | null {
  if (previous === null || previous.completion.placement.kind !== "write")
    return null;
  const target = previous.completion.target;
  if (target.docGuid !== source.sourceDocGuid) return null;
  if (
    source.sourceAttachment !== undefined &&
    source.sourceAttachment !== target.attachment
  )
    return null;
  const bytes = previous.completion.placement.carriedUpdate;
  return bytes === undefined ? previous.update : bytes;
}

function sourceWithTail(
  source: OwedSource,
  tail: readonly Uint8Array[],
  basis: Uint8Array | null,
): ArtifactBodyReplaySource {
  const baseUpdate =
    basis === null
      ? source.baseUpdate
      : Y.mergeUpdates([source.baseUpdate, basis]);
  const frames = basis === null ? tail : [basis, ...tail];
  const localUpdate =
    frames.length === 0
      ? source.localUpdate
      : Y.mergeUpdates([source.localUpdate, ...frames]);
  return { ...source, baseUpdate, localUpdate };
}

interface BodyPlacementInput {
  readonly key: string;
  readonly fresh: Y.Doc;
  readonly target: BodyTarget;
  readonly work: OwedBodyWork | null;
  readonly binding?: string;
  readonly previous: StagedBodySettlement | null;
}
/** One pass over `fresh`: its candidate, settled predecessors and read sources. */
interface BodyPlacementPass {
  readonly attempt?: BodyCarryAttempt | undefined;
  readonly staging: BodyCarryStaging;
  readonly output: PassOutput;
  readonly authority: Y.Snapshot | null;
}

function stageSingleCut(
  input: BodyPlacementInput,
  source: ArtifactBodyReplaySource,
  pass: BodyPlacementPass,
  owner: {
    raw: Uint8Array | undefined;
    binding: string | undefined;
    served: ServedBody;
    unanswered: UnansweredDeletes | undefined;
  },
) {
  if (input.work === null) {
    if (!completeUpdatesEqual(source.baseUpdate, source.localUpdate))
      throw new Error("The owed body changes have no registry owner");
    return { wrote: false, covered: false };
  }
  const placed = input.work.place(
    input.fresh,
    source,
    (remaining, candidate, blocks) =>
      stageArtifactBodyReplay(input.key, candidate, remaining, {
        ...blocks,
        keepAuthoredRanges: pass.attempt !== undefined,
      }),
    {
      readSource: (doc) =>
        readArtifactBodyReplayProof(doc, input.key)?.snapshot ?? null,
      ...owner,
      ...pass,
    },
  );
  if (placed.kind === "unplaced")
    throw new Error("Could not place the owed body changes");
  return placed;
}

interface BodyObligation extends BodyPlacementInput {
  readonly authority?: Y.Snapshot | null;
  readonly records?: SessionRecords | undefined;
  /** The server refused what was last placed on this document. */
  readonly refused?: boolean | undefined;
  /** The position the server named for the copy `fresh` was read from. */
  readonly publishedSeq?: number | undefined;
  readonly sources: readonly OwedSource[];
  readonly edits: readonly OwedRendererEdit[];
}

/** What the records and the document itself say of the edits owed to it. */
function readArrivedEdits(
  { records, target, sources, edits, work }: BodyObligation,
  refused: readonly RefusedEdit[],
  head: Y.Snapshot,
  updateOf: (source: OwedSource) => Uint8Array,
): ArrivedEdits {
  const arrived = new ArrivedEdits(records ?? NO_SESSION_RECORDS, {
    docGuid: target.docGuid,
    holds: head,
  });
  for (const source of sources)
    arrived.hold(source, () => readBodyBatchProof(updateOf(source)));
  for (const { source, raw } of refused)
    arrived.hold(source, () => readBodyBatchProof(authoredUpdate(source, raw)));
  for (const { source, sequence, update, cut } of edits) {
    const basis = cut?.readHeld?.()?.basis;
    arrived.hold(
      {
        sourceDocGuid: source.docGuid,
        restored: basis?.restored,
        knownSeq: basis?.knownSeq,
        includedLocalSequence: sequence,
        get localUpdate() {
          return cut?.capture()?.localUpdate;
        },
      },
      () => readBodyBatchProof(update),
    );
  }
  work?.holdPlaced(arrived);
  return arrived;
}

/** The edits of a refused placing that `head` does not hold. */
function takeRefusedEdits(
  { refused, work, target }: BodyObligation,
  head: Y.Snapshot,
): readonly RefusedEdit[] {
  if (refused !== true || work === null) return [];
  work.refusePlaced(target.docGuid, head);
  return work.refusedEdits(target.docGuid);
}

/** What goes with `update` about the edits it places, once they are in `fresh`. */
function statementOf(
  { work, fresh, target, publishedSeq, records }: BodyObligation,
  update: Uint8Array,
  attempt: BodyCarryAttempt | undefined,
): Pick<ReplayCompletion, "placed"> {
  if (update.byteLength === 0 || work === null) return {};
  const placed = statePlacing(publishedSeq, () =>
    work.readPlaced(fresh, target.docGuid, {
      records: records ?? NO_SESSION_RECORDS,
      attempt,
    }),
  );
  return placed === undefined ? {} : { placed };
}

/** Place the immutable lineage cuts in authorship order in one detached seed. */
export function stageBodyObligation(
  input: BodyObligation,
): StagedBodySettlement | null {
  const { records, target, sources, edits, publishedSeq } = input;
  if (!records?.opening) return stageOnSeed(input, undefined);
  // Do not make a tentative deletion visible, or record it for a future
  // attempt, until the statement for these exact bytes proves it.
  if (
    !input.refused &&
    publishedSeq === records.heldSince &&
    sources.length === 0
  ) {
    const fresh = new Y.Doc({ gc: input.fresh.gc });
    try {
      Y.applyUpdate(fresh, Y.encodeStateAsUpdate(input.fresh));
      const attempt = new BodyCarryAttempt();
      const staged = stageOnSeed({ ...input, fresh }, attempt);
      const placed = checkedPlacing(
        records,
        target.docGuid,
        edits.map(({ source, cut, update }) => {
          const basis = cut?.readHeld?.()?.basis;
          return {
            docGuid: source.docGuid,
            knownSeq: basis?.knownSeq,
            restored: basis?.restored,
            update,
          };
        }),
        staged?.completion.placed,
      );
      if (staged && placed) {
        Y.applyUpdate(input.fresh, staged.update);
        staged.receipts?.include(attempt.note());
        attempt.offered();
        return { ...staged, completion: { ...staged.completion, placed } };
      }
    } finally {
      fresh.destroy();
    }
  }
  return stageOnSeed({ ...input, records: withoutNothing(records) }, undefined);
}

function stageOnSeed(
  input: BodyObligation,
  attempt: BodyCarryAttempt | undefined,
): StagedBodySettlement | null {
  const { fresh, target, sources, edits, previous } = input;
  assertCompleteReplayHistory(fresh);
  const { tailByCut, standalone } = groupRendererEdits(target, sources, edits);
  if (sources.length === 0 && standalone.length === 0) return null;
  const authority =
    input.authority === undefined ? Y.snapshot(fresh) : input.authority;
  const ordered = [
    ...sources.map((source) => ({
      sequence: source.includedLocalSequence,
      source,
    })),
    ...standalone.map((edit) => ({ sequence: edit.sequence, edit })),
  ].sort((left, right) => left.sequence - right.sequence);
  const rendererUpdates: NonNullable<
    ReplayCompletion["rendererUpdates"]
  >[number][] = [];
  const nativeEdits: Uint8Array[] = [];
  const editsPlaced = { wrote: false };
  let wroteSource = false;
  const cuts = new AcknowledgedBodyCutReader();
  const read = new BodyCarrySourceReader(input.key);
  const staging = new BodyCarryStaging(
    fresh,
    read.intervals,
    target.docGuid,
    true,
  );
  const sourcePass = { staging, output: new PassOutput(), authority, attempt };
  const editPass = { staging, output: new PassOutput(), authority, attempt };

  const replaySource = (source: OwedSource) => {
    const tail = tailByCut.get(source.cutId) ?? [];
    const prior = previousPlacementFor(source, previous);
    const frames = tail.map((edit) => edit.update);
    return {
      tail,
      prior,
      frames,
      replay: sourceWithTail(source, frames, prior),
    };
  };
  const head = Y.snapshot(fresh);
  const served = new ServedBody({ authority: head, start: head });
  const refused = takeRefusedEdits(input, head);
  const arrived = readArrivedEdits(input, refused, head, (source) =>
    authoredUpdate(replaySource(source).replay, undefined),
  );
  function placeSource(source: OwedSource): boolean {
    const { tail, prior, frames, replay } = replaySource(source);
    const raw =
      frames.length === 0 && prior === null ? source.workerUpdate : undefined;
    const hasArrived =
      input.work?.hasArrived(
        input.binding,
        replay,
        { raw, typed: undefined },
        arrived,
      ) === true;
    const wrote =
      !hasArrived &&
      stageSingleCut(input, replay, sourcePass, {
        raw,
        binding: input.binding,
        served,
        unanswered: arrived.unansweredDeletes(source.sourceDocGuid),
      }).wrote;
    for (const [index, edit] of tail.entries()) {
      rendererUpdates.push({
        cutId: source.cutId,
        sequences: [edit.sequence],
        update: edit.update,
        ...(index === 0 && prior !== null ? { basisUpdate: prior } : {}),
      });
    }
    return wrote;
  }
  /** What was typed since a refused placing was typed on the edits in it. */
  function placeRefused(): void {
    for (const { binding, source, raw } of refused) {
      if (
        input.work?.hasArrived(
          binding,
          source,
          { raw, typed: raw },
          arrived,
        ) === true
      )
        continue;
      const staged = stageSingleCut(input, source, editPass, {
        raw,
        binding,
        served,
        unanswered: arrived.unansweredDeletes(source.sourceDocGuid),
      });
      editsPlaced.wrote ||= staged.wrote;
    }
  }
  function placeEdit(edit: OwedRendererEdit): void {
    if (edit.cut === undefined) {
      staging.discardCandidate();
      Y.applyUpdate(fresh, edit.update);
      nativeEdits.push(edit.update);
      return;
    }
    const capture = cuts.captureCut(edit.cut);
    if (capture === null || input.work === null)
      throw new Error("The renderer's body edit is no longer owed");
    const { binding } = edit.cut;
    input.work.noteTyped(binding, capture, edit.update);
    if (
      input.work.hasArrived(
        binding,
        capture,
        { raw: edit.update, typed: edit.update },
        arrived,
      )
    )
      return;
    if (capture instanceof SequentialRendererCut) read.inspect([capture]);
    const staged = stageSingleCut(input, capture, editPass, {
      raw: edit.update,
      binding,
      served,
      unanswered: arrived.unansweredDeletes(edit.source.docGuid),
    });
    editsPlaced.wrote ||= staged.wrote;
  }
  try {
    placeRefused();
    for (const item of ordered) {
      if ("source" in item)
        wroteSource = placeSource(item.source) || wroteSource;
      else placeEdit(item.edit);
    }
  } finally {
    staging.discardCandidate();
    cuts.destroy();
    read.destroy();
  }
  assertCompleteReplayHistory(fresh);
  const wroteEdits = editsPlaced.wrote || nativeEdits.length > 0;
  const carriedUpdate =
    (wroteSource || wroteEdits) && sourcePass.output.size > 0
      ? sourcePass.output.merged([])
      : null;
  const update =
    !wroteEdits && carriedUpdate === null
      ? new Uint8Array()
      : editPass.output.merged([
          ...nativeEdits,
          ...(carriedUpdate === null ? [] : [carriedUpdate]),
        ]);
  const completion: ReplayCompletion = {
    id: crypto.randomUUID(),
    target,
    ...statementOf(input, update, attempt),
    sources: sources.map((source) => ({
      cutId: source.cutId,
      throughLocalSequence: source.includedLocalSequence,
    })),
    rendererSequences: [
      ...rendererUpdates.flatMap(({ sequences }) => sequences),
      ...standalone.map(({ sequence }) => sequence),
    ],
    rendererUpdates,
    placement:
      update.byteLength === 0
        ? {
            kind: "equal",
            comparedViewSnapshot: Y.encodeSnapshot(Y.snapshot(fresh)),
          }
        : {
            kind: "write",
            ...(standalone.length === 0 ? {} : { carriedUpdate }),
          },
  };
  editPass.output.receipts.include(sourcePass.output.receipts);
  return { update, completion, receipts: editPass.output.receipts };
}

function hasCompleteHistory(doc: Y.Doc): boolean {
  return doc.store.pendingStructs === null && doc.store.pendingDs === null;
}

function assertCompleteReplayHistory(doc: Y.Doc): void {
  if (!hasCompleteHistory(doc)) {
    throw new Error("Cannot stage replay against an incomplete body history");
  }
}

/** Called after the last mutation of a detached candidate carrying owed work. */
export function assertOwedBodyCandidateCanInstall(
  artifactId: string,
  doc: Y.Doc,
): void {
  assertCompleteReplayHistory(doc);
  const bodyName = artifactBodyFragmentName(artifactId);
  if (!doc.share.has(bodyName)) return;
  if (readReplayBody(doc, bodyName, artifactReplaySchema) === null) {
    throw new Error("Cannot decode the body seed without changing it");
  }
}

/**
 * The first node or mark in `update`'s body that the replay schema does not
 * declare, named for a person to read, or null when every element is
 * declared or the update is not a whole history.
 *
 * Content that is declared but still unreadable is not reported here. Only
 * content this app version can never read is, and no later attempt reads it
 * either, so the caller can stop reporting progress and say so.
 */
export function findUndeclaredBodyContent(
  artifactId: string,
  update: Uint8Array,
): string | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return undeclaredBodyContentInDoc(artifactId, doc);
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

export function undeclaredBodyContentInDoc(
  artifactId: string,
  doc: Y.Doc,
): string | null {
  if (!hasCompleteHistory(doc)) return null;
  const bodyName = artifactBodyFragmentName(artifactId);
  if (!doc.share.has(bodyName)) return null;
  return undeclaredArtifactContent(
    doc.getXmlFragment(bodyName),
    artifactReplaySchema,
  );
}

/**
 * Reads a persisted body with `schema`, or returns null. Placement and
 * write-back read with `artifactReplaySchema`; a proof reads with
 * `artifactProofSchema`, which has the same nodes and marks.
 *
 * A body holding a node or mark the replay schema does not declare is
 * refused. It is never read without that element. Reading it without the
 * element would let a write-back, a placement or a coverage proof remove the
 * element from the body. So every proof is null, no placement is made, and a
 * takeover holds the body until it can be read. Keeping the host contract
 * complete is what keeps a host-written body readable. See
 * `artifact-replay-schema.ts`.
 */
function readReplayBody(
  doc: Y.Doc,
  bodyName: string,
  schema: Schema,
): ReplayBody | null {
  const values = new Map<
    Y.XmlElement | Y.XmlText,
    ProseMirrorNode | Fragment
  >();
  try {
    const fragment = doc.getXmlFragment(bodyName);
    const root = readArtifactDocument(fragment, schema, {
      trackNode: (element, node) => {
        values.set(element, node);
      },
      trackText: (text, nodes) => values.set(text, Fragment.fromArray(nodes)),
      // Replay writes the decoded document back. An element left out of it
      // would be deleted from the body, so every element must decode.
      omitElements: new Set(),
    });
    return { doc: root, fragment, values };
  } catch {
    return null;
  }
}

// This proof is deliberately limited to pure Markdown. Any other root may
// carry work outside the body fragment and uses ordinary staging.
// A proof's body is read with `artifactProofSchema`: it holds what the host
// keeps of the body, and only that is compared.
export interface MarkdownBodyProof {
  readonly body: ProseMirrorNode;
  readonly snapshot: Y.Snapshot;
}

export function readMarkdownBodyProof(
  doc: Y.Doc,
  bodyName: string,
): MarkdownBodyProof | null {
  if (
    !hasCompleteHistory(doc) ||
    doc.share.size !== 1 ||
    !doc.share.has(bodyName)
  )
    return null;
  const body = readReplayBody(doc, bodyName, artifactProofSchema);
  return body === null ? null : { body: body.doc, snapshot: Y.snapshot(doc) };
}

export interface ArtifactBodyReplayProof {
  readonly body: ProseMirrorNode | null;
  readonly snapshot: Y.Snapshot;
}

export function readArtifactBodyReplayProof(
  doc: Y.Doc,
  artifactId: string,
): ArtifactBodyReplayProof | null {
  // Without its beginning a history may name no root either.
  if (!hasCompleteHistory(doc)) return null;
  // A body nothing has written to yet has no root at all.
  if (doc.share.size === 0) return { body: null, snapshot: Y.snapshot(doc) };
  return readMarkdownBodyProof(doc, artifactBodyFragmentName(artifactId));
}

// An empty source fragment has no child ID. Reuse the binding's existing
// write correspondence to remember which destination blank replay created.
const emptyBodySlot = "";

function removeReplayedBlank(fragment: Y.XmlFragment, id: string): void {
  const index = fragment
    .toArray()
    .findIndex(
      (child) =>
        child instanceof Y.XmlElement &&
        child.nodeName === "paragraph" &&
        child.length === 0 &&
        Object.keys(child.getAttributes()).length === 0 &&
        bodyChildIdentity(child) === id,
    );
  if (index !== -1) fragment.delete(index, 1);
}

function prepareMarkdownPlacement({
  base,
  local,
  fresh,
  bodyName,
  blocks,
}: {
  readonly base: Y.Doc;
  readonly local: Y.Doc;
  readonly fresh: Y.Doc;
  readonly bodyName: string;
  readonly blocks: BodyReplayBlocks | undefined;
}): (() => void) | null {
  const original = readReplayBody(base, bodyName, artifactReplaySchema);
  const edited = readReplayBody(local, bodyName, artifactReplaySchema);
  if (original === null || edited === null) return null;
  const shadow = new Y.Doc();
  try {
    Y.applyUpdate(shadow, Y.encodeStateAsUpdate(fresh));
    // Set after loading the candidate, which may already hold this client's
    // earlier translations, so Yjs never sees its own id arrive remotely.
    if (blocks?.client !== undefined) shadow.clientID = blocks.client;
    const priorBlank = blocks?.previous.get(emptyBodySlot);
    if (
      priorBlank?.kind === "write" &&
      edited.doc.childCount > 0 &&
      !edited.doc.eq(original.doc)
    )
      removeReplayedBlank(shadow.getXmlFragment(bodyName), priorBlank.id);
    const seed = readReplayBody(shadow, bodyName, artifactReplaySchema);
    if (seed === null) return null;
    const placement = placeAuthoredBodyChanges(
      original,
      edited,
      seed,
      blocks ?? {
        previous: undefined,
        served: undefined,
        unanswered: undefined,
      },
    );
    shadow.transact(() => {
      writeBodyChildren(artifactReplaySchema, seed.fragment, placement, {
        translated: blocks?.translated,
        keepAuthoredRanges: blocks?.keepAuthoredRanges === true,
      });
      // A held deletion can remove every block. Persist the editor's empty
      // paragraph when no peer content survived the placement.
      if (seed.fragment.length === 0) {
        const blank = new Y.XmlElement("paragraph");
        seed.fragment.insert(0, [blank]);
        blocks?.translated.set(emptyBodySlot, {
          id: bodyChildIdentity(blank),
          kind: "write",
        });
      }
    });
    if (readReplayBody(shadow, bodyName, artifactReplaySchema) === null)
      return null;
    const update = Y.encodeStateAsUpdate(shadow, Y.encodeStateVector(fresh));
    return () => Y.applyUpdate(fresh, update);
  } catch {
    return null;
  } finally {
    shadow.destroy();
  }
}
