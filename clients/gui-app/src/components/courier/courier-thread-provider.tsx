import { isUnreadReply } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { useStoreWhen } from "@/hooks/use-store-when";
import { shallow } from "zustand/shallow";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  useState,
  useMemo,
  type ReactNode,
} from "react";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { ChatUnreadLookup } from "./chat-unread-lookup";
import {
  unreadMarks,
  type UnreadSource,
  type UnreadAnswer,
  type UnreadResult,
} from "./unread-reply";
import {
  CourierChatIdContext,
  CourierRowAuthorsContext,
  CourierTeamChatContext,
  CourierThreadContext,
  NewActivityLineContext,
} from "@/components/courier/courier-thread-context";
import {
  type CourierThreadMarks,
  courierThreadMarks,
  sameCourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import {
  useCourierUnseenOnShow,
  type CourierUnseen,
  type CourierVisit,
  type OpeningUnread,
} from "@/components/courier/use-courier-chat";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useSampledNowWhen } from "@/lib/relative-time";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useCourierGroupChat,
  useCourierGroupChatStore,
} from "@/stores/courier/courier-group-chat-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type {
  BotSend,
  HeldRowStart,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { DrawnGreetingAtContext } from "@/components/task-bots/drawn-greeting-context";

/** The first known new reply in this showing. */
export interface CourierUnreadLine {
  /** Held by useCourierUnseenOnShow even when all unread rows unload. */
  readonly showing: CourierVisit;
  readonly rowKey: string;
  readonly count: number | null;
  readonly more: boolean;
  /** Unloaded rows to check on a press, oldest first. */
  readonly probeRows?: readonly UnreadProbeRow[];
  readonly pending: boolean;
  readonly hasDayHeading: boolean;
  readonly target: UnreadAnswer | null;
  /** The first loaded one, where the line stands until the host names one. */
  readonly loadedReply: BotSend | null;
}

// A recount is still pending when none of the loaded bubbles are in
// this showing's interval. Only a resolved absence clears the report.
export type CourierUnreadReport =
  | CourierUnreadLine
  | {
      readonly showing: CourierVisit;
      readonly pending: true;
      readonly rowKey: null;
    }
  | null;

// The read receipt advances on opening. Capture what was unread above the
// two keyed views, so switching views never samples the advanced receipt.
const Showing = createContext<OpeningUnread | null | undefined>(undefined);

const UnreadAnswerContext = createContext<UnreadResult>(null);

function useExactAnswer() {
  const result = use(UnreadAnswerContext);
  return typeof result === "string" ? null : result;
}

function unreadResultForIndex(
  lookup: UnreadSource | "pending" | null | undefined,
  answer: UnreadResult,
): UnreadResult {
  if (!lookup || lookup === "pending") return lookup ?? null;
  if (answer !== null && answer !== "unknown") return answer;
  // A hole in the index can hide the entire start of the unread interval.
  return lookup.transcript?.skeletonComplete === false ? "pending" : "unknown";
}

export function ChatUnreadScope(props: {
  readonly source?: UnreadSource | "pending" | null;
  readonly chatId: string;
  readonly bot: boolean;
  readonly children: ReactNode;
}) {
  // The chat kind can resolve in the same commit as the first snapshot.
  // Keep the transcript mounted when it turns out to be an ordinary agent.
  const source = props.source;
  const opening = useCourierUnseenOnShow(
    props.chatId,
    props.bot,
    source && source !== "pending" ? source.transcript : undefined,
  );
  const unseen = opening?.interval ?? null;
  const [reported, setReported] = useState<{
    interval: CourierUnseen | null;
    result: UnreadResult;
  } | null>(null);
  const report = useCallback(
    (result: UnreadResult) => {
      setReported({ interval: unseen, result });
    },
    [unseen],
  );
  const answer = reported?.interval === unseen ? reported.result : "pending";
  const viewer = useThreadReadStore((state) => state.viewerId);
  const lookup = unseen && unseen.after < unseen.upTo ? source : null;
  const result = unreadResultForIndex(lookup, answer);
  return (
    <Showing value={opening}>
      <UnreadAnswerContext value={result}>
        {props.children}
        {unseen && lookup && lookup !== "pending" ? (
          <ChatUnreadLookup
            key={viewer}
            source={lookup}
            showing={unseen}
            report={report}
          />
        ) : null}
      </UnreadAnswerContext>
    </Showing>
  );
}

const NO_ROWS: readonly TranscriptListRow[] = [];

interface ThreadProps {
  readonly enabled?: boolean;
  readonly rowStartRef?: Ref<(key: string) => HeldRowStart>;
  readonly rows: readonly TranscriptListRow[];
  readonly closedOver?: ReadonlyMap<string, string>;
  readonly chatId: string;
  readonly onUnreadLineChange?: (report: CourierUnreadReport) => void;
  readonly children: ReactNode;
}

export function CourierThreadProvider(props: ThreadProps) {
  const unseen = use(Showing);
  // The opening tile and standalone conversations have no view switch.
  if (unseen === undefined)
    return (
      <ChatUnreadScope chatId={props.chatId} bot={props.enabled !== false}>
        <ThreadMarks {...props} />
      </ChatUnreadScope>
    );
  return <ThreadMarks {...props} />;
}

function firstNewActivityLine(
  rows: readonly TranscriptListRow[],
  unseen: CourierUnseen,
): string | null {
  for (const row of rows) {
    if (row.kind !== "hydrated" || row.activity?.content.kind !== "head")
      continue;
    // A closed line keeps the index time of each arrival, even when only
    // its newest body is loaded. A post alone is not an arrival.
    for (const group of row.activity.line.conversations) {
      if (
        group.parts.some(
          (part) => part.arrival && isUnreadReply(unseen, part.at),
        )
      )
        return row.key;
    }
  }
  return null;
}

function ThreadMarks(props: ThreadProps) {
  const { chatId, closedOver, enabled = true } = props;
  const rows = enabled ? props.rows : NO_ROWS;
  const now = useSampledNowWhen(enabled);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const opening = use(Showing);
  const unseen = opening?.interval ?? null;
  // The day of the fixed greeting drawn above the conversation, if one is.
  const greetedAt = use(DrawnGreetingAtContext);
  const shownGroup = useCourierGroupChat(chatId, enabled);
  const viewerUserId = useStoreWhen(
    enabled,
    {
      subscribe: useAuthStore.subscribe,
      getState: useAuthStore.getState,
      getInitialState: useAuthStore.getInitialState,
    },
    (s) => (enabled ? (s.profile?.userId ?? null) : null),
  );
  const authors = use(CourierRowAuthorsContext);
  const teamChat = use(CourierTeamChatContext);
  // Read where a task is open; a conversation drawn outside one names no owner.
  const ownerUserId = useMaybeEpicStoreWhen(
    (s) => chatRow(s.chats.byId, chatId)?.userId ?? null,
    null,
    enabled,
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
  const answer = useExactAnswer();
  const withUnread = useMemo(
    () =>
      answer === null
        ? builtMarks
        : {
            ...builtMarks,
            ...unreadMarks(answer, rows, closedOver),
            unreadReply: null,
          },
    [answer, builtMarks, rows, closedOver],
  );
  const marks = useStableValue(withUnread, sameCourierThreadMarks);
  const result = use(UnreadAnswerContext);
  const newLine = useMemo(() => {
    // A pending lookup may still put New on a personal reply. Older hosts
    // use the same loaded evidence as the reply divider.
    if (
      !unseen ||
      unseen.after >= unseen.upTo ||
      result === "pending" ||
      marks.unreadFrom !== null ||
      marks.unreadCount !== 0
    )
      return null;
    return firstNewActivityLine(rows, unseen);
  }, [rows, unseen, marks, result]);
  useImperativeHandle(
    enabled ? props.rowStartRef : null,
    () => (key: string) => ({
      opensDay: marks.dayBefore.has(key),
      afterRunEnd: marks.afterRunEnd.has(key),
    }),
    [marks],
  );
  useReportUnreadLine(
    {
      rows,
      onUnreadLineChange: enabled ? props.onUnreadLineChange : undefined,
    },
    opening?.visit ?? null,
    marks,
    marks.unreadFrom !== null && marks.dayBefore.has(marks.unreadFrom),
  );
  useEffect(() => {
    if (enabled && marks.group)
      useCourierGroupChatStore.getState().markGroup(chatId);
  }, [enabled, chatId, marks.group]);
  return (
    <CourierThreadContext value={enabled ? marks : null}>
      <CourierChatIdContext value={enabled ? chatId : null}>
        <NewActivityLineContext value={newLine}>
          {props.children}
        </NewActivityLineContext>
      </CourierChatIdContext>
    </CourierThreadContext>
  );
}

export interface UnreadProbeRow {
  readonly key: string;
  readonly ordinal: number;
}

// A turn can start before the receipt and send a reply after it. Include
// that boundary turn and let the ordinary bubble marks identify the send.
// With overlapping turns, an earlier turn can still contain an unread reply.
function missingReplyRows(
  rows: readonly TranscriptListRow[],
  line: string,
  after: number,
): readonly UnreadProbeRow[] {
  const candidates: UnreadProbeRow[] = [];
  let boundary: number | null = null;
  const index = rows.findIndex((row) => row.key === line);
  for (let i = index - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === "fold") break;
    const entry = row.kind === "hydrated" ? row.model : row.entry;
    if (
      entry?.role !== "assistant" ||
      row.key.startsWith(chatTranscriptEventRowId(""))
    )
      continue;
    if (boundary !== null && entry.createdAt < boundary) break;
    if (entry.createdAt <= after) boundary = entry.createdAt;
    if (
      row.kind === "placeholder" &&
      row.provenance === "index" &&
      !row.unavailable
    )
      candidates.push({ key: row.key, ordinal: row.ordinal });
  }
  return candidates.reverse();
}

function useReportUnreadLine(
  {
    rows,
    onUnreadLineChange,
  }: Pick<ThreadProps, "rows" | "onUnreadLineChange">,
  showing: CourierVisit | null,
  marks: Pick<
    CourierThreadMarks,
    "unreadFrom" | "unreadReply" | "unreadCount" | "unreadMore"
  > | null,
  hasDayHeading: boolean,
) {
  const result = use(UnreadAnswerContext);
  const target = useExactAnswer();
  const unreadFrom = marks?.unreadFrom ?? null;
  const unreadCount = marks?.unreadCount ?? 0;
  const unreadMore = marks?.unreadMore ?? false;
  const candidates = useMemo(
    () =>
      result === "unknown" && unreadMore && showing && unreadFrom !== null
        ? missingReplyRows(rows, unreadFrom, showing.after)
        : undefined,
    [result, unreadMore, showing, unreadFrom, rows],
  );
  const probeRows = useStableValue(
    candidates,
    (held, next) =>
      held !== undefined &&
      next !== undefined &&
      held.length === next.length &&
      held.every(
        (row, index) =>
          row.key === next[index].key && row.ordinal === next[index].ordinal,
      ),
  );
  const loadedReply = useStableValue(marks?.unreadReply ?? null, shallow);
  useLayoutEffect(() => {
    if (showing && unreadFrom === null && result === "pending") {
      onUnreadLineChange?.({ showing, pending: true, rowKey: null });
      return;
    }
    onUnreadLineChange?.(
      showing === null || unreadFrom === null
        ? null
        : {
            target,
            loadedReply,
            hasDayHeading,
            pending: result === "pending",
            showing,
            rowKey: unreadFrom,
            count: probeRows?.length ? null : unreadCount,
            more: unreadMore,
            probeRows,
          },
    );
  }, [
    onUnreadLineChange,
    showing,
    unreadFrom,
    unreadCount,
    unreadMore,
    probeRows,
    hasDayHeading,
    target,
    loadedReply,
    result,
  ]);
  useLayoutEffect(() => () => onUnreadLineChange?.(null), [onUnreadLineChange]);
}

/** Detailed keeps work steps visible, but only sends visible in Focused
 * count as replies. Keep the Detailed row keys and gaps in the loaded rows. */
export function DetailedUnreadReport(props: {
  readonly rows: readonly TranscriptListRow[];
  readonly closedOver?: ReadonlyMap<string, string>;
  readonly project: () => readonly ChatMessage[];
  readonly onUnreadLineChange: (report: CourierUnreadReport) => void;
}) {
  const { rows, project, closedOver } = props;
  const opening = use(Showing);
  const unseen = opening?.interval ?? null;
  const answer = useExactAnswer();
  const marks = useMemo(() => {
    if (answer !== null)
      return { ...unreadMarks(answer, rows, closedOver), unreadReply: null };
    if (unseen === null || unseen.after >= unseen.upTo) return null;
    const byId = new Map(project().map((message) => [message.id, message]));
    const projected: TranscriptListRow[] = [];
    for (const row of rows) {
      if (row.kind !== "hydrated" || row.activity !== undefined) {
        projected.push(row);
        continue;
      }
      const model = byId.get(row.model.id);
      // Detailed parts index the original segments. Count the whole Focused
      // turn once at its first loaded Detailed key, even if that is a later part.
      if (model) projected.push({ ...row, model, part: null });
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
  }, [rows, project, unseen, answer, closedOver]);
  useReportUnreadLine(props, opening?.visit ?? null, marks, false);
  return null;
}
