import { createContext, use, type ReactNode } from "react";
import type { TaskPanelView } from "@/stores/task-bots/task-panel-store";
import type { TaskBotSummary } from "./task-bots-model";
import { useTaskPanelFooterText } from "./task-panel-footer-text";
import { PanelFooter } from "./task-panel-parts";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import { TaskPanelSkillsTab } from "./task-panel-skills-tab";
import { TaskPanelThreadsTab } from "./task-panel-threads-tab";

/**
 * What the task's bots surfaces read, computed once for the whole column: the
 * task's bots, the bot whose tab is in front, and the host serving the task.
 */
export interface TaskRailBots {
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly sessionHostId: string;
}

export const TaskRailBotsContext = createContext<TaskRailBots | null>(null);

function useTaskRailBots(): TaskRailBots {
  const value = use(TaskRailBotsContext);
  if (value === null) {
    throw new Error("a bots rail panel was drawn outside the task's column");
  }
  return value;
}

interface RailBodyProps {
  readonly epicId: string;
  readonly tabId: string;
}

/** The Bots rail panel: the task's bots with the threads the person follows. */
export function BotsRailBody(props: RailBodyProps): ReactNode {
  const { bots, frontBotId, sessionHostId } = useTaskRailBots();
  return (
    <RailBodyFrame epicId={props.epicId} tabId={props.tabId} view="bots">
      <TaskPanelBotsTab
        epicId={props.epicId}
        tabId={props.tabId}
        sessionHostId={sessionHostId}
        bots={bots}
        frontBotId={frontBotId}
      />
    </RailBodyFrame>
  );
}

/** The Threads rail panel: the task's threads, grouped by bot. */
export function ThreadsRailBody(props: RailBodyProps): ReactNode {
  const { bots } = useTaskRailBots();
  return (
    <RailBodyFrame epicId={props.epicId} tabId={props.tabId} view="threads">
      <TaskPanelThreadsTab
        epicId={props.epicId}
        tabId={props.tabId}
        bots={bots}
      />
    </RailBodyFrame>
  );
}

/** The Skills rail panel: what every bot in the task knows how to do. */
export function SkillsRailBody(props: RailBodyProps): ReactNode {
  const { bots, frontBotId, sessionHostId } = useTaskRailBots();
  return (
    <RailBodyFrame epicId={props.epicId} tabId={props.tabId} view="skills">
      <TaskPanelSkillsTab
        epicId={props.epicId}
        sessionHostId={sessionHostId}
        bots={bots}
        frontBotId={frontBotId}
      />
    </RailBodyFrame>
  );
}

/**
 * A bots-era list under the rail's panel header: the list scrolls, and its
 * footer line stays at the section's foot, stepping aside while the list is
 * empty (`PanelFooter` reads the `task-panel` group for that).
 */
function RailBodyFrame(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly view: TaskPanelView;
  readonly children: ReactNode;
}): ReactNode {
  const footer = useTaskPanelFooterText(props.epicId, props.tabId, props.view);
  return (
    <div className="group/task-panel flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {props.children}
      </div>
      {footer === null ? null : <PanelFooter>{footer}</PanelFooter>}
    </div>
  );
}
