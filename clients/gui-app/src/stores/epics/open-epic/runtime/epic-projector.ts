import type { ProjectionSink } from "@traycer-clients/shared/replica-runtime";
import {
  arrayShallowEq,
  artifactProjectionsEq,
  chatProjectionsEq,
  composeEpicProjection,
  deletedArtifactProjectionsEq,
  treeNodesEq,
} from "../projection-helpers";
import type { EpicRawProjectionSources } from "../projection-helpers";
import type {
  DeadPendingMutation,
  PendingMetadataOverlay,
  PendingOverlayAuthoritativeState,
} from "../pending-metadata-overlay";
import type {
  ChatsSlice,
  EpicProjectedSlices,
  TreeNode,
  TreeSlice,
} from "../types";
import { EMPTY_ARRAY, EMPTY_PROJECTED_SLICES } from "../types";

interface AttachedSources {
  readonly readRaw: () => EpicRawProjectionSources;
  readonly sink: ProjectionSink<EpicProjectedSlices>;
}

export interface EpicProjector {
  attachLaneSources(
    readRaw: () => EpicRawProjectionSources,
    sink: ProjectionSink<EpicProjectedSlices>,
  ): void;
  detach(): void;
  isAttached(): boolean;
  projectFull(): EpicProjectedSlices;
}

export interface EpicProjectorSources {
  readonly getChatRecords: () => ChatsSlice;
  readonly getPendingOverlay: () => PendingMetadataOverlay;
  readonly hasHeldWrite: () => boolean;
  readonly onDeadMutations: (
    outcomes: readonly DeadPendingMutation[],
    state: PendingOverlayAuthoritativeState,
  ) => void;
}

export function createEpicProjector(
  sources: EpicProjectorSources,
): EpicProjector {
  let attached: AttachedSources | null = null;

  function projectFull(): EpicProjectedSlices {
    if (attached === null) return EMPTY_PROJECTED_SLICES;
    const { readRaw, sink } = attached;
    const pendingOverlay = sources.getPendingOverlay();
    const slices = stabilizeProjectedSlices(
      sink.read(),
      composeEpicProjection(readRaw(), {
        chatRecords: sources.getChatRecords(),
        pendingOverlay,
        reportDeadMutations:
          pendingOverlay.size > 0 || sources.hasHeldWrite()
            ? sources.onDeadMutations
            : null,
      }),
    );
    sink.publish(slices);
    return slices;
  }

  return {
    attachLaneSources: (readRaw, sink) => {
      attached = { readRaw, sink };
      projectFull();
    },
    detach: () => {
      attached = null;
    },
    isAttached: () => attached !== null,
    projectFull,
  };
}

interface SpliceResult<V> {
  readonly value: Readonly<Record<string, V>>;
  readonly identical: boolean;
}

function spliceChildrenByParent(
  next: Readonly<Record<string, readonly string[]>>,
  prev: Readonly<Record<string, readonly string[]>>,
): SpliceResult<readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  const nextKeys = Object.keys(next);
  let identical = nextKeys.length === Object.keys(prev).length;
  for (const k of nextKeys) {
    const nextChildren = next[k];
    if (Object.hasOwn(prev, k) && arrayShallowEq(prev[k], nextChildren)) {
      out[k] = prev[k];
    } else {
      out[k] = nextChildren;
      identical = false;
    }
  }
  return { value: out, identical };
}

function spliceNodeById(
  next: Readonly<Record<string, TreeNode>>,
  prev: Readonly<Record<string, TreeNode>>,
): SpliceResult<TreeNode> {
  const out: Record<string, TreeNode> = {};
  const nextKeys = Object.keys(next);
  let identical = nextKeys.length === Object.keys(prev).length;
  for (const k of nextKeys) {
    const nextNode = next[k];
    if (Object.hasOwn(prev, k) && treeNodesEq(prev[k], nextNode)) {
      out[k] = prev[k];
    } else {
      out[k] = nextNode;
      identical = false;
    }
  }
  return { value: out, identical };
}

// ─── Full-projection stabilization ────────────────────────────────────────

/**
 * Splice previously published row references into a freshly-computed
 * `byId`/`allIds` slice. Returns the PREVIOUS slice by reference when every
 * row and the id order survived, so a full projection that changed nothing in
 * this slice is invisible to its subscribers.
 */
export function spliceIdSlice<T>(
  next: {
    readonly byId: Readonly<Record<string, T>>;
    readonly allIds: readonly string[];
  },
  prev: {
    readonly byId: Readonly<Record<string, T>>;
    readonly allIds: readonly string[];
  },
  eq: (a: T, b: T) => boolean,
): {
  readonly byId: Readonly<Record<string, T>>;
  readonly allIds: readonly string[];
} {
  const nextKeys = Object.keys(next.byId);
  let identical = nextKeys.length === Object.keys(prev.byId).length;
  let sameAsNext = true;
  const byId: Record<string, T> = {};
  for (const key of nextKeys) {
    const row = next.byId[key];
    if (Object.hasOwn(prev.byId, key) && eq(prev.byId[key], row)) {
      byId[key] = prev.byId[key];
      if (prev.byId[key] !== row) sameAsNext = false;
    } else {
      byId[key] = row;
      identical = false;
    }
  }
  const allIds = pickStableIds(next.allIds, prev.allIds);
  if (identical && allIds === prev.allIds) return prev;
  if (sameAsNext && allIds === next.allIds) return next;
  return { byId, allIds };
}

function stabilizeTree(next: TreeSlice, prev: TreeSlice): TreeSlice {
  const rootIds = arrayShallowEq(next.rootIds, prev.rootIds)
    ? prev.rootIds
    : next.rootIds;
  const children = spliceChildrenByParent(
    next.childrenByParent,
    prev.childrenByParent,
  );
  const nodes = spliceNodeById(next.nodeById, prev.nodeById);
  if (rootIds === prev.rootIds && children.identical && nodes.identical) {
    return prev;
  }
  return { rootIds, childrenByParent: children.value, nodeById: nodes.value };
}

/** Keep prior row and tree references wherever a lane or overlay update leaves their content equal. */
function stabilizeProjectedSlices(
  prev: EpicProjectedSlices,
  next: EpicProjectedSlices,
): EpicProjectedSlices {
  const epic =
    next.epic.title === prev.epic.title &&
    next.epic.updatedAt === prev.epic.updatedAt
      ? prev.epic
      : next.epic;
  return {
    epic,
    artifacts: spliceIdSlice(
      next.artifacts,
      prev.artifacts,
      artifactProjectionsEq,
    ),
    deletedArtifacts: spliceIdSlice(
      next.deletedArtifacts,
      prev.deletedArtifacts,
      deletedArtifactProjectionsEq,
    ),
    chats: spliceIdSlice(next.chats, prev.chats, chatProjectionsEq),
    tree: stabilizeTree(next.tree, prev.tree),
  };
}

function pickStableIds(
  next: readonly string[],
  prev: readonly string[],
): readonly string[] {
  if (arrayShallowEq(next, prev)) return prev;
  if (next.length === 0) return EMPTY_ARRAY;
  return next;
}
