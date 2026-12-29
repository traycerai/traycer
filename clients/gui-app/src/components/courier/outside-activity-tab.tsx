import { use, useLayoutEffect } from "react";
import { create, type StoreApi } from "zustand";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { ChatOwnerContext } from "@/components/chat/chat-transcript-context";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { openInSidePane } from "@/lib/bots-in-tasks/open-task-pane";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  tileIntent,
  type ExplicitTilePlacement,
} from "@/lib/canvas/tile-open/intent";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  OutsideActivityFilter,
  OutsideActivityTileRef,
} from "@/stores/epics/canvas/types";
import { ActivityGroupOpenStoreContext } from "@/stores/chats/activity-group-open-store-context";
import type { FoldedOutsideRows } from "./courier-outside-folds";
import { activityPartTargetKey, conversationId } from "./outside-fold-open";
import { useCourierSkin } from "./courier-skin-context";
import type { ActivityLine, Conversation } from "./outside-activity";
import { ActivityTabContext } from "./outside-activity-context";

type ActivityIndex = Pick<FoldedOutsideRows, "lines" | "targets">;

export function activityTabLine(
  { lines, targets }: ActivityIndex,
  {
    lineId,
    memberKey,
    siblingKeys,
  }: Pick<OutsideActivityTileRef, "lineId" | "memberKey" | "siblingKeys">,
): ActivityLine | undefined {
  // A partial line can reuse the original boundary before its saved member loads.
  if (memberKey === undefined) return lines.get(lineId);
  const target = targets.get(memberKey);
  if (target) return lines.get(target.line);
  // Never fall back to the boundary alone. It can now lead to unrelated history.
  if (siblingKeys)
    for (const key of siblingKeys) {
      const sibling = targets.get(key);
      if (sibling) return lines.get(sibling.line);
    }
  return undefined;
}

interface VisibleActivity extends ActivityIndex {
  readonly store: StoreApi<ChatSessionState>;
  readonly courier: boolean;
}

const useVisibleActivity = create<ReadonlyMap<string, VisibleActivity>>(
  () => new Map(),
);

/** A sibling tab must read the same row boundaries as the chat that opened it. */
export function usePublishActivityLines(
  instanceId: string,
  lines: ActivityIndex["lines"],
  targets: ActivityIndex["targets"],
): void {
  const courier = useCourierSkin();
  const session = useChatTileSession();
  const transcript = use(TranscriptOnScreenContext);
  const fallback = useExistingChatSessionHandle(
    session?.epicId ?? "",
    session?.address ?? "",
    transcript ? null : (session?.hostId ?? null),
  );
  const store = transcript ?? fallback?.store;
  useLayoutEffect(() => {
    if (!store) return;
    useVisibleActivity.setState(
      (current) =>
        new Map(current).set(instanceId, { store, courier, lines, targets }),
      true,
    );
  }, [instanceId, store, courier, lines, targets]);
  useLayoutEffect(() => {
    if (!store) return;
    return () => {
      useVisibleActivity.setState((current) => {
        const next = new Map(current);
        next.delete(instanceId);
        return next;
      }, true);
    };
  }, [instanceId, store]);
}

export function useVisibleActivityLine(
  store: StoreApi<ChatSessionState>,
  courier: boolean,
  node: Pick<OutsideActivityTileRef, "lineId" | "memberKey" | "siblingKeys">,
): ActivityLine | undefined {
  return useVisibleActivity((views) => {
    for (const view of views.values()) {
      if (view.store === store && view.courier === courier) {
        const line = activityTabLine(view, node);
        if (line) return line;
      }
    }
    return undefined;
  });
}

function sameActivityChat(
  tile: EpicCanvasTileRef | undefined,
  node: OutsideActivityTileRef,
): tile is OutsideActivityTileRef {
  return (
    tile?.type === "outside-activity" &&
    tile.epicId === node.epicId &&
    tile.chatId === node.chatId &&
    tile.hostId === node.hostId &&
    tile.ownerUserId === node.ownerUserId
  );
}

// Loading earlier messages can move the line boundary without changing the
// activity already open. Resolve its saved member in the initiating chat.
function activityDestination(
  canvas: EpicCanvasState,
  tabId: string,
  instanceId: string,
  node: OutsideActivityTileRef,
) {
  const view = useVisibleActivity.getState().get(instanceId);
  if (view?.courier === node.courier) {
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (
        sameActivityChat(tile, node) &&
        tile.courier === node.courier &&
        tile.place === node.place &&
        activityTabLine(view, tile)?.id === node.lineId
      )
        return { node: tile, target: null };
    }
  }
  return { node, target: activityPlacement(canvas, tabId, instanceId, node) };
}

function activityPlacement(
  canvas: EpicCanvasState,
  tabId: string,
  instanceId: string,
  node: OutsideActivityTileRef,
): ExplicitTilePlacement | "side" | null {
  const panes = collectPanes(canvas.root);
  const chat = panes.find((p) => p.tabInstanceIds.includes(instanceId));
  if (!isMobileViewport()) {
    // The person may have moved a list out of the task's usual side pane.
    const sibling = panes.find(
      (pane) =>
        pane.id !== chat?.id &&
        !pane.fixed &&
        pane.tabInstanceIds.some((id) =>
          sameActivityChat(canvas.tilesByInstanceId[id], node),
        ),
    );
    if (sibling) return { kind: "tab", paneId: sibling.id, index: null };
    // A worker can itself be in the side pane. Leave its chat visible.
    if (
      chat?.role !== "threads" &&
      useEpicCanvasStore.getState().resolveTabIdForEpic(node.epicId) === tabId
    )
      return "side";
  }
  return chat && !chat.fixed
    ? { kind: "split", paneId: chat.id, edge: "right" }
    : null;
}

export function useOpenActivityTab(): (
  line: ActivityLine,
  filter: OutsideActivityFilter,
) => void {
  const open = useOpenActivityTarget();
  return (line, filter) => open(line, filter, null);
}

export function useOpenPlaceActivityTab(): (
  line: ActivityLine,
  group: Conversation,
) => void {
  const open = useOpenActivityTarget();
  return (line, group) => open(line, "all", group);
}

function openInCopy(
  line: ActivityLine,
  filter: OutsideActivityFilter,
  place: Conversation | null,
  setOpen: (id: string, open: boolean) => void,
): void {
  for (const group of line.conversations) {
    if (place && place.place !== group.place) continue;
    if (filter === "all" || group[filter] > 0)
      setOpen(conversationId(line.id, group.id), true);
  }
}

// Save the other held arrivals and at most one permanent neighbour. A long
// channel history must not turn into a second transcript in the saved layout.
export function activitySiblings(
  line: ActivityLine,
  memberKey: string,
  place: string | null,
): readonly string[] | undefined {
  if (!line.held) return undefined;
  const selected = line.conversations.some((group) =>
    group.parts.some(
      (part) =>
        part.row.kind === "hydrated" &&
        part.row.model.heldOutside &&
        activityPartTargetKey(part) === memberKey,
    ),
  );
  if (!selected) return undefined;
  const keys: string[] = [];
  for (const group of line.conversations) {
    // Show all spans every place in this line, even when the first one disappears.
    if (place !== null && group.place !== place) continue;
    for (const part of group.parts) {
      if (!part.arrival) continue;
      const key = activityPartTargetKey(part);
      if (key === memberKey) continue;
      keys.push(key);
      if (part.row.kind !== "hydrated" || !part.row.model.heldOutside)
        return keys;
    }
  }
  return keys.length ? keys : undefined;
}

function activityMember(
  line: ActivityLine,
  place: Conversation | null,
): Pick<OutsideActivityTileRef, "memberKey" | "siblingKeys"> {
  const group = place ?? line.conversations.at(0);
  const part = group?.parts.find((item) => item.arrival) ?? group?.parts.at(0);
  if (!part) return {};
  const memberKey = activityPartTargetKey(part);
  const siblingKeys = activitySiblings(line, memberKey, place?.place ?? null);
  return siblingKeys ? { memberKey, siblingKeys } : { memberKey };
}

function useOpenActivityTarget(): (
  line: ActivityLine,
  filter: OutsideActivityFilter,
  place: Conversation | null,
) => void {
  const source = use(ActivityTabContext);
  const groups = use(ActivityGroupOpenStoreContext);
  const tabId = useEpicViewTabId();
  const courier = useCourierSkin();
  const ownerUserId = use(ChatOwnerContext);
  const { openTileReportingPlacement } = useEpicTileNavigation();
  return (line, filter, place) => {
    // A copy can only show the conversations it holds.
    const canvas =
      tabId === null
        ? undefined
        : useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (
      source === null ||
      source.hostId === null ||
      tabId === null ||
      !canvas ||
      canvas.tilesByInstanceId[source.instanceId]?.type === "published-chat"
    ) {
      if (groups) openInCopy(line, filter, place, groups.getState().setOpen);
      return;
    }
    const { epicId, chatId, hostId, instanceId } = source;
    const requested = makeOutsideActivityTileRef({
      epicId,
      chatId,
      hostId,
      ownerUserId: ownerUserId ?? undefined,
      courier,
      lineId: line.id,
      ...activityMember(line, place),
      day: line.day,
      name: place?.name ?? line.name,
      place: place?.place ?? null,
      filter,
    });
    const { node, target } = activityDestination(
      canvas,
      tabId,
      instanceId,
      requested,
    );
    if (target === "side") {
      openInSidePane(epicId, node);
      return;
    }
    const { placement } = openTileReportingPlacement(
      {
        ...tileIntent(node, { tabId }, "explicit", "direct_ui"),
        placement: target,
      },
      "user",
    );
    if (placement.kind === "focused-existing") {
      useEpicCanvasStore
        .getState()
        .updateOutsideActivityFilterInTab(tabId, placement.instanceId, filter);
    }
  };
}
