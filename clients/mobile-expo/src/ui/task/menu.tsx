import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { ComputerClient, Task } from "../../client";
import { renameTask } from "../../live/directory/taskActions";
import { useReadable } from "../../live/directory/use-readable";
import { connectionOf } from "../../live/sample/host/connection";
import { openDashboard } from "../create/dashboard/DashboardScreen";
import { TaskLabels } from "../inbox/labels/Labels";
import { organizationOf } from "../inbox/labels/organization";
import type { BarButton, MenuItem } from "../shell/bar";
import { useNavigator } from "../shell/navigator";
import { useTaskLive, type TaskLive } from "./live";
import { openMove, useMoveOffer } from "./move";
import { NotificationChoice, Rename } from "./sheets";
import { openSweep } from "./sweep";
import { useSyncMenu } from "./sync";
import { TaskUsage } from "./usage";

/**
 * The panel's "…": how the task is syncing, and its rarely needed actions. It
 * is marked while the sync needs a look.
 */
export function useTaskOptions(
  computer: ComputerClient,
  task: Task,
): BarButton {
  const { live } = useTaskLive(computer, task.id);
  const { items, trouble } = useSyncMenu(computer, task, live);
  const actions = useTaskActions(computer, task, live);
  return {
    label: trouble === null ? "Task options" : `Task options. ${trouble}`,
    symbol: "ellipsis",
    badge: trouble !== null,
    menu:
      items.length === 0
        ? actions
        : [{ title: "", inline: true, children: items }, ...actions],
  };
}

function useTaskActions(
  computer: ComputerClient,
  task: Task,
  live: TaskLive,
): readonly MenuItem[] {
  const go = useNavigator();
  const movable = useMoveOffer(computer, task.id, live).offered === true;
  const editable = grantedRole(live.role) !== null;
  const labels = useReadable(organizationOf(computer)).supported;
  return [
    ...(computer.remote?.unaryVersion("host.notifications.watch")
      ? [
          {
            title: "Notifications",
            symbol: "bell",
            onPress: () =>
              go.present({
                title: "Notifications",
                detents: "fit",
                bare: true,
                render: () => (
                  <NotificationChoice
                    computer={computer}
                    place={{ taskId: task.id, chatId: null, hostId: null }}
                  />
                ),
              }),
          } satisfies MenuItem,
        ]
      : []),
    ...(editable && computer.remote !== null
      ? [
          {
            title: "Rename",
            symbol: "pencil",
            onPress: () =>
              go.present({
                title: "Rename task",
                detents: "fit",
                bare: true,
                render: () => (
                  <Rename
                    label="Rename task"
                    value={task.title}
                    save={(title) => renameTask(computer, task.id, title)}
                  />
                ),
              }),
          } satisfies MenuItem,
        ]
      : []),
    ...(labels
      ? [
          {
            title: "Labels",
            symbol: "tag",
            onPress: () =>
              go.present({
                title: "Labels",
                detents: "half",
                render: () => (
                  <TaskLabels
                    computer={computer}
                    taskId={task.id}
                    canEdit={editable}
                  />
                ),
              }),
          } satisfies MenuItem,
        ]
      : []),
    connectionOf(computer)?.unaryVersion("host.factory.metrics")
      ? {
          title: "Dashboard",
          subtitle: "Work and usage",
          symbol: "chart.bar",
          onPress: () => openDashboard(go, computer, task, null),
        }
      : {
          title: "Usage",
          symbol: "chart.bar",
          onPress: () =>
            go.push({
              title: "Usage",
              render: () => <TaskUsage computer={computer} taskId={task.id} />,
            }),
        },
    ...(computer.remote?.unaryVersion("worktree.listAllForHost")
      ? [
          {
            title: "Clean up worktrees",
            symbol: "arrow.triangle.branch",
            onPress: () => openSweep(go, computer, [task.id]),
          } satisfies MenuItem,
        ]
      : []),
    ...(movable
      ? [
          {
            title: "Move",
            symbol: "arrow.right.square",
            onPress: () => openMove(go, computer, task),
          } satisfies MenuItem,
        ]
      : []),
    {
      title: "Share",
      symbol: "person.2",
      onPress: () => go.openPanel(task, "sharing"),
    },
    {
      title: "",
      inline: true,
      children: [
        {
          title: "Close task",
          symbol: "xmark",
          onPress: () => go.closeTask(task.id),
        },
      ],
    },
  ];
}
