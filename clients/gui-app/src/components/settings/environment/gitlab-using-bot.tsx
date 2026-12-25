import { useState, type ReactNode } from "react";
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
import { GitlabRemoveQuestion } from "@/components/task-bots/bot-channels/gitlab/gitlab-remove-question";
import { useGitlabTriggers } from "@/components/task-bots/bot-channels/gitlab/use-gitlab-triggers";
import {
  useBotGitlabQuery,
  useBotGitlabWrites,
} from "@/hooks/bot-connectors/use-bot-gitlab";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  ConnectorLine,
  ConnectorMenu,
  type ConnectorMenuItem,
  type ConnectorTone,
} from "./connector-list-row";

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
    return { tone: "warning", text: gitlabFailureLine(view.failure) };
  if (view.kind !== "on" || answer === undefined) return null;
  // The list names each trigger itself.
  const line = gitlabBotLine(liveConnection(answer), view.bot, [], false);
  if (line.text === "") return null;
  return {
    tone: line.tone === "attention" ? "warning" : "plain",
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
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const { title, canEdit } = props.bot;
  const key = botKey(props.bot);
  const { data } = useBotGitlabQuery(key, true);
  const triggers = useGitlabTriggers(key, data?.connection ?? null);
  // An older server doesn't say who may change it; it refuses the write then.
  const removable = canEdit !== false;
  const writes = useBotGitlabWrites(key, removable);
  const [askedFrom, setAskedFrom] = useState<HTMLElement | null>(null);
  const { copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  const bot = data?.bot ?? null;
  if (bot === null) return null;
  const handle = gitlabHandle(bot);
  const item = { opensPanel: false, apart: false };
  const items: ConnectorMenuItem[] = [];
  if (handle !== null)
    items.push({
      ...item,
      label: `Copy ${handle}`,
      destructive: false,
      onSelect: () => copy(handle),
    });
  if (removable)
    items.push({
      ...item,
      label: "Remove from GitLab",
      destructive: true,
      onSelect: setAskedFrom,
    });
  return (
    <>
      <ConnectorMenu
        name={title}
        items={items}
        pending={writes.holder !== null}
        held={false}
      />
      <GitlabRemoveQuestion
        open={askedFrom !== null && removable}
        writes={writes}
        bot={bot}
        name={title}
        triggers={triggers}
        returnFocusTo={askedFrom}
        onClose={() => setAskedFrom(null)}
      />
    </>
  );
}
