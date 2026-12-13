import { use, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { addBotAction } from "@/components/task-bots/task-panel-actions";
import { Button } from "@/components/ui/button";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import type { TaskPanelView } from "@/stores/task-bots/task-panel-store";
import { useTaskPanelFooterText } from "./task-panel-footer-text";
import { PanelFooter } from "./task-panel-parts";
import { TaskPanelBotsTab } from "./task-panel-bots-tab";
import { TaskPanelSkillsTab } from "./task-panel-skills-tab";
import { TaskPanelThreadsTab } from "./task-panel-threads-tab";
import {
  ListNamedByPanelHeaderContext,
  TaskBotsSearchingContext,
  TaskPanelScrollerContext,
  TaskRailBotsContext,
  type TaskRailBots,
} from "./task-rail-context";
import {
  ADD_SKILL_LABEL,
  useAskToAddSkill,
  useTaskSkills,
} from "./task-skills";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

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

/** The Bots rail panel: the task's bots with the threads the person started. */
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
 * The Bots header's count: the task's bots, teammates' included, as listed.
 * While a search's results stand in for the list there is no list to count.
 */
export function BotsRailCount(): ReactNode {
  const { bots } = useTaskRailBots();
  const teammateBots = use(TeammateTaskBotsContext);
  const searching = use(TaskBotsSearchingContext)?.searching === true;
  if (searching) return null;
  return <RailHeaderCount count={bots.length + teammateBots.length} />;
}

/**
 * The Bots header's add control, which belongs to the list: gone while the
 * section is folded or a search's results stand in for the list.
 */
export function BotsRailAdd(props: RailBodyProps): ReactNode {
  const addBot = addBotAction;
  const folded = use(PanelSectionFoldedContext);
  const searching = use(TaskBotsSearchingContext)?.searching === true;
  if (addBot === null || folded || searching) return null;
  return (
    <RailHeaderAdd
      label="Add a bot"
      onClick={() => {
        addBot(props.epicId);
      }}
    />
  );
}

/** The Skills header's count: how many skills the task has. */
export function SkillsRailCount(): ReactNode {
  return <RailHeaderCount count={useTaskSkills().length} />;
}

/**
 * The Skills header's add control, there while the task has a bot to ask and
 * gone with the list while folded.
 */
export function SkillsRailAdd(props: RailBodyProps): ReactNode {
  const { bots, frontBotId, sessionHostId } = useTaskRailBots();
  const askToAddSkill = useAskToAddSkill({
    epicId: props.epicId,
    sessionHostId,
    bots,
    frontBotId,
  });
  const folded = use(PanelSectionFoldedContext);
  if (askToAddSkill === null || folded) return null;
  return <RailHeaderAdd label={ADD_SKILL_LABEL} onClick={askToAddSkill} />;
}

/**
 * No count until the task's records have answered: before then the list is
 * still loading, and a teammate's bots, which come from elsewhere, would
 * make a part of the list read as all of it.
 */
function RailHeaderCount(props: { readonly count: number }): ReactNode {
  const loaded = useEpicSnapshotLoaded();
  if (!loaded) return null;
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
      {String(props.count)}
    </span>
  );
}

function RailHeaderAdd(props: {
  readonly label: string;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label={props.label}
        onClick={(event) => {
          event.stopPropagation();
          props.onClick();
        }}
      >
        <Plus className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}

/**
 * A bots-era list under the rail's panel header, which names the list and
 * carries its count and add control, so the list draws no heading of its
 * own. The list scrolls, and its footer line stays at the section's foot,
 * stepping aside while the list is empty (`PanelFooter` reads the
 * `task-panel` group for that).
 */
function RailBodyFrame(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly view: TaskPanelView;
  readonly children: ReactNode;
}): ReactNode {
  const footer = useTaskPanelFooterText(props.epicId, props.tabId, props.view);
  // State, not a ref: a list drawn as a window of its rows needs the scroller
  // in its first layout pass.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div className="group/task-panel flex min-h-0 flex-1 flex-col">
      <div
        ref={setScroller}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        <TaskPanelScrollerContext value={scroller}>
          <ListNamedByPanelHeaderContext value>
            {props.children}
          </ListNamedByPanelHeaderContext>
        </TaskPanelScrollerContext>
      </div>
      {footer === null ? null : <PanelFooter>{footer}</PanelFooter>}
    </div>
  );
}
