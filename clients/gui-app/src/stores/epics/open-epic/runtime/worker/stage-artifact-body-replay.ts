import {
  placeAuthoredBodyChanges,
  type ProvedBodyPlacement,
  type ReplayBody,
} from "@/lib/editor/place-uncovered-body-changes";
import { snapshotContainsSnapshot } from "../body-update-coverage";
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
  BodyTarget,
  CutId,
  OwedSource,
  ReplayCompletion,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  OwedRendererEdit,
  StagedBodySettlement,
} from "./named-body-obligations";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";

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
  tail: readonly Uint8Array[],
): ArtifactBodyReplayPlacement {
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    try {
      Y.applyUpdate(base, source.baseUpdate);
      Y.applyUpdate(local, source.localUpdate);
      for (const update of tail) Y.applyUpdate(local, update);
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
        ? prepareMarkdownPlacement({ base, local, fresh, bodyName })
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

/** Stage a carry whose source coverage was proved by the held-window rule. */
export function stageProvedBodyReplay(
  artifactId: string,
  fresh: Y.Doc,
  source: ArtifactBodyReplaySource,
  _placement: ProvedBodyPlacement,
): ArtifactBodyReplayPlacement {
  return stageArtifactBodyReplay(artifactId, fresh, source, []);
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
  const native: OwedRendererEdit[] = [];
  for (const edit of edits) {
    if (edit.source.attachment === target.attachment) {
      native.push(edit);
      continue;
    }
    const cut =
      cutByAttachment.get(edit.source.attachment) ??
      legacyCuts.get(edit.source.docGuid);
    if (cut === undefined) {
      throw new Error(
        "The worker did not retain the body basis for a local edit",
      );
    }
    const tail = tailByCut.get(cut) ?? [];
    tail.push(edit);
    tailByCut.set(cut, tail);
  }
  return { tailByCut, native };
}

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

interface NamedTranslation {
  readonly targetGuid: string;
  readonly source: OwedSource;
  readonly basis: Y.Snapshot;
  readonly after: Y.Snapshot;
  readonly endpoint: Uint8Array;
  readonly written: Uint8Array | null;
}

/** Keep the possible writes of this live pending room across speculative grants.
 * Only histories actually present in the next seed prove placement. */
const stagedTranslations = new WeakMap<
  StagedBodySettlement,
  readonly NamedTranslation[]
>();

export function equalReplayBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((byte, index) => byte === right[index]))
  );
}

function sameArchive(prior: OwedSource, current: OwedSource): boolean {
  return (
    prior.sourceDocGuid === current.sourceDocGuid &&
    (prior.cutId === current.cutId ||
      (prior.sourceAttachment !== undefined &&
        prior.sourceAttachment === current.sourceAttachment &&
        prior.includedLocalSequence <= current.includedLocalSequence))
  );
}

function stageNamedSource(input: {
  key: string;
  fresh: Y.Doc;
  targetGuid: string;
  source: OwedSource;
  endpoint: Uint8Array;
  translations: NamedTranslation[];
}) {
  const { key, fresh, targetGuid, source, endpoint, translations } = input;
  const basis = Y.snapshot(fresh);
  const candidates = translations.filter(
    (prior) =>
      prior.targetGuid === targetGuid && sameArchive(prior.source, source),
  );
  const sameEndpoint = (prior: NamedTranslation) =>
    equalReplayBytes(prior.endpoint, endpoint);
  const cached = candidates.findLast(
    (prior) =>
      Y.equalSnapshots(basis, prior.basis) &&
      equalReplayBytes(source.baseUpdate, prior.source.baseUpdate) &&
      sameEndpoint(prior),
  );
  if (cached !== undefined) {
    if (cached.written !== null) Y.applyUpdate(fresh, cached.written);
    return { written: cached.written, covered: null };
  }
  const prior = candidates.findLast((candidate) =>
    snapshotContainsSnapshot(basis, candidate.after),
  );
  const placed = stageArtifactBodyReplay(
    key,
    fresh,
    {
      ...source,
      baseUpdate:
        prior === undefined
          ? source.baseUpdate
          : Y.mergeUpdates([source.baseUpdate, prior.endpoint]),
      localUpdate: endpoint,
    },
    [],
  );
  if (placed.kind === "unplaced")
    throw new Error("Could not place the owed body changes");
  const covered = prior?.written ?? null;
  if (placed.update !== null || prior === undefined || !sameEndpoint(prior)) {
    const written =
      placed.update !== null && covered !== null
        ? Y.mergeUpdates([covered, placed.update])
        : (placed.update ?? covered);
    translations.push({
      targetGuid,
      source,
      basis,
      after: Y.snapshot(fresh),
      endpoint,
      written,
    });
  }
  return { written: placed.update, covered };
}

function stageOriginalBodyCuts(
  key: string,
  fresh: Y.Doc,
  sources: readonly OwedSource[],
  input: Readonly<{
    tailByCut: ReadonlyMap<CutId, readonly OwedRendererEdit[]>;
    previous: StagedBodySettlement | null;
    targetGuid: string;
    translations: NamedTranslation[];
  }>,
) {
  const updates: Uint8Array[] = [];
  const coveredBytes: Uint8Array[] = [];
  const rendererUpdates: NonNullable<
    ReplayCompletion["rendererUpdates"]
  >[number][] = [];
  for (const source of sources) {
    const tail = input.tailByCut.get(source.cutId) ?? [];
    const priorBytes = previousPlacementFor(source, input.previous);
    const authored =
      priorBytes === null
        ? source
        : {
            ...source,
            baseUpdate: Y.mergeUpdates([source.baseUpdate, priorBytes]),
            localUpdate: Y.mergeUpdates([source.localUpdate, priorBytes]),
          };
    const raw = tail.map((edit) => edit.update);
    const endpoint =
      raw.length === 0
        ? authored.localUpdate
        : Y.mergeUpdates([authored.localUpdate, ...raw]);
    const placed = stageNamedSource({
      key,
      fresh,
      targetGuid: input.targetGuid,
      source: authored,
      endpoint,
      translations: input.translations,
    });
    if (placed.written !== null) updates.push(placed.written);
    if (placed.covered !== null) coveredBytes.push(placed.covered);
    if (raw.length > 0) {
      rendererUpdates.push({
        cutId: source.cutId,
        sequences: tail.map((edit) => edit.sequence),
        update: raw.length === 1 ? raw[0] : Y.mergeUpdates(raw),
        ...(priorBytes === null ? {} : { basisUpdate: priorBytes }),
      });
    }
  }
  return {
    coveredBytes,
    carriedUpdate: updates.length === 0 ? null : Y.mergeUpdates(updates),
    rendererUpdates,
  };
}

/** Place the immutable lineage cuts in authorship order in one detached seed. */
export function stageBodyObligation(input: {
  readonly key: string;
  readonly fresh: Y.Doc;
  readonly target: BodyTarget;
  readonly sources: readonly OwedSource[];
  readonly edits: readonly OwedRendererEdit[];
  readonly previous: StagedBodySettlement | null;
}): StagedBodySettlement | null {
  const { key, fresh, target, sources, edits, previous } = input;
  assertCompleteReplayHistory(fresh);
  const { tailByCut, native } = groupRendererEdits(target, sources, edits);
  if (sources.length === 0 && native.length === 0) return null;
  const translations =
    previous === null ? [] : [...(stagedTranslations.get(previous) ?? [])];
  const {
    carriedUpdate: translated,
    rendererUpdates,
    coveredBytes,
  } = stageOriginalBodyCuts(key, fresh, sources, {
    tailByCut,
    previous,
    targetGuid: target.docGuid,
    translations,
  });
  for (const edit of native) Y.applyUpdate(fresh, edit.update);
  assertCompleteReplayHistory(fresh);
  if (translated !== null) coveredBytes.push(translated);
  const carriedUpdate =
    (translated !== null || native.length > 0) && coveredBytes.length > 0
      ? Y.mergeUpdates(coveredBytes)
      : null;
  const update = mergePlacementAndNativeEdits(carriedUpdate, native);
  const completion: ReplayCompletion = {
    id: crypto.randomUUID(),
    target,
    sources: sources.map((source) => ({
      cutId: source.cutId,
      throughLocalSequence: source.includedLocalSequence,
    })),
    rendererSequences: [
      ...rendererUpdates.flatMap(({ sequences }) => sequences),
      ...native.map(({ sequence }) => sequence),
    ],
    rendererUpdates,
    placement:
      update.byteLength === 0
        ? {
            kind: "equal",
            comparedViewSnapshot: Y.encodeSnapshot(Y.snapshot(fresh)),
          }
        : { kind: "write", ...(native.length === 0 ? {} : { carriedUpdate }) },
  };
  const staged = { update, completion };
  stagedTranslations.set(staged, translations);
  return staged;
}

function mergePlacementAndNativeEdits(
  carried: Uint8Array | null,
  native: readonly OwedRendererEdit[],
): Uint8Array {
  if (native.length === 0) return carried ?? new Uint8Array();
  const updates = native.map((edit) => edit.update);
  return Y.mergeUpdates(carried === null ? updates : [carried, ...updates]);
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
    if (!hasCompleteHistory(doc)) return null;
    const bodyName = artifactBodyFragmentName(artifactId);
    if (!doc.share.has(bodyName)) return null;
    return undeclaredArtifactContent(
      doc.getXmlFragment(bodyName),
      artifactReplaySchema,
    );
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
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

function prepareMarkdownPlacement({
  base,
  local,
  fresh,
  bodyName,
}: {
  readonly base: Y.Doc;
  readonly local: Y.Doc;
  readonly fresh: Y.Doc;
  readonly bodyName: string;
}): (() => void) | null {
  const original = readReplayBody(base, bodyName, artifactReplaySchema);
  const edited = readReplayBody(local, bodyName, artifactReplaySchema);
  if (original === null || edited === null) return null;
  const shadow = new Y.Doc();
  try {
    Y.applyUpdate(shadow, Y.encodeStateAsUpdate(fresh));
    const seed = readReplayBody(shadow, bodyName, artifactReplaySchema);
    if (seed === null) return null;
    const placement = placeAuthoredBodyChanges(original, edited, seed);
    shadow.transact(() =>
      writeBodyChildren(artifactReplaySchema, seed.fragment, placement),
    );
    const result = readReplayBody(shadow, bodyName, artifactReplaySchema);
    if (
      result === null ||
      (seed.doc.childCount > 0 &&
        !result.doc.type.validContent(result.doc.content))
    )
      return null;
    const update = Y.encodeStateAsUpdate(shadow, Y.encodeStateVector(fresh));
    return () => Y.applyUpdate(fresh, update);
  } catch {
    return null;
  } finally {
    shadow.destroy();
  }
}
