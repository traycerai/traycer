import { use, useCallback } from "react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { teammateChatLockTooltip } from "@/lib/chats/locked-row-copy";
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
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { poolChatOpenerRef } from "@/lib/commands/sources/open/chats-subpage";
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
  const servingWitnessPresent = use(ChatServingWitnessContext) !== null;
  const directory = useHostBinding()?.directory ?? null;
  return useCallback(
    (chat, name, pane) => {
      const ref =
        poolChatOpenerRef({
          chat,
          name,
          directory,
          readingHostId: sessionHostId,
          servingWitnessPresent,
        }) ??
        makeCloudChatOpenTileRef({
          chat,
          name,
          opensLive: cloudChatOpensLive(
            readHostDirectoryEntry(chat.ownerHostId),
            servingWitnessPresent,
          ),
          sessionHostId,
        });
      if (openInMobileTile(epicId, ref, mobileTarget)) return;
      if (pane === "bots") openInBotsPane(epicId, ref);
      else openInSidePane(epicId, ref);
    },
    [directory, epicId, mobileTarget, servingWitnessPresent, sessionHostId],
  );
}

/**
 * The side list's words for a teammate's chat: on whose computer it is, and
 * that it opens read-only.
 */
export function useTeammateChatLine(
  epicId: string,
  chat: CloudChatSummaryV13,
): string {
  const name = useCollaboratorDisplayName(epicId, chat.identity.ownerUserId);
  return teammateChatLockTooltip(name);
}
