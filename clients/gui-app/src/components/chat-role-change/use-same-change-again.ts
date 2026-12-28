import { useChangeTo } from "@/components/chat-role-change/use-change-to";
import {
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import { useEpicStore } from "@/hooks/use-epic-store";
import { canTryAgain } from "@/lib/chat-role-change/refusal-words";
import {
  standingOf,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";

/**
 * Makes a refused change again without asking, so `null` unless it is the very
 * change that was asked about: the chat stands where it stood, and a thread
 * goes to the bot it works for now.
 */
export function useSameChangeAgain(
  chatOnComputer: ChatOnComputer,
  refused: RefusedChange | null,
): (() => void) | null {
  const { chat, hostId } = chatOnComputer;
  const offered = useOfferedPlaces(chatOnComputer);
  const isOff = useComputerIsOff(hostId);
  const changeTo = useChangeTo(chatOnComputer);
  const botChatId = useEpicStore(
    (state) => workerThreadPlace(state, chat.id)?.botChatId,
  );
  if (refused === null || offered === null) return null;
  const { place, stoodAtPress, refusal } = refused;
  if (
    place === null ||
    stoodAtPress !== standingOf(chat) ||
    !canTryAgain(refusal) ||
    !(isOff || offered.some((each) => each === place.kind)) ||
    (place.kind === "thread" && place.botChatId !== botChatId)
  )
    return null;
  return () => {
    changeTo(place);
  };
}
