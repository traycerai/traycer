import {
  createContext,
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
  type CourierThreadMarks,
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
import type { ChatMessage } from "@/stores/composer/chat-store";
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

// The read receipt advances on opening. Capture what was unread above the
// two keyed views, so switching views never samples the advanced receipt.
const Showing = createContext<CourierUnseen | null | undefined>(undefined);

export function ChatUnreadScope(props: {
  readonly chatId: string;
  readonly bot: boolean;
  readonly children: ReactNode;
}) {
  if (!props.bot) return props.children;
  return (
    <CourierUnreadScope chatId={props.chatId}>
      {props.children}
    </CourierUnreadScope>
  );
}

function CourierUnreadScope(props: {
  readonly chatId: string;
  readonly children: ReactNode;
}) {
  const unseen = useCourierUnseenOnShow(props.chatId);
  return <Showing value={unseen}>{props.children}</Showing>;
}

interface ThreadProps {
  readonly rows: readonly TranscriptListRow[];
  readonly chatId: string;
  readonly onUnreadLineChange?: (line: CourierUnreadLine | null) => void;
  readonly children: ReactNode;
}

export function CourierThreadProvider(props: ThreadProps) {
  const unseen = use(Showing);
  // The opening tile and standalone conversations have no view switch.
  if (unseen === undefined)
    return (
      <CourierUnreadScope chatId={props.chatId}>
        <ThreadMarks {...props} />
      </CourierUnreadScope>
    );
  return <ThreadMarks {...props} />;
}

function ThreadMarks(props: ThreadProps) {
  const { rows, chatId } = props;
  const now = useSampledNow();
  const today = new Date(now).setHours(0, 0, 0, 0);
  const unseen = use(Showing) ?? null;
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
  useReportUnreadLine(unseen, marks, props.onUnreadLineChange);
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

function useReportUnreadLine(
  unseen: CourierUnseen | null,
  marks: Pick<
    CourierThreadMarks,
    "unreadFrom" | "unreadCount" | "unreadMore"
  > | null,
  onUnreadLineChange: ThreadProps["onUnreadLineChange"],
) {
  const unreadFrom = marks?.unreadFrom ?? null;
  const unreadCount = marks?.unreadCount ?? 0;
  const unreadMore = marks?.unreadMore ?? false;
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
}

/** Detailed keeps work steps visible, but only sends visible in Focused
 * count as replies. Keep the Detailed row keys and gaps in the loaded rows. */
export function DetailedUnreadReport(props: {
  readonly rows: readonly TranscriptListRow[];
  readonly project: () => readonly ChatMessage[];
  readonly onUnreadLineChange: (line: CourierUnreadLine | null) => void;
}) {
  const { rows, project, onUnreadLineChange } = props;
  const unseen = use(Showing) ?? null;
  const marks = useMemo(() => {
    if (unseen === null || unseen.after >= unseen.upTo) return null;
    const byId = new Map(project().map((message) => [message.id, message]));
    const projected: TranscriptListRow[] = [];
    for (const row of rows) {
      if (row.kind !== "hydrated") {
        projected.push(row);
        continue;
      }
      const model = byId.get(row.model.id);
      if (model) projected.push({ ...row, model });
    }
    return courierThreadMarks(projected, {
      now: unseen.upTo,
      unseen,
      greetedAt: null,
      teamChat: false,
      group: false,
      viewerUserId: null,
      ownerUserId: null,
      authors: null,
    });
  }, [rows, project, unseen]);
  useReportUnreadLine(unseen, marks, onUnreadLineChange);
  return null;
}
