import type { ReactNode } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import {
  botWindowUp,
  openBotAdding,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { UsageBotMascot } from "./usage-bot-mascot";
import type { SlackPick } from "./use-slack-row-bots";

/** Absent where there is no eligible bot in the open task. */
export function AddBotToSlackButton(props: {
  readonly pick: SlackPick | null;
  readonly held: boolean;
}): ReactNode {
  if (props.pick === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          data-connector-add=""
          type="button"
          variant="outline"
          disabled={props.held}
        >
          {COPY.addBot}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-48">
        <SlackPickItems pick={props.pick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The bots to pick from, under their task's name. */
export function SlackPickItems(props: { readonly pick: SlackPick }): ReactNode {
  const { task, bots } = props.pick;
  const add = useAddToSlack();
  const busy = useBotSettingsDialogStore(
    (state) => botWindowUp(state.target) !== null,
  );
  return (
    <>
      <DropdownMenuLabel>
        <span className="block max-w-64 truncate">{task}</span>
      </DropdownMenuLabel>
      {bots.map((bot) => (
        <DropdownMenuItem
          key={usageBotKey(bot)}
          className="gap-2"
          disabled={busy}
          onSelect={() => add(bot)}
        >
          <UsageBotMascot bot={bot} />
          <span className="max-w-64 min-w-0 truncate">{bot.title}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** Leaves Settings for Edit bot in the bot's task, which starts the add. */
function useAddToSlack(): (bot: ConnectorUsageBot) => void {
  const navigate = useNavigate();
  const router = useRouter();
  return (bot) => {
    const pending = openBotAdding(bot, "slack");
    if (pending === null) return;
    const cancel = () => settleUsageBotSettings(pending, null);
    closeSystemOverlay();
    activateTabIntent(
      async (options) => {
        try {
          await navigate(options);
          const match = router.state.matches.at(-1);
          if (
            match?.routeId !== "/epics/$epicId/$tabId" ||
            match.params.epicId !== bot.taskId ||
            match.status !== "success"
          )
            cancel();
        } catch (error) {
          cancel();
          throw error;
        }
      },
      openEpicTabIntent({ epicId: bot.taskId, focus: undefined }),
      { onRejected: cancel },
    );
  };
}
