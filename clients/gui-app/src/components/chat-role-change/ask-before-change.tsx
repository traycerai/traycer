import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { MakeRoleQuestion } from "@/components/chat-role-change/make-role-dialog";
import { useChangeTo } from "@/components/chat-role-change/use-change-to";
import {
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import {
  standingOf,
  useChatChange,
} from "@/lib/chat-role-change/role-change-store";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { displayTitle } from "@/lib/display-title";
import { useEpicAwaitsConversion } from "@/lib/epic-selectors";

/**
 * Asks before a chat is changed to what was chosen, and changes it. How that
 * goes, its row says. It closes by itself, and nothing is sent, when the chat
 * moves or cannot be changed to that any more.
 */
export function AskBeforeChange(
  props: ChatOnComputer & {
    readonly place: ChatRolePlace;
    /** The control it was chosen with, `null` for what had the focus. */
    readonly returnFocusTo: OverlayActivation | null;
    /** The row is about to say how the change goes. */
    readonly onSay: (() => void) | null;
    readonly onClose: () => void;
  },
): ReactNode {
  const { epicId, chat, hostId, place, onClose } = props;
  const offered = useOfferedPlaces(props);
  const isOff = useComputerIsOff(hostId);
  const isOnItsWay = useChatChange(epicId, chat)?.kind === "on-its-way";
  const migrates = useEpicAwaitsConversion();
  const changeTo = useChangeTo(props);
  const [stood] = useState(() => standingOf(chat));
  const isOver =
    offered === null ||
    // A computer that is off says so once it is pressed.
    !(isOff || offered.some((each) => each === place.kind)) ||
    isOnItsWay ||
    migrates ||
    standingOf(chat) !== stood;
  const from = chat.chatKind === "thread" ? "thread" : "agent";
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (isOver) close();
  }, [isOver]);
  return isOver ? null : (
    <MakeRoleQuestion
      chatId={chat.id}
      title={displayTitle(chat.title, from)}
      from={from}
      place={place}
      isPending={false}
      cannotMake={false}
      returnFocusTo={props.returnFocusTo}
      close={onClose}
      onMake={() => {
        onClose();
        props.onSay?.();
        changeTo(place);
      }}
    />
  );
}
