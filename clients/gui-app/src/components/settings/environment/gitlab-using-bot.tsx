import { ChatBotMenu } from "./chat-bot-menu";
import { Copy } from "lucide-react";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  gitlabBotLine,
  gitlabFailureLine,
  gitlabHandle,
  gitlabView,
  type GitlabConnection,
} from "@/components/task-bots/bot-channels/gitlab/gitlab-channel-model";
import { useBotGitlabQuery } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { ConnectorLine, type ConnectorTone } from "./connector-list-row";

function botKey(bot: ConnectorUsageBot): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/** The bot's GitLab, unless the access ended: the connector's row says that. */
function liveConnection(answer: GitlabBotResponse): GitlabConnection | null {
  return answer.connection?.state === "ended" ? null : answer.connection;
}

function botLine(
  answer: GitlabBotResponse | undefined,
): { readonly tone: ConnectorTone; readonly text: string } | null {
  const view = gitlabView({
    offered: true,
    answer,
    notFound: false,
    failed: false,
    adding: false,
    attempt: null,
    refusal: null,
  });
  if (view.kind === "adding") return { tone: "busy", text: "Adding to GitLab" };
  if (view.kind === "failed")
    return { tone: "attention", text: gitlabFailureLine(view.failure) };
  if (view.kind !== "on" || answer === undefined) return null;
  // The list names each trigger itself.
  const line = gitlabBotLine(liveConnection(answer), view.bot, [], false);
  if (line.text === "") return null;
  return {
    tone: line.tone === "attention" ? "attention" : "plain",
    text: line.text,
  };
}

/** The name a bot has on GitLab, or what keeps it from working there. */
export function GitlabUsingBotLine(props: {
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const line = botLine(useBotGitlabQuery(botKey(props.bot), true).data);
  return line === null ? null : (
    <ConnectorLine tone={line.tone}>{line.text}</ConnectorLine>
  );
}

/** What can be done with a bot on GitLab beside opening its settings. */
export function GitlabUsingBotMenu(props: {
  readonly pause?: ServicePause;
  readonly rowActions?: import("./connector-bot-list").BotMenuActions;
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const { data } = useBotGitlabQuery(botKey(props.bot), true);
  const handle = data?.bot && gitlabHandle(data.bot);
  const { copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  if (!props.rowActions && !props.pause && !data?.bot) return null;
  return (
    <ChatBotMenu
      provider="gitlab"
      {...(props.rowActions ? { rowActions: props.rowActions } : {})}
      bot={props.bot}
      pause={props.pause ?? null}
      installKey={null}
      {...(handle
        ? {
            handle,
            copy: {
              icon: Copy,
              external: false,
              destructive: false,
              disabled: props.pause?.pending === true,
              label: `Copy ${handle}`,
              onSelect: () => copy(handle),
            },
          }
        : {})}
    />
  );
}
