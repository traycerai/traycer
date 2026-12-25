import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { useEnvironmentMembers } from "@/hooks/environment/use-environment-members-query";
import { displayPersonName } from "@/lib/identity/person-name";
import { AddToBotButton } from "./add-to-bot-button";
import { BotTriggerActivity } from "./bot-trigger-activity";
import {
  addToBotTitle,
  newBotMessage,
  type ConnectorBots,
  type ConnectorUse,
} from "./connector-list-model";
import { UsageBotMascot } from "./usage-bot-mascot";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * Opens the list of the bots that use a connector. Where none does, gives it
 * to the first one instead.
 */
export function ConnectorBotsButton(props: {
  readonly usedBy: ConnectorBots;
  readonly catalogueId: string | null;
  /** Whether this person may change the connectors here. */
  readonly canEdit: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { usedBy, catalogueId, expanded } = props;
  if (usedBy === null) return null;
  if (usedBy === "unread")
    return <span className="text-ui-sm text-muted-foreground">Unknown</span>;
  const { bots } = usedBy;
  if (bots.length === 0) {
    const title = props.canEdit ? addToBotTitle(catalogueId) : null;
    return title === null ? null : (
      <AddToBotButton
        title={title}
        environmentId={usedBy.environmentId}
        newBotMessage={newBotMessage(catalogueId)}
        variant="default"
        size="default"
      />
    );
  }
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="row-count"
      aria-expanded={expanded}
      onClick={props.onToggle}
    >
      {bots.length === 1 ? "1 bot" : `${bots.length} bots`}
      <Chevron aria-hidden />
    </Button>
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

/** The bots that use a connector: what each listens to, and the way to it. */
export function ConnectorBotList(props: {
  readonly usedBy: ConnectorUse;
  readonly catalogueId: string | null;
  /** Whether this person may change the connectors here. */
  readonly canEdit: boolean;
}): ReactNode {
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
              newBotMessage={newBotMessage(catalogueId)}
              variant="outline"
              size="sm"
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
  const { editing, edit } = useUsageBotLinks();
  return (
    <li className="flex min-w-0 items-center gap-2 py-2">
      <UsageBotMascot bot={bot} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{bot.title}</span>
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
          disabled={editing}
          onClick={(event) =>
            edit(
              bot,
              usesChannels(catalogueId) ? "channels" : "triggers",
              event.currentTarget,
            )
          }
        >
          Edit
        </Button>
      )}
    </li>
  );
}

/** Whether a bot meets a connector on its Channels tab, not on Triggers. */
function usesChannels(catalogueId: string | null): boolean {
  const provider = connectorCatalogueProvider(catalogueId ?? "");
  return (
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    connectorMentionProviderSchema.safeParse(provider).success
  );
}
