import { FlatList } from "react-native";
import { displayTitle } from "@/lib/display-title";
import type { ComputerClient } from "../../client";
import { common } from "../appearance";
import { EmptyState } from "../shell/controls";
import type { Navigator, TaskRef } from "../shell/navigator";
import { Row } from "../shell/rows";
import { createUnder, freshBot, openNew, ownBots } from "./create";
import { Face } from "./Face";
import { readTask, useTaskLive } from "./live";

interface Start {
  readonly navigator: Navigator;
  readonly computer: ComputerClient;
  readonly task: TaskRef;
}

/**
 * Creates an empty chat and shows it. A worker or a thread needs a bot, so the
 * person picks one first unless the task has exactly one.
 */
export function startNewChat({
  navigator,
  computer,
  task,
  kind,
}: Start & { readonly kind: "bot" | "worker" | "thread" }): void {
  if (kind === "bot") {
    void openNew(navigator, task, kind, () => freshBot(computer, task));
    return;
  }
  const live = readTask(computer, task.id);
  const bots = ownBots(live);
  if (live.status === "ready" && bots.length === 1) {
    startUnder({ navigator, computer, task }, kind, bots[0]);
    return;
  }
  navigator.present({
    title: kind === "worker" ? "New worker for" : "New thread with",
    detents: "half",
    render: () => (
      <ChooseBot
        navigator={navigator}
        computer={computer}
        task={task}
        kind={kind}
      />
    ),
  });
}

function startUnder(
  { navigator, computer, task }: Start,
  kind: "worker" | "thread",
  bot: { readonly id: string; readonly hostId: string | null },
): void {
  void openNew(navigator, task, kind, () =>
    createUnder(computer, task, kind, {
      taskId: task.id,
      chatId: bot.id,
      hostId: bot.hostId,
    }),
  );
}

function ChooseBot({
  kind,
  ...start
}: Start & { readonly kind: "worker" | "thread" }) {
  const { live } = useTaskLive(start.computer, start.task.id);
  return (
    <FlatList
      style={common.fill}
      contentInsetAdjustmentBehavior="automatic"
      data={ownBots(live)}
      keyExtractor={(bot) => bot.id}
      ListEmptyComponent={
        live.status === "loading" ? undefined : (
          <EmptyState
            symbol="person.crop.square"
            title="No bots yet"
            action={{
              label: "New bot",
              onPress: () => startNewChat({ ...start, kind: "bot" }),
            }}
          />
        )
      }
      renderItem={({ item }) => (
        <Row
          title={displayTitle(item.title, "bot")}
          leading={
            <Face
              chatId={item.id}
              appearance={item.appearance ?? null}
              size={32}
            />
          }
          onPress={() => startUnder(start, kind, item)}
        />
      )}
    />
  );
}
