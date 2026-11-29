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
  ArtifactBodyReplayContext,
  ArtifactBodyReplayInput,
  ArtifactBodyReplayPlanResult,
  ArtifactBodyReplaySource,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

type ArtifactBodyReplayPlacement =
  | { readonly kind: "placed"; readonly update: Uint8Array | null }
  | { readonly kind: "unplaced" };

/**
 * Plan a replacement in the replica worker from the exact materialize cut.
 * It does not send the edits or discharge any source. The renderer can
 * discard a superseded plan and ask for the same work on the next seed.
 */
export function planArtifactBodyReplay(
  input: {
    readonly artifactId: string;
    readonly targetDocGuid: string;
    readonly seed: Uint8Array;
    readonly source: ArtifactBodyReplaySource;
  },
  context: ArtifactBodyReplayContext | undefined,
): ArtifactBodyReplayPlanResult {
  const { artifactId, targetDocGuid, seed, source } = input;
  const inputs = collectReplayInputs(source, context);
  const current = inputs.at(-1);
  if (current === undefined) return { kind: "unplaced" };
  const target = new Y.Doc();
  try {
    Y.applyUpdate(target, seed);
    if (context?.requestedTargetDocGuid === targetDocGuid) {
      for (const update of context.peerUpdates) Y.applyUpdate(target, update);
    }
    const placed = stageArtifactBodyReplayChain(artifactId, target, inputs);
    if (placed.kind === "unplaced") return placed;
    return {
      kind: "placed",
      plan: {
        targetDocGuid,
        inputs,
        update: placed.update,
        completion: {
          sourceDocGuid: current.sourceDocGuid,
          throughLocalSequence: current.throughLocalSequence,
          ancestorCuts: inputs
            .slice(0, -1)
            .map(({ sourceDocGuid, throughLocalSequence }) => ({
              sourceDocGuid,
              throughLocalSequence,
            })),
        },
      },
    };
  } finally {
    target.destroy();
  }
}

function collectReplayInputs(
  source: ArtifactBodyReplaySource,
  context: ArtifactBodyReplayContext | undefined,
): readonly [...ArtifactBodyReplayInput[], ArtifactBodyReplayInput] {
  const previous = context?.previous;
  const preceding =
    previous?.targetDocGuid === source.sourceDocGuid ? previous : undefined;
  // A preceding completion can be accepted while its reply is still held.
  // The materialize cut, rather than reply arrival order, says what is owed.
  const retained = new Set(source.retainedSourceDocGuids);
  const ancestors =
    preceding?.inputs.filter((input) => retained.has(input.sourceDocGuid)) ??
    [];
  const priorPlacement = preceding?.update ?? null;
  const localEdits =
    context?.localEdits.filter(
      (edit) => !edit.confirmed || edit.sequence > source.includedLocalSequence,
    ) ?? [];
  const throughLocalSequence = Math.max(
    source.includedLocalSequence,
    localEdits.at(-1)?.sequence ?? 0,
  );
  const current: ArtifactBodyReplayInput = {
    sourceDocGuid: source.sourceDocGuid,
    source:
      priorPlacement === null
        ? source
        : {
            ...source,
            // Later user edits were authored against the displayed placement.
            // Keep that placement in their base as well as their final body.
            baseUpdate: Y.mergeUpdates([source.baseUpdate, priorPlacement]),
            localUpdate: Y.mergeUpdates([source.localUpdate, priorPlacement]),
          },
    tail: localEdits.map((edit) => edit.update),
    throughLocalSequence,
  };
  return [...ancestors, current];
}

/** Apply each original source in order onto one staged fresh body. */
function stageArtifactBodyReplayChain(
  artifactId: string,
  fresh: Y.Doc,
  inputs: readonly ArtifactBodyReplayInput[],
): ArtifactBodyReplayPlacement {
  const updates: Uint8Array[] = [];
  for (const input of inputs) {
    const placed = stageArtifactBodyReplay(
      artifactId,
      fresh,
      input.source,
      input.tail,
    );
    if (placed.kind === "unplaced") return placed;
    if (placed.update !== null) updates.push(placed.update);
  }
  return {
    kind: "placed",
    update: updates.length === 0 ? null : Y.mergeUpdates(updates),
  };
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
    Y.applyUpdate(base, source.baseUpdate);
    Y.applyUpdate(local, source.localUpdate);
    for (const update of tail) Y.applyUpdate(local, update);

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

function placeMarkdownBody(
  base: Y.Doc,
  local: Y.Doc,
  fresh: Y.Doc,
  bodyName: string,
): boolean {
  const { schema } = artifactDocumentBundle;
  const freshBody = fresh.getXmlFragment(bodyName);
  const { doc: seed, meta } = initProseMirrorDoc(freshBody, schema);
  const placement = placeUncoveredBodyChanges(
    yXmlFragmentToProseMirrorRootNode(base.getXmlFragment(bodyName), schema),
    yXmlFragmentToProseMirrorRootNode(local.getXmlFragment(bodyName), schema),
    seed,
  );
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
