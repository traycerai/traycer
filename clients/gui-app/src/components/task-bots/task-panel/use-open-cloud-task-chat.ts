import {
  placedTranscriptJump,
  type TranscriptJumpPlacement,
} from "@/lib/chats/request-placed-transcript-jump";
import { statedCloudChatPublicId } from "@/lib/chats/held-chat-public-id";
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
import { tagTabsOpenedBeforeTheirCopy } from "@/lib/canvas/tile-open/tag-tabs-opened-before-copy";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
): (
  chat: CloudChatSummaryV13,
  name: string,
  pane: CloudChatPane,
) => TranscriptJumpPlacement | null {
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
      const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
      if (tabId !== null) tagTabsOpenedBeforeTheirCopy(epicId, tabId, ref);
      const keptCopy =
        tabId === null
          ? null
          : replaceCopiesOfListedChat(tabId, ref, chat.identity.ownerUserId);
      const opened = keptCopy ?? ref;
      const mobile = openInMobileTile(epicId, opened, mobileTarget);
      const open = pane === "bots" ? openInBotsPane : openInSidePane;
      return placedTranscriptJump(
        mobile === null ? open(epicId, opened) : mobile.opened,
        {
          chatId: chat.identity.chatId,
          publicId: statedCloudChatPublicId(chat),
        },
      );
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
