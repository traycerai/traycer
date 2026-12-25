/**
 * Opener "Artifacts" sub-page: existing spec / ticket / story / review
 * artifacts only (no "new" - artifacts are agent-created). Each opens a fresh
 * instance into the target group, bound to the host that serves the task.
 *
 * A task that holds its own artifacts lists them as a tree. A task read
 * through the index lane holds no artifact list: the page asks the serving
 * computer for titles as the person types, and shows its hits in its order.
 */
import { useMemo } from "react";
import { v4 as uuidv4 } from "uuid";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { EPIC_INDEX_MAX_SEARCH_HITS } from "@traycer/protocol/host/epic/index-questions";
import type {
  EpicIndexAncestor,
  EpicIndexArtifact,
} from "@traycer/protocol/host/epic/index-subscribe";
import { useEpicIndexSearchTitles } from "@/hooks/epic/use-epic-index-search-titles-query";
import { useRegisteredArtifactIndexSession } from "@/hooks/epic/use-registered-artifact-index-session";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { usePaletteLiveQuery } from "@/lib/commands/palette-query-context";
import {
  openerActionLeaf,
  openerExistingLeaf,
  openerTruncatedHint,
} from "@/lib/commands/sources/open/open-leaf";
import {
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { isOpenableEpicNodeKind } from "@/stores/epics/canvas/types";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";

/** As the Files result pages. */
const TITLE_SEARCH_DEBOUNCE_MS = 150;
/** Every artifact kind opens in a tile. */
const EVERY_ARTIFACT_KIND: readonly EpicArtifactKind[] = [];

/**
 * Whether the Artifacts page's rows arrive ranked by the serving computer, to
 * be shown in the order given: while the task is read through the index lane.
 */
export function useArtifactsPageRankedByComputer(
  epicId: string | null,
): boolean {
  return useRegisteredArtifactIndexSession(epicId) !== null;
}

function artifactTileName(title: string, kind: EpicArtifactKind): string {
  return title.length > 0 ? title : `Untitled ${kind}`;
}

export function useArtifactsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  // The tile binds for life to the host that serves this epic's projection -
  // never the app-wide host, which may already point elsewhere mid re-point.
  const activeEpicHostId = useActiveEpicHostId(ctx.activeEpicId);
  const defaultHostId = activeEpicHostId ?? UNKNOWN_HOST_PLACEHOLDER;
  const session = useRegisteredArtifactIndexSession(ctx.activeEpicId);
  const titleSearchItems = useTitleSearchItems({
    ctx,
    session,
    serveHostId: activeEpicHostId,
    defaultHostId,
  });
  // A task read through the index lane lists no tree, so its page does not
  // follow the task's projection.
  const projection = useActiveEpicProjection(
    session === null ? ctx.activeEpicId : null,
  );
  const epicId = ctx.activeEpicId;

  if (titleSearchItems !== null) return titleSearchItems;
  if (projection === null || epicId === null) return [];
  const tree = projectTreeSlice(projection.artifacts, projection.chats);
  const itemByNodeId = new Map<string, CommandItem>();
  for (const id of projection.artifacts.allIds) {
    const artifact = projection.artifacts.byId[id];
    if (!isOpenableEpicNodeKind(artifact.kind)) continue;
    itemByNodeId.set(
      id,
      openerExistingLeaf(
        "artifacts",
        ctx,
        {
          id: artifact.id,
          instanceId: uuidv4(),
          type: artifact.kind,
          name: artifactTileName(artifact.title, artifact.kind),
          hostId: defaultHostId,
        },
        // Artifacts carry no per-item hostId and are never badged.
        null,
      ),
    );
  }
  const items: CommandItem[] = [];
  const append = (nodeId: string, ancestorIds: ReadonlyArray<string>): void => {
    const node = tree.nodeById[nodeId];
    const item = itemByNodeId.get(nodeId);
    const childIds = Object.hasOwn(tree.childrenByParent, nodeId)
      ? tree.childrenByParent[nodeId]
      : [];
    if (item !== undefined && node.type !== "chat") {
      items.push({
        ...item,
        artifactTreeRow: {
          epicId,
          nodeId,
          depth: ancestorIds.length,
          ancestorIds,
          hasChildren: childIds.length > 0,
          kind: node.type,
          status: node.status,
        },
      });
    }
    for (const childId of childIds) {
      append(childId, [...ancestorIds, nodeId]);
    }
  };
  for (const rootId of tree.rootIds) append(rootId, []);
  return items;
}

/**
 * The page for a task read through the index lane: the serving computer's
 * title hits for the typed query, or `null` where the task holds its own
 * artifacts. The previous hits stay up while the next query is answered.
 */
function useTitleSearchItems(args: {
  readonly ctx: CommandContext;
  /** The task's index session; `null` where the task holds its own artifacts. */
  readonly session: ArtifactIndexSession | null;
  /** The host serving the task, which answers its index questions. */
  readonly serveHostId: string | null;
  readonly defaultHostId: string;
}): ReadonlyArray<CommandItem> | null {
  const { ctx, session, defaultHostId } = args;
  const client = useHostClientForHostId(args.serveHostId);
  const liveQuery = usePaletteLiveQuery();
  const query = useDebouncedValue(liveQuery, TITLE_SEARCH_DEBOUNCE_MS).trim();
  const search = useEpicIndexSearchTitles({
    session,
    client,
    epicId: ctx.activeEpicId ?? "",
    query,
    kinds: EVERY_ARTIFACT_KIND,
    limit: EPIC_INDEX_MAX_SEARCH_HITS,
    enabled: ctx.activeEpicId !== null && args.serveHostId !== null,
    keepPreviousAnswer: true,
  });
  const { data, error, fetchStatus, isPlaceholderData } = search;
  return useMemo(() => {
    const epicId = ctx.activeEpicId;
    if (session === null || epicId === null) return null;
    if (data?.kind !== "answer") {
      // A failure with no ask in flight is settled, even over an
      // `unavailable` answer the gate will not ask again under this
      // confirmation.
      return [
        error !== null && fetchStatus !== "fetching"
          ? titleSearchNotice("error", "Artifacts could not be loaded")
          : titleSearchNotice("loading", "Loading artifacts…"),
      ];
    }
    // A hit is matched for the query it was asked with; the previous query's
    // hits, shown while the next is answered, are not.
    const matchedFor = isPlaceholderData ? undefined : query;
    const rows = data.hits.map((hit) =>
      titleHitItem({ ctx, epicId, defaultHostId, hit, matchedFor }),
    );
    if (data.nextCursor === null) return rows;
    // A hint, not a destination: it cannot be chosen, and the opener's root
    // search leaves it out.
    const truncated: CommandItem = {
      ...openerTruncatedHint("artifacts", rows.length),
      disabled: true,
      statusNotice: "truncated",
    };
    return [...rows, truncated];
  }, [
    ctx,
    data,
    defaultHostId,
    error,
    fetchStatus,
    isPlaceholderData,
    query,
    session,
  ]);
}

function titleSearchNotice(
  status: "loading" | "error",
  label: string,
): CommandItem {
  return {
    ...openerActionLeaf({
      id: `open:artifacts:status:${status}`,
      label,
      keywords: [],
      run: () => undefined,
    }),
    disabled: true,
    statusNotice: status,
  };
}

function ancestorSegment(ancestor: EpicIndexAncestor): string {
  return ancestor.step === "artifact"
    ? artifactTileName(ancestor.title, ancestor.kind)
    : ancestor.name;
}

function titleHitItem(args: {
  readonly ctx: CommandContext;
  readonly epicId: string;
  readonly defaultHostId: string;
  readonly hit: {
    readonly artifact: EpicIndexArtifact;
    readonly ancestors: ReadonlyArray<EpicIndexAncestor>;
  };
  readonly matchedFor: string | undefined;
}): CommandItem {
  const { artifact, ancestors } = args.hit;
  const name = artifactTileName(artifact.title, artifact.kind);
  // Ancestor titles and folders tell duplicate titles apart, as the Files
  // page's artifact rows do.
  const path = [...ancestors.map(ancestorSegment), name].join(" / ");
  const leaf = openerExistingLeaf(
    "artifacts",
    args.ctx,
    {
      id: artifact.id,
      instanceId: uuidv4(),
      type: artifact.kind,
      name,
      hostId: args.defaultHostId,
    },
    null,
  );
  return {
    ...leaf,
    label: path,
    keywords: [name, path],
    ...(args.matchedFor === undefined ? {} : { matchedFor: args.matchedFor }),
    artifactTreeRow: {
      epicId: args.epicId,
      nodeId: artifact.id,
      depth: 0,
      ancestorIds: [],
      hasChildren: false,
      kind: artifact.kind,
      status: "status" in artifact ? artifact.status : null,
    },
  };
}
