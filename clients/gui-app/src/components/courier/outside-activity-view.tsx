import { v4 as uuidv4 } from "uuid";
import { useHoldChat } from "@/hooks/chats/use-chat-lookups";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useChatById, useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { displayTitle } from "@/lib/display-title";
import { useActivityReplies } from "./use-activity-replies";
import { useEffect, useMemo, type ReactNode } from "react";
import { LegendList } from "@legendapp/list/react";
import { ChatTranscriptPlaceholderRow } from "@/components/chat/chat-transcript-placeholder-row";
import { ChatMessage } from "@/components/chat/chat-message";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { formatCount } from "@/lib/format-count";
import { cn } from "@/lib/utils";
import { A2AOpenStoreProvider } from "@/stores/chats/a2a-open-store";
import { useActivityGroupStoreFromContext } from "@/stores/chats/activity-group-open-store-context";
import { useStore } from "zustand";
import { ChatFindForceStoreProvider } from "@/stores/chats/chat-find-force-store";
import { ChatOpenStoreScopeProvider } from "@/stores/chats/open-store-scope";
import type {
  OutsideActivityFilter,
  OutsideActivityTileRef,
} from "@/stores/epics/canvas/types";
import { useConversationTabTitle } from "@/components/epic-canvas/canvas/use-conversation-tab-title";
import {
  activityTabDemand,
  conversationDemand,
  orderedConversations,
  type ActivityLine,
  type Conversation,
} from "./outside-activity";
import { ActivityTabContentContext } from "./outside-activity-context";
import { CourierButtonsFitContext } from "./use-courier-action-room";
import {
  ConversationPreview,
  OutsideConversationMessage,
} from "./outside-fold-divider";

const FILTERS: readonly [OutsideActivityFilter, string][] = [
  ["all", "All"],
  ["answered", "Answered"],
  ["unanswered", "Not answered"],
  ["failed", "Not sent"],
];
const NO_BACKGROUND_TOOLS: ReadonlySet<string> = new Set();

type HoldRows = (ordinals: readonly number[]) => () => void;

function WorkerAnswer({ chatId }: { readonly chatId: string }): ReactNode {
  useHoldChat(chatId);
  const chat = useChatById(chatId);
  const epicId = useMaybeOpenEpicId();
  const titleKind = useChatTitleKind(chatId);
  const { openTile } = useEpicTileNavigation();
  const hostId = chat?.hostId;
  if (!epicId || !hostId || chat.chatKind !== "agent" || chat.pendingMove)
    return <span className="text-ui-xs text-muted-foreground">Answered</span>;
  const name = displayTitle(chat.title, titleKind);
  return (
    <div className="text-ui-xs text-muted-foreground">
      Answered by{" "}
      <button
        type="button"
        className="max-w-full rounded-sm text-left font-medium wrap-anywhere text-foreground underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-foreground/70"
        onClick={() =>
          openTile(
            tileIntent(
              { id: chatId, instanceId: uuidv4(), type: "chat", hostId, name },
              { epicId },
              "explicit",
              "direct_ui",
            ),
            "user",
          )
        }
      >
        {name}
      </button>
    </div>
  );
}

function ConversationRow(props: {
  readonly group: Conversation;
  readonly filter: OutsideActivityFilter;
  readonly heading: boolean;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly onDemand: HoldRows;
}): ReactNode {
  const { group, expanded, onDemand } = props;
  const question =
    props.filter === "unanswered" &&
    !expanded &&
    group.firstUnansweredIndex !== undefined
      ? group.parts[group.firstUnansweredIndex]
      : undefined;
  const preview = question
    ? { ...group, parts: [question], active: 0, held: 0 }
    : group;
  // Only mounted previews hold rows. A thread can span disjoint parts of the chat.
  const ordinals = useStableValue(
    conversationDemand(preview, expanded),
    (a, b) => a.length === b.length && a.every((value, i) => value === b[i]),
  );
  useEffect(
    () => (ordinals.length ? onDemand(ordinals) : undefined),
    [onDemand, ordinals],
  );
  return (
    <div className="min-w-0">
      <ConversationPreview
        group={preview}
        expanded={expanded}
        heading={props.heading}
        toggle={props.toggle}
      />
      {expanded
        ? group.parts.map(({ row, arrival }) =>
            row.kind === "hydrated" ? (
              <OutsideConversationMessage
                key={row.key}
                group={group}
                message={row.model}
              >
                <ChatMessage
                  message={row.model}
                  part={row.part}
                  actions={null}
                  backgroundToolBlockIds={NO_BACKGROUND_TOOLS}
                  nextStepActions={null}
                />
                {arrival?.workerAnswer ? (
                  <WorkerAnswer chatId={arrival.workerAnswer.chatId} />
                ) : null}
              </OutsideConversationMessage>
            ) : (
              <ChatTranscriptPlaceholderRow
                key={row.key}
                ordinal={row.ordinal}
                entry={row.entry}
                heightMemory={null}
              />
            ),
          )
        : null}
    </div>
  );
}

function ActivityTitle({
  line,
  node,
}: {
  readonly node: OutsideActivityTileRef;
  readonly line: Pick<ActivityLine, "name" | "providers" | "day">;
}): ReactNode {
  const title = useConversationTabTitle({
    ...node,
    name: line.name,
    day: line.day,
  });
  return (
    <h2 className="hidden h-10 min-w-0 md:flex shrink-0 items-center gap-2 border-b px-4 text-ui-sm font-semibold">
      {line.providers.slice(0, 3).map((provider) => (
        <ExternalProviderMark key={provider} provider={provider} />
      ))}
      <span className="truncate">{title}</span>
    </h2>
  );
}

export function ActivityGone(): ReactNode {
  return (
    <p role="status" className="p-4 text-ui-sm text-muted-foreground">
      This activity is no longer available.
    </p>
  );
}

function atPlace(
  line: ActivityLine | null,
  place: string | null,
): Pick<
  ActivityLine,
  | "name"
  | "providers"
  | "day"
  | "complete"
  | "conversations"
  | "answered"
  | "unanswered"
  | "failed"
  | "count"
> | null {
  if (!line || place === null) return line;
  const conversations = line.conversations.filter(
    (group) => group.place === place,
  );
  if (!conversations.length) return null;
  const [first] = conversations;
  const sum = (key: "answered" | "unanswered" | "failed" | "count") =>
    conversations.reduce((n, group) => n + group[key], 0);
  return {
    day: line.day,
    complete: line.complete,
    name: first.name,
    providers: [first.provider],
    conversations,
    count: sum("count"),
    answered: sum("answered"),
    unanswered: sum("unanswered"),
    failed: sum("failed"),
  };
}

export function OutsideActivityView(props: {
  readonly node: OutsideActivityTileRef;
  readonly line: ActivityLine | null;
  readonly onFilter: (filter: OutsideActivityFilter) => void;
  readonly onDemand: HoldRows;
}): ReactNode {
  const { node, onFilter, onDemand } = props;
  const hold = useMemo(() => activityTabDemand(onDemand), [onDemand]);
  const line = useMemo(
    () => atPlace(props.line, node.place),
    [props.line, node.place],
  );
  useActivityReplies(props.line);
  const { instanceId } = node;
  const filter =
    node.filter === "failed" && line?.complete && !line.failed
      ? "all"
      : node.filter;
  useEffect(() => {
    if (filter !== node.filter) onFilter(filter);
  }, [filter, node.filter, onFilter]);
  const choices = useActivityGroupStoreFromContext();
  const opened = useStore(choices, (state) => state.openIds);
  // Keep an open thread in sight when its pending reply arrives.
  const groups = useMemo(
    () =>
      orderedConversations(
        line?.conversations.filter(
          (group) =>
            filter === "all" || group[filter] > 0 || opened.has(group.id),
        ) ?? [],
      ),
    [filter, line, opened],
  );
  if (line === null) return <ActivityGone />;
  const severalPlaces = line.conversations.some(
    (group) => group.place !== line.conversations[0].place,
  );
  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-col bg-canvas">
      <ActivityTitle line={line} node={node} />
      <div className="flex flex-wrap gap-1.5 px-4 py-3 @3xl:px-10">
        {FILTERS.map(([choice, label]) => {
          if (choice === "failed" && !line.failed) return null;
          const count = choice === "all" ? line.count : line[choice];
          return (
            <button
              key={choice}
              type="button"
              aria-pressed={filter === choice}
              className={cn(
                "rounded-md border px-2 py-1 text-ui-xs hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11",
                filter === choice
                  ? "bg-foreground/8 text-foreground"
                  : "text-muted-foreground",
                choice === "failed" && "text-destructive",
                choice === "failed" &&
                  filter === choice &&
                  "border-destructive/50 bg-destructive/15 hover:bg-destructive/20",
              )}
              onClick={() => {
                if (filter === choice) return;
                onFilter(choice);
              }}
            >
              {line.complete ? `${label} ${formatCount(count)}` : label}
            </button>
          );
        })}
      </div>
      <ActivityTabContentContext value>
        <ChatOpenStoreScopeProvider value={instanceId}>
          <ChatFindForceStoreProvider tileInstanceId={instanceId}>
            <A2AOpenStoreProvider store={null}>
              {/* A message can be as wide as the list, with no free room at its
                  right, so its actions are behind the three dots, and what
                  reaches the list's edge makes the room they take. */}
              <CourierButtonsFitContext value={false}>
                <div className="mx-4 mb-4 @3xl:mx-10 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-foreground/3 p-2 md:pointer-fine:[--courier-dots-inset:2.375rem]">
                  <LegendList<Conversation>
                    key={filter}
                    data={groups}
                    extraData={opened}
                    keyExtractor={(group) => group.id}
                    estimatedItemSize={52}
                    maintainVisibleContentPosition={{ data: true, size: true }}
                    renderItem={({ item, index }) => {
                      const previous = groups[index - 1];
                      const heading =
                        severalPlaces &&
                        (index === 0 || previous.place !== item.place);
                      return (
                        <ConversationRow
                          group={item}
                          filter={filter}
                          heading={heading}
                          expanded={opened.has(item.id)}
                          toggle={() =>
                            choices
                              .getState()
                              .setOpen(item.id, !opened.has(item.id))
                          }
                          onDemand={hold}
                        />
                      );
                    }}
                  />
                </div>
              </CourierButtonsFitContext>
            </A2AOpenStoreProvider>
          </ChatFindForceStoreProvider>
        </ChatOpenStoreScopeProvider>
      </ActivityTabContentContext>
    </div>
  );
}
