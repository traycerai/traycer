/**
 * Shared fixtures for the #4406 placement and canvas tests: real canvas store,
 * real expectation module, one task with two tabs and a held entry for B.
 */
import {
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  placeChatOpenTile,
  readChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

export const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
export const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
export const OWNER_A = "owner-a";
export const TAB = "tab-1";
export const OTHER_TAB = "tab-2";
/** B holds the address under the entry; A is tagged with another owner. */
export const B = "inst-held";
export const A = "inst-foreign";

export function chatTileOf(
  instanceId: string,
  owner: string | null,
  chatId: string,
): EpicCanvasTileRef {
  const node = makeOpenableNodeRef({
    id: chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: ADDRESS.hostId,
  });
  return owner === null ? node : { ...node, ownerUserId: owner };
}

export function chatTile(
  instanceId: string,
  owner: string | null,
): EpicCanvasTileRef {
  return chatTileOf(instanceId, owner, ADDRESS.chatId);
}

export function chatInstances(state: EpicCanvasStore): string[] {
  return Object.values(state.canvasByTabId)
    .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
    .flatMap((tile) => (tile?.type === "chat" ? [tile.instanceId] : []))
    .sort();
}

export function openChatInstances(): string[] {
  return chatInstances(useEpicCanvasStore.getState());
}

/** Files an entry at `address` as an open by reference does; nothing is placed. */
export function fileAt(address: ChatOpenAddress): string {
  const install = installChatOpenExpectation(
    address,
    EXPECTED,
    EXPECTED.publicId,
  );
  placeChatOpenTile(install, () => ({ placement: TILE_NOT_PLACED }));
  return tokenAt(address);
}

export function tokenAt(address: ChatOpenAddress): string {
  const entry = readChatOpenExpectation(address);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

/** Files B's entry, pending or checked, and returns its token. */
export function fileB(checked: boolean): string {
  const token = fileAt(ADDRESS);
  if (checked) markChatOpenExpectationChecked(ADDRESS, token);
  return token;
}

export function paneOf(tabId: string, instanceId: string): string {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  return pane.id;
}
