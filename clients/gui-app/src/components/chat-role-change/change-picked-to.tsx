import type { ReactNode } from "react";
import { ChangeChatsTo } from "@/components/chat-role-change/change-to";
import type { ChatPicking } from "@/components/chat-role-change/use-chat-picking";
import {
  changeChatRoles,
  refuseWhileOff,
} from "@/lib/chat-role-change/change-chat-role";
import { standingOf } from "@/lib/chat-role-change/role-change-store";
import { useComputersOff } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";

/** The button of the chats that are picked together. */
export function ChangePickedTo(props: {
  readonly epicId: string;
  readonly picking: ChatPicking;
  /** Called as the change starts. */
  readonly onChange: () => void;
  /** The button. */
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, picking } = props;
  const { offered, picked } = picking;
  const off = useComputersOff(
    picked.flatMap(({ hostId }) => (hostId === null ? [] : [hostId])),
  );
  const wayTo = useRoleChangeWay();
  const chats = picked.map((chat) => ({
    chat,
    offered: off.has(chat.hostId ?? "") ? null : (offered.get(chat.id) ?? []),
  }));
  return (
    <ChangeChatsTo
      // An open list closes when a chat moves or its computer goes off.
      key={JSON.stringify(
        chats.map((each) => [
          each.chat.id,
          standingOf(each.chat),
          each.offered === null,
        ]),
      )}
      epicId={epicId}
      chats={chats}
      onChoose={(place) => {
        props.onChange();
        void changeChatRoles(epicId, picked, place, wayTo);
      }}
      onPressInstead={
        chats.some((each) => each.offered !== null)
          ? null
          : () => {
              for (const chat of picked)
                if (chat.hostId !== null)
                  refuseWhileOff(epicId, chat.hostId, chat);
            }
      }
    >
      {props.children}
    </ChangeChatsTo>
  );
}
