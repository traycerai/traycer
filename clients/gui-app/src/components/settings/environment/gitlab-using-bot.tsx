import { Copy, Trash2 } from "lucide-react";
import {
  ServiceRowActions,
  type ServiceRowAction,
} from "@/components/task-bots/bot-channels/service-row";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  gitlabBotLine,
  gitlabFailureLine,
  gitlabHandle,
  gitlabView,
  type GitlabBot,
  type GitlabConnection,
} from "@/components/task-bots/bot-channels/gitlab/gitlab-channel-model";
import { GitlabRemoveQuestion } from "@/components/task-bots/bot-channels/gitlab/gitlab-remove-question";
import { useGitlabTriggers } from "@/components/task-bots/bot-channels/gitlab/use-gitlab-triggers";
import {
  useBotGitlabQuery,
  useBotGitlabWrites,
  type BotGitlabWrites,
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

/** Drawn from the first press on: its reads would be made for every bot. */
function RemoveQuestion(props: {
  readonly bot: ConnectorUsageBot;
  readonly connection: GitlabConnection | null;
  readonly onGitlab: GitlabBot;
  readonly writes: BotGitlabWrites;
  readonly open: boolean;
  readonly askedFrom: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const triggers = useGitlabTriggers(botKey(props.bot), props.connection);
  return (
    <GitlabRemoveQuestion
      open={props.open}
      writes={props.writes}
      bot={props.onGitlab}
      name={props.bot.title}
      triggers={triggers}
      returnFocusTo={props.askedFrom}
      onClose={props.onClose}
    />
  );
}

/** What can be done with a bot on GitLab beside opening its settings. */
export function GitlabUsingBotMenu(props: {
  readonly pause?: ServicePause;
  readonly action?: ServiceRowAction | null;
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const { title, canEdit } = props.bot;
  const key = botKey(props.bot);
  const { data } = useBotGitlabQuery(key, true);
  // An older server doesn't say who may change it; it refuses the write then.
  const removable = canEdit !== false;
  const writes = useBotGitlabWrites(key, removable);
  const [question, setQuestion] = useState<{
    readonly open: boolean;
    readonly askedFrom: HTMLElement | null;
  } | null>(null);
  const { copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  const bot = data?.bot ?? null;
  if (bot === null)
    return props.action ? (
      <ServiceRowActions
        provider="gitlab"
        botTitle={title}
        handle={title}
        setButton={undefined}
        actions={[props.action]}
      />
    ) : null;
  const asking = question?.open === true && removable;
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
      onSelect: (askedFrom) => setQuestion({ open: true, askedFrom }),
    });
  return (
    <>
      {props.pause ? (
        <ServiceRowActions
          provider="gitlab"
          botTitle={title}
          handle={handle ?? title}
          setButton={undefined}
          actions={[
            ...(props.action ? [props.action] : []),
            ...items.map((item): ServiceRowAction => ({
              label: item.label,
              icon: item.destructive ? Trash2 : Copy,
              external: false,
              disabled: writes.holder !== null || props.pause?.pending === true,
              destructive: item.destructive,
              onSelect: (opener) => {
                if (opener instanceof HTMLButtonElement) item.onSelect(opener);
              },
            })),
          ]}
        />
      ) : (
        <ConnectorMenu
          name={title}
          items={items}
          pending={writes.holder !== null}
          held={false}
        />
      )}
      {question === null ? null : (
        <RemoveQuestion
          bot={props.bot}
          connection={data?.connection ?? null}
          onGitlab={bot}
          writes={writes}
          open={asking}
          askedFrom={question.askedFrom}
          onClose={() => setQuestion({ ...question, open: false })}
        />
      )}
    </>
  );
}
