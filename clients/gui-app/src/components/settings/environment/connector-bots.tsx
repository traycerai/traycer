import { useMemo, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { TriggersOpening } from "@/components/task-bots/bot-settings-dialog-store";
import { useTaskTitles } from "@/components/settings/panels/use-worktree-task-titles";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostClient } from "@/lib/host";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { AddToBotButton } from "./add-to-bot-button";
import { BotTriggerActivity } from "./bot-trigger-activity";
import {
  addToBotTitle,
  botCount,
  type ConnectorBots,
  type ConnectorUse,
} from "./connector-list-model";
import { GitlabUsingBotLine, GitlabUsingBotMenu } from "./gitlab-using-bot";
import { UsageBotMascot } from "./usage-bot-mascot";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * Opens what a connector's row says of the bots that use it. The same button
 * in every row; where no bot does, `whenNone` stands in its place.
 */
export function ConnectorBotsButton(props: {
  readonly usedBy: ConnectorBots;
  readonly whenNone: ReactNode;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { usedBy } = props;
  if (usedBy === null) return null;
  if (usedBy === "unread")
    return <span className="text-ui-sm text-muted-foreground">Unknown</span>;
  const count = usedBy.bots.length + usedBy.more;
  return count === 0 ? (
    props.whenNone
  ) : (
    <BotCountButton
      count={count}
      expanded={props.expanded}
      onToggle={props.onToggle}
    />
  );
}

/** How many bots use a connector, over the list of them. */
export function BotCountButton(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { count, expanded } = props;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="row-count"
      aria-expanded={expanded}
      onClick={props.onToggle}
    >
      {COPY.bots(count)}
      <Chevron aria-hidden />
    </Button>
  );
}

/** Gives a connector that no bot uses to the first one. */
export function AddToFirstBotButton(props: {
  readonly usedBy: ConnectorBots;
  readonly catalogueId: string | null;
  /** Whether this person may give the connector to a bot from here. */
  readonly canEdit: boolean;
  /** While the row is being written. */
  readonly held: boolean;
}): ReactNode {
  const { usedBy, catalogueId } = props;
  const title = props.canEdit ? addToBotTitle(catalogueId) : null;
  return title === null || usedBy === null || usedBy === "unread" ? null : (
    <AddToBotButton
      title={title}
      environmentId={usedBy.environmentId}
      catalogueId={catalogueId}
      triggersOn={newTriggerOpening(catalogueId, usedBy.installKey)}
      variant="default"
      size="default"
      held={props.held}
    />
  );
}

/** The bots a Disconnect stops, by name, under its question's first line. */
export function StoppingBots(props: {
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  return (
    <ul className="flex min-w-0 flex-col gap-2 px-5 pb-5 text-ui-sm">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-w-0 items-center gap-2.5"
        >
          <UsageBotMascot bot={bot} />
          <span className="min-w-0 wrap-anywhere">{bot.title}</span>
        </li>
      ))}
    </ul>
  );
}

interface BotListProps {
  readonly usedBy: ConnectorUse;
  readonly catalogueId: string | null;
  /** Whether this person may give the connector to a bot from here. */
  readonly canEdit: boolean;
}

/**
 * What the button of bots opens under a row. This is the one place where a
 * connector has content of its own.
 */
export function ConnectorBotList(props: BotListProps): ReactNode {
  const { bots, more } = props.usedBy;
  return (
    <>
      {bots.length === 0 ? null : <NamedBots {...props} />}
      {more === 0 ? null : (
        <div className="border-t py-2 text-ui-xs text-muted-foreground">
          {botCount(more, bots.length > 0)}
        </div>
      )}
    </>
  );
}

function NamedBots(props: BotListProps): ReactNode {
  return props.catalogueId === "slack" ? (
    <BotsByTask bots={props.usedBy.bots} />
  ) : (
    <BotsByTrigger {...props} />
  );
}

/** Each bot with its task's name, and the way to its chat there. */
function BotsByTask(props: {
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  const { bots } = props;
  const { openChat } = useUsageBotLinks();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const tasks = useTaskTitles(
    useTaskRecordRequester(useHostClient()),
    useMemo(() => bots.map(({ taskId }) => taskId), [bots]),
    cloudAuthorized,
  );
  return (
    <ul className="min-w-0 divide-y border-t text-ui-sm">
      {bots.map((bot) => (
        <li key={usageBotKey(bot)}>
          <button
            type="button"
            className="flex min-h-11 w-full min-w-0 items-center gap-2 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/8"
            onClick={() => openChat(bot.taskId, bot.botChatId)}
          >
            <UsageBotMascot bot={bot} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{bot.title}</span>
              <span className="truncate text-ui-xs text-muted-foreground empty:hidden">
                {tasks.get(bot.taskId)}
              </span>
            </span>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What each bot listens to, and the way to change it. */
function BotsByTrigger(props: BotListProps): ReactNode {
  const { usedBy, catalogueId } = props;
  const nameOf = useEnvironmentMembers(
    usedBy.environmentId,
    usedBy.connectedBy !== null,
  );
  // Nobody is named for a person who has left since.
  const connectedBy =
    usedBy.connectedBy === null
      ? null
      : displayPersonName(nameOf(usedBy.connectedBy)?.displayName ?? null);
  const title = props.canEdit ? addToBotTitle(catalogueId) : null;
  return (
    <div className="flex min-w-0 flex-col divide-y border-t text-ui-sm">
      <ul className="min-w-0 divide-y">
        {usedBy.bots.map((bot) => (
          <UsingBot
            key={usageBotKey(bot)}
            bot={bot}
            catalogueId={catalogueId}
            installKey={usedBy.installKey}
          />
        ))}
      </ul>
      {connectedBy === null && title === null ? null : (
        <div className="flex min-w-0 items-center justify-end gap-2 py-2">
          {connectedBy === null ? null : (
            <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
              Connected by {connectedBy}
            </span>
          )}
          {title === null ? null : (
            <AddToBotButton
              title={title}
              environmentId={usedBy.environmentId}
              catalogueId={catalogueId}
              triggersOn={newTriggerOpening(catalogueId, usedBy.installKey)}
              variant="outline"
              size="sm"
              held={false}
            />
          )}
        </div>
      )}
    </div>
  );
}

function UsingBot(props: {
  readonly bot: ConnectorUsageBot;
  readonly catalogueId: string | null;
  readonly installKey: string | null;
}): ReactNode {
  const { bot, catalogueId } = props;
  const { editing, opened, edit } = useUsageBotLinks();
  const gitlab = catalogueId === "gitlab";
  return (
    <li className="flex min-w-0 items-center gap-2 py-2">
      <UsageBotMascot bot={bot} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{bot.title}</span>
        {gitlab ? <GitlabUsingBotLine bot={bot} /> : null}
        {bot.triggers?.map(({ bindingId, line }) => (
          <span
            key={bindingId}
            className="text-ui-xs wrap-anywhere text-muted-foreground"
          >
            {line}
          </span>
        ))}
      </span>
      <BotTriggerActivity
        bot={bot}
        catalogueId={catalogueId}
        installKey={props.installKey}
      />
      {/* An older server doesn't say who may change it; the editor does then. */}
      {bot.canEdit === false ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Edit ${bot.title}`}
          // Not `disabled`, which would drop the focus until the bot is drawn.
          aria-disabled={editing || undefined}
          className="aria-disabled:opacity-50"
          onClick={(event) =>
            edit(
              bot,
              usesChannels(catalogueId) ? "channels" : "triggers",
              event.currentTarget,
              null,
            )
          }
        >
          Edit
          {opened?.taskId === bot.taskId &&
          opened.botChatId === bot.botChatId ? (
            <MutedAgentSpinner />
          ) : null}
        </Button>
      )}
      {gitlab ? <GitlabUsingBotMenu bot={bot} /> : null}
    </li>
  );
}

/** The new-trigger form a connector's "Add to a bot" opens on, if known. */
function newTriggerOpening(
  catalogueId: string | null,
  installKey: string | null,
): TriggersOpening | null {
  if (installKey === null) return null;
  const provider = connectorProviderIdSchema.safeParse(
    connectorCatalogueProvider(catalogueId ?? ""),
  );
  return provider.success
    ? { kind: "new", provider: provider.data, installKey }
    : null;
}

/** Whether a bot meets a connector on its Channels tab, not on Triggers. */
function usesChannels(catalogueId: string | null): boolean {
  const provider = connectorCatalogueProvider(catalogueId ?? "");
  return (
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    provider === "telegram" ||
    connectorMentionProviderSchema.safeParse(provider).success
  );
}
