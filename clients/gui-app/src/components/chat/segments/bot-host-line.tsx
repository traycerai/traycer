import type { ReactNode } from "react";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import { useOpenChangeHost } from "@/components/epic-canvas/renderers/use-open-change-host";
import { Button } from "@/components/ui/button";
import { useChatOwnerCopyFacts } from "@/hooks/environment/use-team-environment-ownership";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import type { TriggerProposalSession } from "./trigger-proposal-context";

/**
 * Opens the window that moves the bot's chat, also while its computer is off.
 * Nothing on a sandbox, nor for someone the server would refuse.
 */
export function ChangeHostButton(props: {
  readonly session: TriggerProposalSession;
}): ReactNode {
  const { bot, hostId, tabId } = props.session;
  const openChangeHost = useOpenChangeHost();
  const { entries } = useHostDirectoryReading(true);
  const host = entries?.find((entry) => entry.hostId === hostId);
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const { ownedByViewer, environmentOwned } = useChatOwnerCopyFacts(
    bot.botOwnerKey,
    hostId,
    bot.botChatId,
  );
  const name = useReplyQuoteBot()?.botName ?? "";
  if (
    host === undefined ||
    (isRemoteHostDirectoryEntry(host) && host.sandbox !== null) ||
    tabId === undefined ||
    !canEditTask ||
    !(ownedByViewer || environmentOwned)
  )
    return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() =>
        openChangeHost({
          chat: {
            epicId: bot.taskId,
            tabId,
            chatId: bot.botChatId,
            sourceHostId: hostId,
            sourceOwnerUserId: bot.botOwnerKey,
          },
          name,
          pickedHostId: null,
        })
      }
    >
      Change host
    </Button>
  );
}
