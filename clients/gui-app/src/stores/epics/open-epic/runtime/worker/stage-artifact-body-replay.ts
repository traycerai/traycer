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
  ArtifactBodyReplayCompletion,
  ArtifactBodyReplayCut,
  ArtifactBodyReplaySource,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

type ArtifactBodyReplayPlacement =
  | { readonly kind: "placed"; readonly update: Uint8Array | null }
  | { readonly kind: "unplaced" };

interface ArtifactBodyReplayInput extends ArtifactBodyReplayCut {
  readonly source: ArtifactBodyReplaySource;
  readonly tail: readonly Uint8Array[];
}

export interface ArtifactBodyReplayPlan {
  readonly targetDocGuid: string;
  readonly inputs: readonly ArtifactBodyReplayInput[];
  readonly update: Uint8Array | null;
  readonly completion: ArtifactBodyReplayCompletion;
}

type ArtifactBodyReplayPlanResult =
  | { readonly kind: "placed"; readonly plan: ArtifactBodyReplayPlan }
  | { readonly kind: "unplaced" };

/**
 * Place all uncovered cuts against the fresh renderer document before
 * exposing it. Seed and buffered peer updates have already been applied.
 */
export function stageArtifactBodyReplayPlan(input: {
  readonly artifactId: string;
  readonly targetDocGuid: string;
  readonly target: Y.Doc;
  readonly source: ArtifactBodyReplaySource;
  readonly tail: readonly Uint8Array[];
  readonly throughLocalSequence: number;
  readonly previous: ArtifactBodyReplayPlan | undefined;
}): ArtifactBodyReplayPlanResult {
  const {
    artifactId,
    targetDocGuid,
    target,
    source,
    tail,
    throughLocalSequence,
    previous,
  } = input;
  const preceding =
    previous?.targetDocGuid === source.sourceDocGuid ? previous : undefined;
  // The worker can accept a completion while its reply is still held.
  // The materialize cut says which source archives are still owed.
  const retained = new Set(source.retainedSourceDocGuids);
  const ancestors =
    preceding?.inputs.filter((cut) => retained.has(cut.sourceDocGuid)) ?? [];
  const priorPlacement = preceding?.update ?? null;
  const current: ArtifactBodyReplayInput = {
    sourceDocGuid: source.sourceDocGuid,
    throughLocalSequence,
    tail,
    source:
      priorPlacement === null
        ? source
        : {
            ...source,
            // Subsequent edits used the placement as their base. Place only that
            // later intent here; earlier uncovered cuts are staged separately.
            baseUpdate: Y.mergeUpdates([source.baseUpdate, priorPlacement]),
            localUpdate: Y.mergeUpdates([source.localUpdate, priorPlacement]),
          },
  };
  const inputs = [...ancestors, current];
  const placed = stageArtifactBodyReplayChain(artifactId, target, inputs);
  if (placed.kind === "unplaced") return placed;
  return {
    kind: "placed",
    plan: {
      targetDocGuid,
      inputs,
      update: placed.update,
      completion: {
        sourceDocGuid: source.sourceDocGuid,
        throughLocalSequence,
        ancestorCuts: ancestors.map(
          ({ sourceDocGuid, throughLocalSequence }) => ({
            sourceDocGuid,
            throughLocalSequence,
          }),
        ),
      },
    },
  };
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
