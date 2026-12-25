import { useMemo } from "react";
import { botOrderEntriesSchema } from "@traycer/protocol/host/organization/schemas";
import { movedBotOrder } from "@/lib/bots-in-tasks/bot-order";
import type { ComputerClient, Task } from "../../client";
import { setBotOrder } from "../../live/directory/task";
import { ReorderPage } from "../settings/app/fields";
import { useNavigator, type Navigator } from "../shell/navigator";
import { toast } from "../shell/toast";
import { botLines, DEFAULT_VIEW, taskModel } from "./lists";
import { usePlaces, useTaskLive } from "./live";

export function openReorder(
  navigator: Navigator,
  computer: ComputerClient,
  task: Task,
): void {
  navigator.present({
    title: "Reorder bots",
    detents: "full",
    render: () => <Reorder computer={computer} task={task} />,
  });
}

function Reorder({ computer, task }: { computer: ComputerClient; task: Task }) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const places = usePlaces(computer);
  const viewerId = computer.remote?.userId ?? null;
  const items = useMemo(() => {
    const model = taskModel({
      taskId: task.id,
      live,
      viewerId,
      places,
      now: Date.now(),
    });
    const shown = new Map<string, string>();
    for (const line of botLines(model, DEFAULT_VIEW))
      if (line.type === "chat" && line.rankKey !== null)
        shown.set(line.rankKey, line.title);
    return [...shown].map(([id, label]) => ({ id, label }));
  }, [live, places, task.id, viewerId]);

  const fail = (message: string) => {
    toast({ tone: "error", message });
    go.back();
  };
  return (
    <ReorderPage
      items={items}
      onMove={(moved, toIndex) => {
        const shown = items.map(({ id }) => id);
        const others = shown.filter((id) => id !== moved);
        const edit = live.botOrderEdit;
        if (edit === null) {
          fail("The order can’t be changed right now.");
          return;
        }
        const entries = movedBotOrder({
          entries: edit.entries,
          shown,
          moved,
          before: others[toIndex] ?? null,
        });
        if (entries === null) return;
        if (!botOrderEntriesSchema.safeParse(entries).success) {
          fail("Bot order not saved: this task’s order is at its limit.");
          return;
        }
        setBotOrder(computer, task.id, edit, entries).catch((error: unknown) =>
          fail(
            error instanceof Error
              ? error.message
              : "Couldn’t save the order. Try again.",
          ),
        );
      }}
    />
  );
}
