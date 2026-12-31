import { use, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { useAddBotAction } from "@/components/task-bots/task-panel-actions";
import { Button } from "@/components/ui/button";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { TaskPanelBotsTab, WaitingBots } from "./task-panel-bots-tab";
import {
  BotsAheadContext,
  useBotListPresentation,
  ListNamedByPanelHeaderContext,
  TaskBotsSearchingContext,
  TaskPanelScrollerContext,
  TaskRailBotsContext,
  type TaskRailBots,
} from "./task-rail-context";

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

export function WaitingBotsRail(props: RailBodyProps) {
  return (
    <RailBodyFrame>
      <WaitingBots {...props} />
    </RailBodyFrame>
  );
}

/** The Bots rail panel: the task's bots with their threads under them. */
export function BotsRailBody(props: RailBodyProps): ReactNode {
  const { bots, frontBotId, sessionHostId } = useTaskRailBots();
  return (
    <RailBodyFrame>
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

/**
 * The Bots header's count: the task's bots, teammates' included, as listed.
 * While a search's results stand in for the list there is no list to count.
 */
export function BotsRailCount(props: RailBodyProps): ReactNode {
  const { rowCount, bots } = useTaskRailBots();
  const drawn = use(BotsAheadContext) ?? bots;
  const searching = use(TaskBotsSearchingContext)?.searching === true;
  const { count } = useBotListPresentation({
    epicId: props.epicId,
    tabId: props.tabId,
    first: drawn.at(0)?.chat.id,
    rowCount,
  });
  if (searching || count === null) return null;
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
      {String(count)}
    </span>
  );
}

/**
 * The Bots header's add control, which belongs to the list: gone while the
 * section is folded or a search's results stand in for the list.
 */
export function BotsRailAdd(
  props: RailBodyProps & { readonly disabled?: boolean },
): ReactNode {
  const addBot = useAddBotAction(props.epicId);
  const folded = use(PanelSectionFoldedContext);
  const searching = use(TaskBotsSearchingContext)?.searching === true;
  if (addBot === null || folded || searching) return null;
  return (
    <RailHeaderAdd
      disabled={props.disabled === true}
      label="Add a bot"
      onClick={() => {
        addBot(props.epicId);
      }}
    />
  );
}

function RailHeaderAdd(props: {
  readonly disabled: boolean;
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
        disabled={props.disabled}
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
 * own. The list scrolls.
 */
function RailBodyFrame(props: { readonly children: ReactNode }): ReactNode {
  // State, not a ref: a list drawn as a window of its rows needs the scroller
  // in its first layout pass.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
    </div>
  );
}
