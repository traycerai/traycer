import type { ComputerClient, Task } from "../../client";
import type { Panel } from "../navigation";
import { ResourcePage } from "../resources";
import { ToolPage } from "../tools";
import { ChatList } from "./List";

export { RoleNotice } from "./sync";
export { useTaskOptions } from "./menu";
export { ChatSettings, openBotSettings, openChatSettings } from "./settings";
export { startNewChat } from "./start";

/** One tab of the task panel, or the same tab as a whole screen. */
export function PanelContent({
  computer,
  task,
  panel,
}: {
  computer: ComputerClient;
  task: Task;
  panel: Panel;
}) {
  switch (panel) {
    case "bots":
    case "threads":
    case "chats":
      return (
        <ChatList
          key={task.id + panel}
          computer={computer}
          task={task}
          section={panel}
        />
      );
    case "terminals":
    case "browsers":
    case "simulators":
      return (
        <ToolPage
          key={task.id + panel}
          computer={computer}
          task={task}
          panel={panel}
        />
      );
    default:
      return <ResourcePage computer={computer} task={task} panel={panel} />;
  }
}
