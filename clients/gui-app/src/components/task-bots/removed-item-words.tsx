import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  mentionProviderOf,
  mentionText,
  type MentionProvider,
} from "@/components/task-bots/bot-channels/mention-model";
import { botMentionsQueryOptions } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotGitlabQuery } from "@/hooks/bot-connectors/use-bot-gitlab";
import { botLinearAppQueryOptions } from "@/hooks/bot-connectors/use-bot-linear-app";
import { awaitsBotRules } from "@/hooks/bot-connectors/use-bot-in-use";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import {
  advertisementsFromDescriptors,
  serviceOf,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useTriggerText } from "@/hooks/bot-triggers/use-trigger-text";

interface ItemProps {
  readonly bot: ConnectorBotKey;
  readonly item: ConnectorInUseItem;
}

/**
 * What an archive or a delete takes from a service, in the words the bot's own
 * window has for it: a trigger as its list writes it, a channel by what people
 * type there. Where those can't be read it is the name the server listed.
 */
export function RemovedItemWords(props: ItemProps): ReactNode {
  const { item } = props;
  // A bot's own app answers to the name the server lists, whatever the shared
  // connection's mention name is.
  if (item.provider === "webhook" || item.ownApp === true)
    return <ListedName item={item} />;
  if (item.kind === "trigger") return <TriggerWords {...props} />;
  // Only a bot’s own Linear rule has this prefix. Older shared channels
  // offer no app to read and their shared handle does not name this bot.
  if (item.provider === "linear")
    return item.bindingId?.startsWith("ln:") ? (
      <LinearWords bot={props.bot} />
    ) : null;
  if (item.provider === "telegram") return <TelegramWords {...props} />;
  if (item.provider === "gitlab") return <GitlabWords {...props} />;
  const mention = mentionProviderOf(item.provider);
  if (mention !== null) return <MentionWords {...props} provider={mention} />;
  return <ListedName item={item} />;
}

function Lines(props: { readonly lines: readonly string[] }): ReactNode {
  return props.lines.map((line) => (
    <span key={line} className="text-ui-xs wrap-anywhere text-muted-foreground">
      {line}
    </span>
  ));
}

/** The server's name for it, unless it only says the service again. */
function ListedName(props: Pick<ItemProps, "item">): ReactNode {
  const { name, provider } = props.item;
  return name === connectorProviderLabel(provider) ? null : (
    <Lines lines={[name]} />
  );
}

/** Keeps the line's place while its words are on their way. */
function AwaitedLine(): ReactNode {
  return (
    <span aria-hidden className="text-ui-xs">
      &nbsp;
    </span>
  );
}

function TriggerWords({ bot, item }: ItemProps): ReactNode {
  const bindings = useBotConnectorBindings(bot);
  const descriptors = useBotTriggerDescriptorsQuery(bot, true);
  if (awaitsBotRules(bindings) || awaitsBotRules(descriptors))
    return <AwaitedLine />;
  const binding = bindings.data?.bindings.find(
    ({ id }) => id === item.bindingId,
  );
  const service =
    binding === undefined
      ? undefined
      : serviceOf(
          advertisementsFromDescriptors(descriptors.data?.providers ?? []),
          binding,
        );
  if (binding === undefined || service === undefined)
    return <ListedName item={item} />;
  return <BindingWords bot={bot} binding={binding} service={service} />;
}

function BindingWords(props: {
  readonly bot: ConnectorBotKey;
  readonly binding: ConnectorBindingDetails;
  readonly service: BotTriggerServiceAdvertisement;
}): ReactNode {
  const { bot, binding, service } = props;
  const { lines } = useTriggerText({
    bot,
    binding,
    descriptor: service.descriptor,
    read: service.connected,
  });
  // On GitHub it says where the bot's name works, which is no trigger.
  const mentions =
    binding.provider === "github"
      ? []
      : service.descriptor.triggers
          .filter(
            ({ kind, addressesBot }) =>
              addressesBot &&
              binding.triggers.some((trigger) => trigger.kind === kind),
          )
          .map(({ label }) => label);
  // Its place and events, then the one filter they share, fit one line.
  const words = lines.length > 2 ? lines : [lines.join(" · ")];
  return (
    <Lines
      lines={mentions.length === 0 ? words : [...words, mentions.join(", ")]}
    />
  );
}

function TelegramWords({ bot, item }: ItemProps): ReactNode {
  const channels = useBotChannelsQuery(bot);
  if (awaitsBotRules(channels)) return <AwaitedLine />;
  const handle = channels.data?.channels
    .flatMap((channel) =>
      channel.provider === "telegram" && channel.state === "connected"
        ? [channel.handle.replace(/^@/u, "")]
        : [],
    )
    .at(0);
  return handle === undefined ? (
    <ListedName item={item} />
  ) : (
    <Lines lines={[`@${handle}`]} />
  );
}

/** GitLab gives the bot a name in each group or project it was added to. */
function GitlabWords({ bot, item }: ItemProps): ReactNode {
  const gitlab = useBotGitlabQuery(bot, true);
  if (awaitsBotRules(gitlab)) return <AwaitedLine />;
  const names = new Set(
    gitlab.data?.bot?.names.map(({ username }) => `@${username}`),
  );
  return names.size === 0 ? (
    <ListedName item={item} />
  ) : (
    <Lines lines={[...names]} />
  );
}

function LinearWords({ bot }: Pick<ItemProps, "bot">): ReactNode {
  const app = useQuery(
    botLinearAppQueryOptions(useBotConnectorViewer(), bot, false),
  );
  const name = app.isSuccess && !app.isFetching ? app.data.name : null;
  return name === null ? null : <Lines lines={[name]} />;
}

function MentionWords(
  props: ItemProps & { readonly provider: MentionProvider },
): ReactNode {
  const { bot, item, provider } = props;
  const mentions = useQuery(
    botMentionsQueryOptions(useBotConnectorViewer(), bot, true),
  );
  if (awaitsBotRules(mentions)) return <AwaitedLine />;
  const names =
    mentions.data?.mentions.find((choice) => choice.provider === provider)
      ?.names ?? [];
  const texts = new Set(
    names.flatMap(
      ({ mentionName }) => mentionText(provider, mentionName) ?? [],
    ),
  );
  return texts.size === 0 ? (
    <ListedName item={item} />
  ) : (
    <Lines lines={[...texts]} />
  );
}
