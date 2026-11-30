import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { placeUncoveredBodyChanges } from "@/lib/editor/place-uncovered-body-changes";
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
import {
  initProseMirrorDoc,
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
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
    Y.applyUpdate(base, source.baseUpdate);
    Y.applyUpdate(local, source.localUpdate);
    for (const update of tail) Y.applyUpdate(local, update);

    if (!hasCompleteHistory(base) || !hasCompleteHistory(local)) {
      return { kind: "unplaced" };
    }
    assertCompleteReplayHistory(fresh);

    const layoutRoots = [
      canvasLayoutRootKey(artifactId),
      canvasLayoutPagesKey(artifactId),
      canvasLayoutBoardsKey(artifactId),
      canvasLayoutNotesKey(artifactId),
    ];
    const bodyName = artifactBodyFragmentName(artifactId);
    const knownRoots = new Set([bodyName, ...layoutRoots]);
    if (
      [...base.share.keys(), ...local.share.keys()].some(
        (key) => !knownRoots.has(key),
      )
    ) {
      return { kind: "unplaced" };
    }
    const updates: Uint8Array[] = [];
    const record = (update: Uint8Array): void => {
      updates.push(update);
    };
    fresh.on("update", record);
    try {
      if (
        (base.share.has(bodyName) || local.share.has(bodyName)) &&
        !placeMarkdownBody(base, local, fresh, bodyName)
      ) {
        return { kind: "unplaced" };
      }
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

function stageOriginalBodyCuts(
  key: string,
  fresh: Y.Doc,
  sources: readonly OwedSource[],
  input: Readonly<{
    tailByCut: ReadonlyMap<CutId, readonly OwedRendererEdit[]>;
    previous: StagedBodySettlement | null;
  }>,
) {
  const updates: Uint8Array[] = [];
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
    const placed = stageArtifactBodyReplay(key, fresh, authored, raw);
    if (placed.kind === "unplaced")
      throw new Error("Could not place the owed body changes");
    if (placed.update !== null) updates.push(placed.update);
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
  const { carriedUpdate, rendererUpdates } = stageOriginalBodyCuts(
    key,
    fresh,
    sources,
    { tailByCut, previous },
  );
  for (const edit of native) Y.applyUpdate(fresh, edit.update);
  assertCompleteReplayHistory(fresh);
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
  return { update, completion };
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
  const decoded = decodeWithoutRepair(doc, () =>
    yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(bodyName),
      artifactDocumentBundle.schema,
    ),
  );
  if (decoded === null) {
    throw new Error("Cannot decode the body seed without changing it");
  }
}

/** The editor converter can repair unreadable nodes by deleting them. */
function decodeWithoutRepair<T>(doc: Y.Doc, decode: () => T): T | null {
  const conversion = { repaired: false };
  const markRepair = () => {
    conversion.repaired = true;
  };
  doc.on("update", markRepair);
  try {
    const result = decode();
    return conversion.repaired ? null : result;
  } catch {
    return null;
  } finally {
    doc.off("update", markRepair);
  }
}

function placeMarkdownBody(
  base: Y.Doc,
  local: Y.Doc,
  fresh: Y.Doc,
  bodyName: string,
): boolean {
  const { schema } = artifactDocumentBundle;
  const original = decodeWithoutRepair(base, () =>
    yXmlFragmentToProseMirrorRootNode(base.getXmlFragment(bodyName), schema),
  );
  const edited = decodeWithoutRepair(local, () =>
    yXmlFragmentToProseMirrorRootNode(local.getXmlFragment(bodyName), schema),
  );
  if (original === null || edited === null) return false;
  const freshBody = fresh.getXmlFragment(bodyName);
  const decoded = decodeWithoutRepair(fresh, () =>
    initProseMirrorDoc(freshBody, schema),
  );
  if (decoded === null) {
    // The seed is a detached candidate. Aborting prevents an editor repair
    // during decoding from becoming either a placement or a coverage proof.
    throw new Error("Cannot decode the body seed without changing it");
  }
  const { doc: seed, meta } = decoded;
  const placement = placeUncoveredBodyChanges(original, edited, seed);
  if (placement.unplaced.length > 0) return false;
  if (placement.steps.length === 0) return true;
  let merged = seed;
  for (const step of placement.steps) {
    const result = step.apply(merged);
    if (result.doc === null) return false;
    merged = result.doc;
  }
  updateYFragment(fresh, freshBody, merged, meta);
  return true;
}
