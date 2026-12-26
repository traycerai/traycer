import {
  use,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { HostReachabilityStatus } from "@/hooks/agent/use-host-reachability";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import { putChatInItsCopysTab } from "@/lib/canvas/tile-open/chat-open-gate";
import { useCopyOpenedAgain } from "@/lib/canvas/tile-open/copy-opened-again";
import { tagTabsOpenedBeforeTheirCopy } from "@/lib/canvas/tile-open/tag-tabs-opened-before-copy";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import {
  useChatOwnerPoolState,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";

/**
 * Converts a published-copy tab into the chat tile its row would open now:
 * once the matching owner record is present and the owner can serve it, or,
 * for a teammate's chat whose owner is away, once its copy in Traycer cloud is
 * known. The chat tile reads that copy itself, so a tab saved from when such a
 * chat opened as a copy does not stay a second kind of tab.
 *
 * The ref is minted through `makeChatOpenTileRef` with the owner
 * not refusing, so it is byte-for-byte the ref the sidebar row would open now,
 * bound to the OWNER host; the published ref stays bound to its serving
 * host, which is why this is a replacement and not a mutation (tabs bind a
 * host for life). The swap is `putChatInItsCopysTab`: same pane, same slot,
 * and the copy is not recorded as a closed tile.
 *
 * Once per mount, and again each time the copy's tab is opened again: the swap
 * unmounts this tile, and where it does nothing (another owner's tab holds the
 * chat's address, or the canvas renders a copy over a live ref) it must not be
 * retried on every re-render.
 *
 * The proof reads the surrounding epic session the way
 * `useEpicChatRecordHead` does, `epicId` as a guard, so a tile rendered
 * under another epic's session, or none, never converts.
 */
export function usePublishedChatLiveConversion(input: {
  readonly node: PublishedChatTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly ownerStatus: HostReachabilityStatus;
  readonly ownerRefusesStore: boolean;
  readonly ownerIsThisHost: boolean;
  /** A teammate's chat, and the cloud answered with its published head. */
  readonly isTeammateCloudCopy: boolean;
}): void {
  const { node, epicId, viewTabId, paneId } = input;
  const ownerHostId = node.ownerHostId.length > 0 ? node.ownerHostId : null;
  const ownerPoolState = useChatOwnerPoolState(ownerHostId);
  const published =
    useEpicChatRecordHead(
      epicId,
      node.ownerUserId,
      ownerHostId,
      node.chatId,
    ) !== null;
  const handle = use(EpicSessionContext);
  const store =
    handle !== null && handle.epicId === epicId ? handle.store : null;
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null ? () => undefined : store.subscribe(onChange),
    [store],
  );
  const getRecordOnOwner = useCallback((): boolean => {
    if (store === null || ownerHostId === null) return false;
    const chats = store.getState().chats.byId;
    if (!Object.hasOwn(chats, node.chatId)) return false;
    const chat = chats[node.chatId];
    return chat.hostId === ownerHostId && chat.userId === node.ownerUserId;
  }, [store, ownerHostId, node.chatId, node.ownerUserId]);
  const recordOnOwner = useSyncExternalStore(
    subscribe,
    getRecordOnOwner,
    getRecordOnOwner,
  );
  // A serving owner has already reported this chat missing locally; a
  // refusing owner cannot open this epic's store. Reachability alone is not
  // proof of a live chat: the projection must match both owner identities.
  const ownerCanServe =
    ownerPoolState === "ready" ||
    ((ownerPoolState === "legacy" || ownerPoolState === "holding") &&
      input.ownerStatus === "reachable");
  const opensLive =
    ownerHostId !== null &&
    ownerCanServe &&
    !input.ownerRefusesStore &&
    !input.ownerIsThisHost &&
    recordOnOwner;
  const opensOnCloudCopy =
    input.isTeammateCloudCopy &&
    !input.ownerRefusesStore &&
    cloudServesAwayOwner(ownerPoolState);
  const converts = opensLive || opensOnCloudCopy;
  const refPoolState =
    published || opensOnCloudCopy ? ownerPoolState : "legacy";
  const openedAgain = useCopyOpenedAgain(node.instanceId);
  const tried = useRef<number | null>(null);
  useEffect(() => {
    if (!converts || tried.current === openedAgain) return;
    tried.current = openedAgain;
    const chat = makeChatOpenTileRef({
      taskId: node.taskId,
      chatId: node.chatId,
      name: node.name,
      ownerHostId,
      ownerUserId: node.ownerUserId,
      ownerIsUnreachable: false,
      ownerRefusesStore: false,
      sessionHostId: node.hostId,
      ownerPoolState: refPoolState,
    });
    tagTabsOpenedBeforeTheirCopy(epicId, viewTabId, chat);
    putChatInItsCopysTab({
      tabId: viewTabId,
      paneId,
      copy: { instanceId: node.instanceId, ownerUserId: node.ownerUserId },
      chat,
    });
  }, [
    converts,
    openedAgain,
    epicId,
    ownerHostId,
    viewTabId,
    paneId,
    node.instanceId,
    node.taskId,
    node.chatId,
    node.name,
    node.ownerUserId,
    node.hostId,
    refPoolState,
  ]);
}

/**
 * Whether Traycer cloud serves this owner's chats while the owner is away.
 * Neither state is ever said in a build without a pool.
 */
function cloudServesAwayOwner(ownerPoolState: ChatOwnerPoolState): boolean {
  return ownerPoolState === "offline" || ownerPoolState === "connecting";
}
