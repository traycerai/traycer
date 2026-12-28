import { useEffect, type ReactNode } from "react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  dropDoneChange,
  isAtPlace,
  useDoneChange,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";
import { holdRoleChangeWindow } from "@/lib/chat-role-change/role-change-windows";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The last change of the task that is done. It is over once the list has the
 * chat somewhere else.
 */
export function RoleChangeHeading(props: {
  readonly epicId: string;
  /** What stands there while there is no such change. */
  readonly otherwise: ReactNode;
}): ReactNode {
  const { epicId } = props;
  useEffect(() => holdRoleChangeWindow(epicId), [epicId]);
  const done = useDoneChange(epicId);
  const chat = useEpicStore((state) =>
    done === null ? null : chatRow(state.chats.byId, done.chatId),
  );
  const isOver = done !== null && chat !== null && !isAtPlace(chat, done);
  useEffect(() => {
    if (isOver) dropDoneChange(epicId, done);
  }, [epicId, done, isOver]);
  return done === null || chat === null || isOver ? (
    props.otherwise
  ) : (
    <Sentence done={done} chat={chat} />
  );
}

/** Only the names in it are cut. With little room it takes more lines first. */
export function Sentence(props: {
  readonly done: DoneChange;
  readonly chat: ChatProjection;
}): ReactNode {
  const { place } = props.done;
  const botId = place.kind === "bot" ? null : place.botChatId;
  const bot = useEpicStore((state) =>
    botId === null ? null : chatRow(state.chats.byId, botId),
  );
  return (
    <p className="flex min-w-0 gap-x-1 @max-2xl:flex-wrap">
      <TruncatedTextWithTooltip
        text={displayTitle(props.chat.title, place.kind)}
        className="truncate"
      />
      {place.kind === "bot" ? (
        <span className="shrink-0"> is a bot now</span>
      ) : (
        <>
          <span className="shrink-0"> is a thread of </span>
          <TruncatedTextWithTooltip
            text={displayTitle(bot?.title ?? "", "bot")}
            className="truncate"
          />
          <span className="shrink-0"> now</span>
        </>
      )}
    </p>
  );
}
