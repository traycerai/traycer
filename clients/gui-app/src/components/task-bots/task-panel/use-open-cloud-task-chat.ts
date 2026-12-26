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
  type TaskChatOpen,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  cloudChatOpensLive,
  makeCloudChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { replaceCopiesOfListedChat } from "@/lib/canvas/tile-open/replace-published-copy-tabs";
import { tagTabsOpenedBeforeTheirCopy } from "@/lib/canvas/tile-open/tag-tabs-opened-before-copy";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useHostBinding } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";

/** Where a task chat the cloud lists opens: a bot in the bots pane, else the side pane. */
export type CloudChatPane = "bots" | "side";

/** A task chat this device holds no record of, as a tab is opened for it. */
export interface CloudTaskChatOpen extends TaskChatOpen {
  readonly ownerHostId: string;
  readonly ownerUserId: string;
  /** Whether the chat is known to have no copy in Traycer cloud. */
  readonly hasNoCopy: boolean;
  readonly directory: HostDirectoryService | null;
}

/**
 * The tab to open for a task chat this device holds no record of: live where
 * its owner is reachable, else the copy its owner last published. The tabs of
 * the chat already open in the task are settled first, so that opening the
 * result lands on one of them.
 */
export function prepareCloudTaskChatTile(
  input: CloudTaskChatOpen,
): EpicCanvasTileRef {
  const { taskId, name, ownerHostId, ownerUserId, sessionHostId } = input;
  const chat = {
    identity: { taskId, chatId: input.chatId, ownerUserId },
    ownerHostId,
    headSha256: input.hasNoCopy ? null : undefined,
  };
  const ref =
    poolChatOpenerRef({
      chat,
      name,
      directory: input.directory,
      readingHostId: sessionHostId,
    }) ??
    makeCloudChatOpenTileRef({
      chat,
      name,
      opensLive: cloudChatOpensLive(readHostDirectoryEntry(ownerHostId)),
      sessionHostId,
    });
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId === null) return ref;
  tagTabsOpenedBeforeTheirCopy(taskId, tabId, ref);
  return replaceCopiesOfListedChat(tabId, ref, ownerUserId) ?? ref;
}

/**
 * Opens a task chat only the cloud lists (a teammate's, or one of another
 * computer's) as the side list opens it ({@link prepareCloudTaskChatTile}),
 * decided when the row is pressed. A bot goes to the bots pane and a thread to
 * the side pane, as the person's own do; `mobileTarget` is the phone's tile to
 * open either in instead.
 */
export function useOpenCloudTaskChat(
  epicId: string,
  mobileTarget: MobileTileOpenTarget | null,
): (chat: CloudChatSummaryV13, name: string, pane: CloudChatPane) => void {
  const sessionHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const directory = useHostBinding()?.directory ?? null;
  return useCallback(
    (chat, name, pane) => {
      const opened = prepareCloudTaskChatTile({
        taskId: epicId,
        chatId: chat.identity.chatId,
        name,
        ownerHostId: chat.ownerHostId,
        ownerUserId: chat.identity.ownerUserId,
        sessionHostId,
        hasNoCopy: chat.headSha256 === null,
        directory,
      });
      if (openInMobileTile(epicId, opened, mobileTarget)) return;
      if (pane === "bots") openInBotsPane(epicId, opened);
      else openInSidePane(epicId, opened);
    },
    [directory, epicId, mobileTarget, sessionHostId],
  );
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
