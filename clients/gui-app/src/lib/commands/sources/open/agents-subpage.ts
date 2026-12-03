/**
 * Opener **Agents** sub-page - the single Agent category in the pane opener.
 *
 * Layout: the creation leaf first, then the canonical Agent tree from the Epic
 * projection, then the chats the cloud lists that this
 * device's tree does not hold yet (`chats-subpage.ts`, `cloudOnly`). This is
 * the same parent/child structure and default ordering used by the sidebar,
 * so a child remains findable beneath the Agent that spawned it instead of
 * disappearing into a long flat list, and a chat started on another machine
 * is in the opener as soon as it is in the sidebar.
 *
 * Composition, not reimplementation: the chats hook owns its leaves, so the
 * `open:chats:*` ids (and therefore the `open_chat` analytics routing keyed on
 * that prefix in `palette-cmdk-controller.ts`) come from one place.
 */
import { agentActivityTiers } from "@/lib/agent-activity";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useChatsOpenerItems } from "@/lib/commands/sources/open/chats-subpage";
import { useActiveEpicProjection } from "@/lib/commands/sources/open/use-active-epic-projection";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { CommandContext, CommandItem } from "@/lib/commands/types";

/**
 * The chats' contribution to the Agents sub-page. `create` is kept out of
 * `existing` so the page can put the creation entry at the top.
 */
export interface OpenerInterfaceItems {
  readonly create: CommandItem;
  readonly existing: ReadonlyArray<CommandItem>;
}

export function useAgentsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  const chat = useChatsOpenerItems(ctx);
  const projection = useActiveEpicProjection(ctx.activeEpicId);
  const activity = agentActivityTiers(useEpicAgentActivity(ctx.activeEpicId));
  if (projection === null) return [chat.create];
  // The command palette subscribes to the passive registry projection outside
  // EpicSessionProvider. Its independently cached `tree` index can briefly be
  // empty while the record slices are already populated (the sidebar, inside
  // the provider, does not have that gap). Derive from the authoritative live
  // records here so opening the Agents page never collapses to creation-only.
  const tree = projectTreeSlice(projection.artifacts, projection.chats);
  const itemByNodeId = new Map<string, CommandItem>();
  for (const item of chat.existing) {
    itemByNodeId.set(item.id.slice("open:chats:".length), item);
  }
  const existing: CommandItem[] = [];
  const append = (nodeId: string, ancestorIds: ReadonlyArray<string>): void => {
    const node = tree.nodeById[nodeId];
    const item = itemByNodeId.get(nodeId);
    const childIds = Object.hasOwn(tree.childrenByParent, nodeId)
      ? tree.childrenByParent[nodeId]
      : [];
    if (item !== undefined && node.type === "chat") {
      existing.push({
        ...item,
        agentTreeRow: {
          nodeId,
          depth: ancestorIds.length,
          ancestorIds,
          hasChildren: childIds.length > 0,
          activity: activity.get(nodeId) ?? "idle",
        },
      });
    }
    for (const childId of childIds) {
      append(childId, [...ancestorIds, nodeId]);
    }
  };
  for (const rootId of tree.rootIds) append(rootId, []);
  // No projection node, so no place in the tree walk above: a cloud-only chat
  // is a root of its own, and its activity is not on this device's clocks.
  for (const item of chat.cloudOnly) {
    existing.push({
      ...item,
      agentTreeRow: {
        nodeId: item.id.slice("open:chats:".length),
        depth: 0,
        ancestorIds: [],
        hasChildren: false,
        activity: "idle",
      },
    });
  }
  return [chat.create, ...existing];
}
