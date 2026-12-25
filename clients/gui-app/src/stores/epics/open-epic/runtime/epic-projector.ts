import type { ProjectionSink } from "@traycer-clients/shared/replica-runtime";
import {
  arrayShallowEq,
  artifactProjectionsEq,
  chatProjectionsEq,
  composeEpicProjection,
  deletedArtifactProjectionsEq,
  spliceIdSlice,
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
import { EMPTY_PROJECTED_SLICES } from "../types";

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
