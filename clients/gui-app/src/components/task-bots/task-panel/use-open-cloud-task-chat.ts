import { useCallback } from "react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  TEAM_COMPUTER_LABEL,
  teamChatLockTooltip,
  teammateChatLine,
} from "@/lib/chats/locked-row-copy";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  openInBotsPane,
  openInMobileTile,
  openInSidePane,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  cloudChatOpensLive,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { replaceCopiesOfListedChat } from "@/lib/canvas/tile-open/replace-published-copy-tabs";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import {
  tagRecordedChatTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useHostBinding } from "@/lib/host";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";

/** Where a task chat the cloud lists opens: a bot in the bots pane, else the side pane. */
export type CloudChatPane = "bots" | "side";

/**
 * Opens a task chat only the cloud lists (a teammate's, or one of another
 * computer's) as the side list opens it: live where its owner is
 * reachable, else the copy its owner last published, decided when the row is
 * pressed. A bot goes to the bots pane and a thread to the side pane, as the
 * person's own do; `mobileTarget` is the phone's tile to open either in
 * instead.
 */
export function useOpenCloudTaskChat(
  epicId: string,
  mobileTarget: MobileTileOpenTarget | null,
): (chat: CloudChatSummaryV13, name: string, pane: CloudChatPane) => void {
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const directory = useHostBinding()?.directory ?? null;
  return useCallback(
    (chat, name, pane) => {
      const ref =
        poolChatOpenerRef({
          chat,
          name,
          directory,
          readingHostId: sessionHostId,
        }) ??
        makeCloudChatOpenTileRef({
          chat,
          name,
          opensLive: cloudChatOpensLive(
            readHostDirectoryEntry(chat.ownerHostId),
          ),
          sessionHostId,
        });
      replaceCopiesOfListedChat(epicId, ref, chat.identity.ownerUserId);
      tagTabsOpenedBeforeTheirCopy(epicId, ref);
      if (openInMobileTile(epicId, ref, mobileTarget)) return;
      if (pane === "bots") openInBotsPane(epicId, ref);
      else openInSidePane(epicId, ref);
    },
    [directory, epicId, mobileTarget, sessionHostId],
  );
}

/**
 * Gives the tab of a chat opened before it had a copy in Traycer cloud, which
 * names no owner, the owner `node` names now. The open would not find it
 * otherwise and would add a second one.
 */
function tagTabsOpenedBeforeTheirCopy(
  epicId: string,
  node: EpicCanvasTileRef,
): void {
  if (node.type !== "chat" || node.ownerUserId === undefined) return;
  const address = { epicId, chatId: node.id, hostId: node.hostId };
  // An open by address tags the tiles it expects by its own proof.
  if (readChatOpenExpectation(address) !== null) return;
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(epicId);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  // Only an untagged chat tile at this address takes the owner.
  for (const instanceId of Object.keys(canvas?.tilesByInstanceId ?? {}))
    tagRecordedChatTile({
      address,
      instanceId,
      ownerUserId: node.ownerUserId,
    });
}

/** A teammate's row's words, and whether the chat opens read-only. */
export interface TeammateChatWords {
  readonly line: string;
  readonly locked: boolean;
}

/**
 * The side list's words for a teammate's chat: whose it is, and that it opens
 * read-only. A chat on a team's computer opens live, as every
 * member's does, while that computer can be reached.
 */
export function useTeammateChatLine(
  epicId: string,
  chat: CloudChatSummaryV13,
): TeammateChatWords {
  const { ownerUserId } = chat.identity;
  const onTeamComputer = ownerUserId.startsWith("env_");
  const name = useCollaboratorDisplayName(
    onTeamComputer ? "" : epicId,
    ownerUserId,
  );
  const entry = useHostDirectoryEntry(onTeamComputer ? chat.ownerHostId : null);
  if (!onTeamComputer)
    return {
      line: teammateChatLine(name, statedChatTitleKind(chat)),
      locked: true,
    };
  return cloudChatOpensLive(entry)
    ? { line: TEAM_COMPUTER_LABEL, locked: false }
    : { line: teamChatLockTooltip(), locked: true };
}
