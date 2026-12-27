import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import {
  useComputerReturnPossible,
  useExistingChatSessionHandle,
} from "@/lib/registries/chat-session-registry";

export const CHAT_COMPUTER_RETURN =
  "Reconnecting to your computer. Sending is paused.";

/** An open chat that lost its computer, as distinct from opening an offline copy. */
export function useChatComputerReturn(
  chat: {
    readonly epicId: string;
    readonly chatId: string;
    readonly ownerHostId: string;
    readonly ownerUserId: string | undefined;
    readonly handle: { readonly userId: string | null } | null;
  },
  ownerRefusesStore: boolean,
): boolean {
  const { epicId, chatId, ownerUserId, handle } = chat;
  const hostId =
    !ownerRefusesStore &&
    ownerUserId !== undefined &&
    handle?.userId === ownerUserId
      ? chat.ownerHostId
      : null;
  const previous = useExistingChatSessionHandle(epicId, chatId, hostId);
  const possible = useComputerReturnPossible(previous);
  const canReturn = useComputerLeaseAllowsReturn(hostId, "copy");
  return (
    possible &&
    canReturn &&
    previous?.servingHostId === hostId &&
    previous.userId === ownerUserId
  );
}

/** A resting sandbox must keep its Start action, even with a retained lease. */
export function useComputerLeaseAllowsReturn(
  hostId: string | null,
  view: "live" | "copy",
): boolean {
  const computer = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  return (
    computer !== null &&
    !isStartedHostEntry(computer) &&
    // The copy can explain a missing lease during discovery. Only an actual
    // lease can hold off the actions that replace a live editor.
    (lease === null ? view === "copy" : lease.status !== "dead")
  );
}
