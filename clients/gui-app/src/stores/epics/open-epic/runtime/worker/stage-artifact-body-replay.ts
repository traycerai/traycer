import {
  bodyBlockKeys,
  bodyChildIdentity,
  placeAuthoredBodyChanges,
  type ReplayBody,
} from "@/lib/editor/place-uncovered-body-changes";
import {
  BodyCarryStaging,
  completeUpdatesEqual,
  PassOutput,
  type BodyReplayBlocks,
  type HeldPlacement,
  type OwedBodyWork,
} from "./owed-body-work";
import { HeldBodyStates, type ReadBlockKeys } from "./held-body-states";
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
import {
  applyCanvasJson,
  canvasLayoutBoardsKey,
  canvasLayoutNotesKey,
  canvasLayoutPagesKey,
  canvasLayoutRootKey,
  type CanvasJsonV1,
  openCanvasLayout,
  projectCanvasJson,
  readCanvasLayout,
} from "@traycer/protocol/persistence/epic/canvas-layout";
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

function canvasReplayRoots(artifactId: string): string[] {
  return [
    canvasLayoutRootKey(artifactId),
    canvasLayoutPagesKey(artifactId),
    canvasLayoutBoardsKey(artifactId),
    canvasLayoutNotesKey(artifactId),
  ];
}

/** Stage a new-lineage edit without rebroadcasting old-lineage update bytes. */
export function stageArtifactBodyReplay(
  artifactId: string,
  fresh: Y.Doc,
  source: ArtifactBodyReplaySource,
  replay: readonly Uint8Array[] | BodyReplayBlocks,
): ArtifactBodyReplayPlacement {
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    try {
      Y.applyUpdate(base, source.baseUpdate);
      Y.applyUpdate(local, source.localUpdate);
      if (!("translated" in replay))
        for (const update of replay) Y.applyUpdate(local, update);
    } catch {
      return { kind: "unplaced" };
    }
    if (![base, local, fresh].every(hasCompleteHistory))
      return { kind: "unplaced" };
    const layoutRoots = canvasReplayRoots(artifactId);
    const bodyName = artifactBodyFragmentName(artifactId);
    const knownRoots = new Set([bodyName, ...layoutRoots]);
    if (
      [...base.share.keys(), ...local.share.keys()].some(
        (key) => !knownRoots.has(key),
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
      if (
        layoutRoots.some((key) => base.share.has(key) || local.share.has(key))
      ) {
        const previous = projectCanvasJson(
          readCanvasLayout(openCanvasLayout(base, artifactId)),
        );
        const edited = projectCanvasJson(
          readCanvasLayout(openCanvasLayout(local, artifactId)),
        );
        const destination = openCanvasLayout(fresh, artifactId);
        const seed = projectCanvasJson(readCanvasLayout(destination));
        const merged = mergeCanvasReplayOrder(previous, edited, seed);
        fresh.transact(() => {
          applyCanvasJson(destination, merged, {
            baseline: previous,
            protectedBoardPaths: [],
          });
        });
      }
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
    held: HeldPlacement;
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
      stageArtifactBodyReplay(input.key, candidate, remaining, blocks),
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

/** Place the immutable lineage cuts in authorship order in one detached seed. */
export function stageBodyObligation(
  input: BodyPlacementInput & {
    readonly authority?: Y.Snapshot | null;
    readonly sources: readonly OwedSource[];
    readonly edits: readonly OwedRendererEdit[];
  },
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
  const sourcePass = { staging, output: new PassOutput(), authority };
  const editPass = { staging, output: new PassOutput(), authority };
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
  const states = new HeldBodyStates(readHeldBlockKeys(input.key), {
    authority: head,
    start: head,
  });
  states.extend(
    ordered.map((item) =>
      "source" in item
        ? () => replaySource(item.source).replay
        : () =>
            item.edit.cut === undefined ? null : cuts.captureCut(item.edit.cut),
    ),
  );
  function placeSource(source: OwedSource, index: number): boolean {
    const { tail, prior, frames, replay } = replaySource(source);
    const staged = stageSingleCut(input, replay, sourcePass, {
      raw:
        frames.length === 0 && prior === null ? source.workerUpdate : undefined,
      binding: input.binding,
      held: { states, index },
    });
    for (const [index, edit] of tail.entries()) {
      rendererUpdates.push({
        cutId: source.cutId,
        sequences: [edit.sequence],
        update: edit.update,
        ...(index === 0 && prior !== null ? { basisUpdate: prior } : {}),
      });
    }
    return staged.wrote;
  }
  function placeEdit(edit: OwedRendererEdit, index: number): void {
    if (edit.cut === undefined) {
      staging.discardCandidate();
      Y.applyUpdate(fresh, edit.update);
      nativeEdits.push(edit.update);
      return;
    }
    const capture = cuts.captureCut(edit.cut);
    if (capture === null || input.work === null)
      throw new Error("The renderer's body edit is no longer owed");
    if (capture instanceof SequentialRendererCut) read.inspect([capture]);
    const staged = stageSingleCut(input, capture, editPass, {
      raw: edit.update,
      binding: edit.cut.binding,
      held: { states, index },
    });
    editsPlaced.wrote ||= staged.wrote;
  }
  try {
    for (const [index, item] of ordered.entries()) {
      if ("source" in item)
        wroteSource = placeSource(item.source, index) || wroteSource;
      else placeEdit(item.edit, index);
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
  return { update, completion };
}

function mergeCanvasReplayOrder(
  base: CanvasJsonV1,
  local: CanvasJsonV1,
  seed: CanvasJsonV1,
): CanvasJsonV1 {
  const pageOrder = replayOrder(pageIds(base), pageIds(local), pageIds(seed));
  const boardOrder = replayOrder(
    base.order ?? [],
    local.order ?? [],
    seed.order ?? [],
  );
  if (pageOrder === undefined && boardOrder === undefined) return local;

  const pagesById = new Map(
    [...(seed.pages ?? []), ...(local.pages ?? [])].map((page) => [
      page.id,
      page,
    ]),
  );
  return {
    ...local,
    pages:
      pageOrder === undefined
        ? local.pages
        : pageOrder.flatMap((id) => {
            const page = pagesById.get(id);
            return page === undefined ? [] : [page];
          }),
    order: boardOrder ?? local.order,
  };
}

function pageIds(canvas: CanvasJsonV1): string[] {
  return (canvas.pages ?? []).flatMap(({ id }) =>
    id === undefined ? [] : [id],
  );
}

function replayOrder(
  base: readonly string[],
  local: readonly string[],
  seed: readonly string[],
): string[] | undefined {
  if (
    local.length === base.length &&
    local.every((id, index) => id === base[index])
  ) {
    return undefined;
  }

  const baseIds = new Set(base);
  const localIds = new Set(local);
  const current = seed.filter((id) => !baseIds.has(id) || localIds.has(id));
  const seeded = new Set(current);
  const shared = base.filter((id) => localIds.has(id) && seeded.has(id));
  const ranks = new Map(shared.map((id, index) => [id, index]));
  const order = sharedSeedOrder(
    shared,
    local.filter((id) => ranks.has(id)),
    current.filter((id) => ranks.has(id)),
    ranks,
  );
  let next = 0;
  const placed = current.map((id) => (ranks.has(id) ? order[next++] : id));
  return insertAlongsideLocalAnchors(local, placed, seeded);
}

function insertAlongsideLocalAnchors(
  local: readonly string[],
  placed: readonly string[],
  seeded: ReadonlySet<string>,
): string[] {
  const after = new Map<string, string[]>();
  const leading: string[] = [];
  let additions = leading;
  for (const id of local) {
    if (seeded.has(id)) {
      additions = [];
      after.set(id, additions);
    } else {
      // Include seed-deleted IDs as candidates. Field reconciliation decides
      // whether a locally changed record earns restoration.
      additions.push(id);
    }
  }

  const firstAnchor = local.find((id) => seeded.has(id));
  const order = firstAnchor === undefined ? [...leading] : [];
  for (const id of placed) {
    if (id === firstAnchor) {
      for (const addition of leading) order.push(addition);
    }
    order.push(id);
    for (const addition of after.get(id) ?? []) order.push(addition);
  }
  return order;
}

function sharedSeedOrder(
  base: readonly string[],
  local: readonly string[],
  seed: readonly string[],
  ranks: ReadonlyMap<string, number>,
): string[] {
  const order: string[] = [];
  let start = 0;
  let localEnd = -1;
  let seedEnd = -1;
  let localChanged = false;

  // A common boundary closes a span once both orders have emitted all IDs
  // through that base position. Overlapping reorder spans therefore close
  // together and take the later local order. Seed-only spans keep seed order.
  for (let index = 0; index < base.length; index++) {
    localEnd = Math.max(localEnd, ranks.get(local[index]) ?? index);
    seedEnd = Math.max(seedEnd, ranks.get(seed[index]) ?? index);
    localChanged ||= local[index] !== base[index];
    if (localEnd !== index || seedEnd !== index) continue;
    const chosen = localChanged ? local : seed;
    for (let offset = start; offset <= index; offset++)
      order.push(chosen[offset]);
    start = index + 1;
    localChanged = false;
  }
  return order;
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

/** The writer's body blocks as placement compares them, for a staging pass. */
export function readHeldBlockKeys(artifactId: string): ReadBlockKeys {
  const bodyName = artifactBodyFragmentName(artifactId);
  return (doc) => {
    if (!hasCompleteHistory(doc) || !doc.share.has(bodyName)) return null;
    const body = readReplayBody(doc, bodyName, artifactReplaySchema);
    return body === null ? null : bodyBlockKeys(body);
  };
}

// This proof is deliberately limited to pure Markdown. Any canvas or other
// root may carry work outside the body fragment and uses ordinary staging.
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
  readonly canvas: CanvasJsonV1 | null;
  readonly snapshot: Y.Snapshot;
}

export function readArtifactBodyReplayProof(
  doc: Y.Doc,
  artifactId: string,
): ArtifactBodyReplayProof | null {
  if (!hasCompleteHistory(doc)) return null;
  const bodyName = artifactBodyFragmentName(artifactId);
  if (doc.share.size === 1 && doc.share.has(bodyName)) {
    const markdown = readMarkdownBodyProof(doc, bodyName);
    return markdown === null ? null : { ...markdown, canvas: null };
  }
  const layoutRoots = canvasReplayRoots(artifactId);
  const knownRoots = new Set([bodyName, ...layoutRoots]);
  if ([...doc.share.keys()].some((key) => !knownRoots.has(key))) return null;
  const body = doc.share.has(bodyName)
    ? readReplayBody(doc, bodyName, artifactProofSchema)
    : undefined;
  if (body === null) return null;
  const canvas = layoutRoots.some((key) => doc.share.has(key))
    ? projectCanvasJson(readCanvasLayout(openCanvasLayout(doc, artifactId)))
    : null;
  return { body: body?.doc ?? null, canvas, snapshot: Y.snapshot(doc) };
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
        later: undefined,
        last: undefined,
        served: undefined,
      },
    );
    shadow.transact(() => {
      writeBodyChildren(
        artifactReplaySchema,
        seed.fragment,
        placement,
        blocks?.translated,
      );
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
