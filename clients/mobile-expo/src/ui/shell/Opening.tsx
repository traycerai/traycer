import { useEffect, useState } from "react";
import { View } from "react-native";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import type { Chat, ComputerClient } from "../../client";
import { common } from "../appearance";
import {
  useHostList,
  usePlaces,
  useTaskLive,
  type TaskLive,
} from "../task/live";
import { openShared } from "../task/published";
import { liveChat, opensLive } from "../task/published/where";
import { EmptyState } from "./controls";
import type { Place } from "./frame";
import { useFrame } from "./frame-context";
import { useNavigator } from "./navigator";
import { SkeletonRows } from "./rows";
import { TaskPage } from "./TaskPage";
import { toast } from "./toast";

type OpeningPlace = Extract<Place, { kind: "opening" }>;

/** A task, or a chat known only by its id, on its way to the screen. */
export function Opening({ place }: { place: OpeningPlace }) {
  const { computer } = useFrame();
  return (
    <TaskPage task={place.task} title={place.task.title}>
      {computer && <Finding computer={computer} place={place} />}
    </TaskPage>
  );
}

/** A computer hears of chats on the person's other ones a moment after it answers. */
const LATE_MS = 4_000;

function Finding({
  computer,
  place: { task, chatId, focus },
}: {
  computer: ComputerClient;
  place: OpeningPlace;
}) {
  const { dispatch } = useFrame();
  const go = useNavigator();
  const { live, retry } = useTaskLive(computer, task.id);
  const places = usePlaces(computer);
  const placesRead = useHostList(computer).status === "ready";
  const read = live.status === "ready";
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!read) return;
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, [read]);
  useEffect(() => {
    const row = chatId
      ? live.rows.find((item) => item.id === chatId && !item.pendingMove)
      : firstRow(live);
    if (row) {
      dispatch({ type: "chat", task, chat: chatOf(row, live), focus });
      return;
    }
    if (!read) return;
    if (!chatId) {
      if (late || live.cloudStatus !== "loading")
        dispatch({ type: "panel", task, panel: "bots" });
      return;
    }
    const shared = live.cloudChats.find(
      ({ identity }) => identity.chatId === chatId,
    );
    if (shared && (placesRead || late)) {
      if (opensLive(shared, places)) {
        dispatch({ type: "chat", task, chat: liveChat(shared), focus });
        return;
      }
      dispatch({ type: "open", task, chatId: null, focus: null });
      openShared(go, computer, task, shared, places);
    } else if (late) {
      toast({ message: "This chat is no longer available.", tone: "error" });
      dispatch({ type: "open", task, chatId: null, focus: null });
    }
  }, [
    computer,
    dispatch,
    go,
    task,
    chatId,
    focus,
    live,
    read,
    late,
    places,
    placesRead,
  ]);
  return live.status === "failed" ? (
    <View style={[common.fill, { justifyContent: "center" }]}>
      <EmptyState
        symbol="bubble.left.and.exclamationmark.bubble.right"
        title="Couldn’t load chats"
        action={{ label: "Try again", onPress: retry }}
      />
    </View>
  ) : (
    <SkeletonRows count={6} />
  );
}

/** The newest bot, those on this computer first. */
function firstRow(live: TaskLive) {
  const { rows, sessionHostId } = live;
  const open = rows
    .filter((row) => row.archivedAt === null && !row.pendingMove)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const bots = open.filter((row) => kindOf(row, live) === "bot");
  return (
    bots.find((row) => row.hostId === null || row.hostId === sessionHostId) ??
    bots[0] ??
    open[0]
  );
}

/** The sample has no records to settle a kind from, and states it instead. */
function kindOf(row: TaskChatRow, { census }: TaskLive): ChatTitleKind {
  const kind = chatTitleKindIn(census, row.id);
  return kind === "chat" ? (row.chatKind ?? kind) : kind;
}

function chatOf(row: TaskChatRow, live: TaskLive): Chat {
  const kind = kindOf(row, live);
  return {
    id: row.id,
    title: displayTitle(row.title, kind),
    ...(kind === "chat" ? {} : { kind: kind === "agent" ? "worker" : kind }),
    ...(row.appearance ? { appearance: row.appearance } : {}),
    parentId: row.parentId,
    threadOf: row.threadOf,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.hostId === null || row.hostId === live.sessionHostId
      ? {}
      : { remoteHostId: row.hostId }),
  };
}
