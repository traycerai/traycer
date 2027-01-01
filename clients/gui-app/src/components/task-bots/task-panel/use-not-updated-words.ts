import { useHostUnreached } from "@/hooks/host/use-host-unreached";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import {
  useHostReportsCurrentTraycer,
  useHostReportsOlderTraycer,
} from "@/lib/bots-in-tasks/older-computer-version";
import {
  NOT_UPDATED_ROW_LINE,
  OPEN_TASK_THERE_SENTENCE,
  ownUnlabelledNotice,
  teammateUnlabelledNotice,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatOpensLive } from "@/lib/chats/chat-open-tile-ref";
import { hostNameFromLabel } from "@/lib/host/host-name";

/** What a row says of a chat its own computer has not labelled yet. */
export interface NotUpdatedWords {
  /** The row's short line. */
  readonly line: string;
  /** Why, and what makes it a bot or an agent of one. */
  readonly notice: string;
  /** Opening the task on its computer, where that is known to update it. */
  readonly openThere: string | null;
}

/**
 * The words for a cloud-listed chat's row while its own computer has not
 * labelled it (`unlabelled`), else `null`.
 *
 * A teammate's names its owner and both steps, since their computer's version
 * is not visible from here. The person's own names its computer and says only
 * the step that applies: on an older Traycer by the computers list, the update
 * there ({@link olderComputerNotice}); offline and on a current Traycer,
 * opening the task there, since its copy opens here; otherwise no step, since
 * opening it here reaches its computer, which labels it then, or nothing says
 * which step it needs.
 */
export function useNotUpdatedWords(
  epicId: string,
  chat: Pick<CloudChatSummaryV13, "isOwnedByViewer" | "ownerHostId"> & {
    readonly identity: Pick<CloudChatSummaryV13["identity"], "ownerUserId">;
  },
  unlabelled: boolean,
): NotUpdatedWords | null {
  const theirs = !chat.isOwnedByViewer;
  const ownerName = useCollaboratorDisplayName(
    unlabelled && theirs ? epicId : "",
    chat.identity.ownerUserId,
  );
  const hostId = unlabelled && !theirs ? chat.ownerHostId : null;
  const entry = useHostDirectoryEntry(hostId);
  const older = useHostReportsOlderTraycer(hostId);
  const current = useHostReportsCurrentTraycer(hostId);
  const opensCopy = !cloudChatOpensLive(entry);
  const unreached = useHostUnreached(
    opensCopy && current && !older ? entry : null,
  );
  if (!unlabelled) return null;
  if (theirs) {
    return {
      line: NOT_UPDATED_ROW_LINE,
      notice: teammateUnlabelledNotice(ownerName),
      openThere: null,
    };
  }
  const computerName = hostNameFromLabel(
    entry?.label ?? null,
    chat.ownerHostId,
  );
  if (older) {
    return {
      line: CHAT_POWERS_ROW_LINE.older,
      notice: olderComputerNotice(computerName, "chat"),
      openThere: null,
    };
  }
  return {
    line: NOT_UPDATED_ROW_LINE,
    notice: ownUnlabelledNotice({
      computerName,
      opensCopy,
      current,
      unreached,
    }),
    openThere: opensCopy && current ? OPEN_TASK_THERE_SENTENCE : null,
  };
}
