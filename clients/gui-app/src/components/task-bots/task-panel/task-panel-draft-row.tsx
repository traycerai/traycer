import { use, type ReactNode } from "react";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { READ_NAME_TONE_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  openInBotsPaneOnLeft,
  openInMobileTile,
} from "@/lib/bots-in-tasks/open-task-pane";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { cn } from "@/lib/utils";
import { BotStateMarks } from "./bot-state-marks";
import type { TaskBotState } from "./task-bots-model";
import type { DraftTaskBot } from "./use-draft-task-bots";
import { useInFrontOnCanvas } from "./use-task-bots";

const RESTING: TaskBotState = {
  activity: "idle",
  needsYou: null,
  failed: false,
  ownFailed: false,
  activeWorkers: 0,
};
const WORKING: TaskBotState = { ...RESTING, activity: "working" };

/**
 * A New bot tab's row in the Bots list, laid out as the row its bot takes over
 * (`TaskBotRow`) so nothing moves when it does. It only goes to the tab: there
 * is no bot yet for a menu or a drag to act on.
 */
export function DraftBotRow(props: {
  readonly epicId: string;
  readonly bot: DraftTaskBot;
}): ReactNode {
  const { tile, chatId, sent } = props.bot;
  const inFront = useInFrontOnCanvas([tile.id]);
  const mobileTarget = use(MobileTileOpenTargetContext);
  return (
    <div className="mb-px">
      <div
        data-testid="task-panel-draft-bot-row"
        data-chat-id={chatId}
        data-sidebar-node-id={chatId}
        className={cn(
          "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/6",
          SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
          inFront && "bg-foreground/6",
        )}
      >
        <BotMascot chatId={chatId} appearance={null} taskId={null} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              data-slot="task-panel-bot-open"
              className={cn(
                "min-w-0 truncate text-start text-ui-sm text-foreground outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:ring-3 focus-visible:before:ring-ring/50",
                READ_NAME_TONE_CLASS,
                "group-hover/bot:text-foreground group-focus-within/bot:text-foreground",
              )}
              onClick={() => {
                if (
                  !openInMobileTile(props.epicId, { node: tile }, mobileTarget)
                )
                  openInBotsPaneOnLeft(props.epicId, { node: tile });
              }}
            >
              {tile.name}
            </button>
          </div>
          <BotStateMarks
            state={sent ? WORKING : RESTING}
            activity={{ word: sent ? "Working" : "Draft", detail: null }}
            pausedService={null}
            className="pointer-events-none"
          />
        </div>
      </div>
    </div>
  );
}
