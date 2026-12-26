import type { ReactNode } from "react";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import { useOpenChangeHost } from "@/components/epic-canvas/renderers/use-open-change-host";
import { Button } from "@/components/ui/button";
import { useChatOwnerCopyFacts } from "@/hooks/environment/use-team-environment-ownership";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import type { TriggerProposalSession } from "./trigger-proposal-context";

/**
 * The computer a bot is on by name, `null` on a sandbox, which starts for its
 * events by itself, and for one that isn't known.
 */
function useBotComputer(hostId: string): { readonly name: string } | null {
  const { entries } = useHostDirectoryReading(true);
  const host = entries?.find((entry) => entry.hostId === hostId);
  if (
    host === undefined ||
    (isRemoteHostDirectoryEntry(host) && host.sandbox !== null)
  )
    return null;
  const name = hostNameFromLabel(host.label, hostId);
  return { name: name === UNNAMED_HOST_LABEL ? "my computer" : name };
}

/**
 * Under a trigger that runs: the bot gets its events only while its computer
 * is on.
 */
export function BotHostLine(props: {
  readonly session: TriggerProposalSession;
  /** What waits meanwhile, as the sentence's subject: "Incidents". */
  readonly waiting: string;
}): ReactNode {
  const { session, waiting } = props;
  const computer = useBotComputer(session.hostId);
  if (computer === null) return null;
  return (
    <div
      data-find-skip=""
      data-mobile-shell-touch-scope=""
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5"
    >
      <p className="m-0 min-w-0 text-ui-xs wrap-anywhere text-muted-foreground">
        I only answer while {computer.name} is on. {waiting} wait until it’s
        back.
      </p>
      <ChangeHostButton session={session} />
    </div>
  );
}

/**
 * Opens the window that moves the bot's chat, also while its computer is off.
 * Nothing on a sandbox, nor for someone the server would refuse.
 */
export function ChangeHostButton(props: {
  readonly session: TriggerProposalSession;
}): ReactNode {
  const { bot, hostId, tabId } = props.session;
  const openChangeHost = useOpenChangeHost();
  const computer = useBotComputer(hostId);
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const { ownedByViewer, environmentOwned } = useChatOwnerCopyFacts(
    bot.botOwnerKey,
    hostId,
    bot.botChatId,
  );
  const name = useReplyQuoteBot()?.botName ?? "";
  if (
    computer === null ||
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
