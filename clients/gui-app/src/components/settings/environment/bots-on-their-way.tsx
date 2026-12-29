import type { ReactNode } from "react";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { jiraAppOnItsWay } from "@/components/task-bots/bot-channels/jira-app-view";
import { Button } from "@/components/ui/button";
import type { JiraAppBot } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { UsageBotMascot } from "./usage-bot-mascot";

/** The bots that aren't in Jira yet, under those that are. */
export function BotsOnTheirWay(props: {
  readonly bots: readonly JiraAppBot[];
  /** While the row is being written. */
  readonly held: boolean;
  readonly onContinue: (bot: JiraAppBot, opener: HTMLElement) => void;
}): ReactNode {
  return (
    <ul className="min-w-0 divide-y border-t text-ui-sm">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-h-11 min-w-0 items-center gap-2 py-1.5 sm:pl-7"
        >
          <UsageBotMascot bot={bot} />
          <div className="min-w-0 flex-1 wrap-anywhere">
            {bot.title}
            <div className="text-ui-xs text-muted-foreground">
              {jiraAppOnItsWay(bot.jiraApp)}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            aria-label={JIRA_APP_COPY.continuing(bot.title)}
            disabled={props.held}
            onClick={(event) => props.onContinue(bot, event.currentTarget)}
          >
            {JIRA_APP_COPY.continueAdding}
          </Button>
        </li>
      ))}
    </ul>
  );
}
