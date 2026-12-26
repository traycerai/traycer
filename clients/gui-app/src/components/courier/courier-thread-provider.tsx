import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import {
  CourierChatIdContext,
  CourierRowAuthorsContext,
  CourierTeamChatContext,
  CourierThreadContext,
} from "@/components/courier/courier-thread-context";
import {
  courierThreadMarks,
  sameCourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import {
  useCourierUnseenOnShow,
  type CourierUnseen,
} from "@/components/courier/use-courier-chat";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useSampledNow } from "@/lib/relative-time";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useCourierGroupChat,
  useCourierGroupChatStore,
} from "@/stores/courier/courier-group-chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { DrawnGreetingAtContext } from "@/components/task-bots/drawn-greeting-context";

/** The first loaded new reply and how many are known in this showing. */
export interface CourierUnreadLine {
  /** Held by useCourierUnseenOnShow even when all unread rows unload. */
  readonly showing: CourierUnseen;
  readonly rowKey: string;
  readonly count: number;
  readonly more: boolean;
}

export function CourierThreadProvider(props: {
  /** What the list draws: the projected rows. */
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly chatId: string;
  readonly onUnreadLineChange?: (line: CourierUnreadLine | null) => void;
  readonly children: ReactNode;
}) {
  const { rows, chatId } = props;
  const now = useSampledNow();
  const today = new Date(now).setHours(0, 0, 0, 0);
  const unseen = useCourierUnseenOnShow(chatId);
  // The day of the fixed greeting drawn above the conversation, if one is.
  const greetedAt = use(DrawnGreetingAtContext);
  const shownGroup = useCourierGroupChat(chatId);
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  const authors = use(CourierRowAuthorsContext);
  const teamChat = use(CourierTeamChatContext);
  // Read where a task is open; a conversation drawn outside one names no owner.
  const ownerUserId = useMaybeEpicStore(
    (s) => chatRow(s.chats.byId, chatId)?.userId ?? null,
    null,
  );
  const builtMarks = useMemo(
    () =>
      courierThreadMarks(rows, {
        now: today,
        unseen,
        greetedAt,
        teamChat,
        group: shownGroup,
        viewerUserId,
        ownerUserId,
        authors,
      }),
    [
      rows,
      today,
      unseen,
      greetedAt,
      teamChat,
      shownGroup,
      viewerUserId,
      ownerUserId,
      authors,
    ],
  );
  // Every bubble reads the marks, and each rows change builds them again.
  const marks = useStableValue(builtMarks, sameCourierThreadMarks);
  const { onUnreadLineChange } = props;
  const { unreadFrom, unreadCount, unreadMore } = marks;
  useLayoutEffect(() => {
    onUnreadLineChange?.(
      unseen === null || unreadFrom === null
        ? null
        : {
            showing: unseen,
            rowKey: unreadFrom,
            count: unreadCount,
            more: unreadMore,
          },
    );
  }, [onUnreadLineChange, unseen, unreadFrom, unreadCount, unreadMore]);
  useLayoutEffect(() => () => onUnreadLineChange?.(null), [onUnreadLineChange]);
  const markGroup = useCourierGroupChatStore((s) => s.markGroup);
  useEffect(() => {
    if (marks.group) markGroup(chatId);
  }, [chatId, markGroup, marks.group]);
  return (
    <CourierThreadContext value={marks}>
      <CourierChatIdContext value={chatId}>
        {props.children}
      </CourierChatIdContext>
    </CourierThreadContext>
  );
}
