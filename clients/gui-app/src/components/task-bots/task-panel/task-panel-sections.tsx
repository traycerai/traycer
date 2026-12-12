import { useMemo, type ReactNode } from "react";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import type { NoGitWorktreesAction } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import { requestAddFolder } from "@/stores/task-bots/add-folder-request-store";
import type { TaskBotSummary } from "./task-bots-model";
import { openBotTab } from "./task-panel-open";
import { PanelGroupHeading } from "./task-panel-parts";

/**
 * A sidebar panel in the phone's drawer: its title and header actions over
 * its body, which fills the height left.
 */
export function TaskPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId;
}): ReactNode {
  const { epicId, tabId } = props;
  return (
    <EpicLeftPanelSlots panelId={props.panelId}>
      {(panel) => (
        <section
          className="flex min-h-0 flex-1 flex-col"
          data-testid={`task-panel-section-${props.panelId}`}
        >
          <PanelGroupHeading
            label={panel.title}
            count={null}
            add={
              panel.Add === null ? null : (
                <panel.Add epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
            end={
              panel.Actions === null ? null : (
                <panel.Actions epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
          />
          {panel.Subtitle === null ? null : (
            <div className="px-2 pb-1">
              <panel.Subtitle epicId={epicId} tabId={tabId} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
            <panel.Body epicId={epicId} tabId={tabId} />
          </div>
        </section>
      )}
    </EpicLeftPanelSlots>
  );
}

/**
 * The message box's Add folder, run in the chat of the bot in front (else the
 * most recent one), which opens: the folder joins that bot's folders as one
 * added from its box would. None when no bot of the person's can take it.
 */
export function useAddFolderAction(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): NoGitWorktreesAction | null {
  const { epicId, sessionHostId } = props;
  const ownBots = props.bots.filter((bot) => bot.chat.ownedByViewer);
  const bot =
    ownBots.find((candidate) => candidate.chat.id === props.frontBotId) ??
    ownBots.at(0) ??
    null;
  return useMemo(() => {
    if (bot === null) return null;
    return {
      onAddFolder: () => {
        requestAddFolder(bot.chat.id, Date.now());
        openBotTab(epicId, bot.chat, sessionHostId);
      },
      // The box takes no folder while its bot runs a turn.
      disabledReason:
        bot.state.kind === "working" ? "Wait for the bot to finish" : null,
    };
  }, [bot, epicId, sessionHostId]);
}
