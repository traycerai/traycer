import { connectorServiceConnection } from "@traycer/protocol/environment/connector-installs";
import type {
  BotChannel,
  BotChannelProvider,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { Linking } from "react-native";
import {
  AUDIENCE_LABELS,
  BOT_CHANNELS_COPY,
} from "@/components/task-bots/bot-channels/bot-channels-copy";
import type {
  MentionProvider,
  MentionService,
} from "@/components/task-bots/bot-channels/mention-model";
import {
  handleOfInput,
  isValidHandle,
} from "@/components/task-bots/bot-channels/slack-channel-model";
import type { BotChannelsForm } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useRenamedBotMentionsQuery } from "@/hooks/bot-connectors/use-renamed-bot-mentions-query";
import type { ComputerClient } from "../../../../client";
import { servicesOf } from "../../../chat/segments/cards/proposals";
import { useCell } from "../../../settings/machine/cell";
import { fleetOf } from "../../../settings/machine/fleet";
import { AppText } from "../../../shell/controls";
import { Group, Row, SkeletonRows } from "../../../shell/rows";
import { useConnectorPages, type ConnectorView } from "./forms";
import { MentionPage, MentionSummary } from "./Mention";
import { ConnectRow, Problem, ServiceMark, SwitchRow } from "./parts";
import { SlackPage, slackLabel } from "./Slack";
import { SlackApp } from "./SlackApp";
import { TelegramPage } from "./Telegram";

type Provider = BotChannelProvider | MentionProvider;

/** Chat services first, then code and issues. */
const ORDER: readonly Provider[] = [
  "slack",
  "discord",
  "teams",
  "telegram",
  "github",
  "gitlab",
  "linear",
  "jira",
];

interface ServiceLine {
  readonly provider: Provider;
  readonly connected: boolean;
  readonly row: ReactElement;
}

/** After its sandbox is gone, a bot's own Slack app can only be removed. */
function showsOwnSlack(
  { slackApp }: BotChannelsForm,
  sandboxRemoved: boolean,
): boolean {
  if (!slackApp.own || !sandboxRemoved) return slackApp.own;
  const { data } = slackApp.query;
  return data === undefined || "installKey" in data;
}

/** Where the bot can be written to, besides this app. */
export function Channels({ view }: { view: ConnectorView }) {
  const { channels: form, mentions, sandboxRemoved, saving } = view;
  const pages = useConnectorPages();
  useRenamedBotMentionsQuery(
    form.bot,
    !saving && mentions.installed.length > 0 && !mentions.pending,
  );
  // A removed sandbox locks every edit except removing a connection.
  const removeLocked = !form.canEdit || saving;
  const locked = removeLocked || sandboxRemoved;
  const mentionsLocked = locked || mentions.pending;
  // Slack and Telegram come from one read and the rest from another, so
  // neither hides the other by failing.
  const read = form.channels;
  const chats = read.isError ? null : (read.data ?? null);

  function openChat(provider: "slack" | "telegram") {
    mentions.leave(() => form.setPanel(provider));
    pages.push(
      connectorProviderLabel(provider),
      provider === "slack" ? <SlackPage /> : <TelegramPage />,
      () => pages.view.get().channels.setPanel(null),
    );
  }
  function openMention(service: MentionService) {
    mentions.leave(() => {
      form.setPanel(null);
      mentions.show(service);
    });
    pages.push(
      connectorProviderLabel(service.provider),
      <MentionPage identity={service.identity} />,
      () => pages.view.get().mentions.leave(() => undefined),
    );
  }
  function connectLine(
    provider: Provider,
    disabled: boolean,
    onPress: () => void,
  ): ServiceLine | null {
    if (sandboxRemoved) return null;
    return {
      provider,
      connected: false,
      row: (
        <ConnectRow
          provider={provider}
          title={connectorProviderLabel(provider)}
          disabled={disabled}
          onPress={onPress}
        />
      ),
    };
  }
  const signIn = (provider: Provider) =>
    pages.connect(provider, {
      reconnect: false,
      onConnected: mentions.retry,
      onCancelled: () => undefined,
    });

  function chatLine(entry: BotChannel): ServiceLine | null {
    const { provider } = entry;
    // Until the two reads agree, the mentions' row is the only one.
    if (mentions.services.some((service) => service.provider === provider))
      return null;
    if (entry.state !== "connected") {
      if (provider === "telegram")
        return connectLine(provider, locked, () => openChat("telegram"));
      return provider === "slack" || mentions.answersChats
        ? connectLine(provider, locked, () => signIn(provider))
        : null;
    }
    if (sandboxRemoved && !entry.enabled) return null;
    if (provider === "telegram")
      return {
        provider,
        connected: true,
        row: (
          <SwitchRow
            title={connectorProviderLabel(provider)}
            leading={<ServiceMark provider={provider} />}
            toggle={null}
            onPress={() => openChat("telegram")}
          >
            <AppText kind="footnote" tone="muted">
              @{entry.handle.replace(/^@/u, "")}
            </AppText>
          </SwitchRow>
        ),
      };
    // Discord and Teams are answered with the mentions once connected.
    return entry.provider === "slack"
      ? {
          provider,
          connected: true,
          row: (
            <SlackLine
              entry={entry}
              form={form}
              disabled={saving}
              locked={removeLocked}
              open={() => openChat("slack")}
            />
          ),
        }
      : null;
  }
  function mentionLine(service: MentionService): ServiceLine | null {
    const { provider, choice } = service;
    if (choice === null)
      return connectLine(provider, mentionsLocked, () => signIn(provider));
    if (sandboxRemoved && !service.answers) return null;
    const on = choice.state !== "removed";
    const { editing } = mentions.names;
    const label = connectorProviderLabel(provider);
    return {
      provider,
      connected: true,
      row: (
        <SwitchRow
          title={label}
          leading={<ServiceMark provider={provider} />}
          toggle={{
            label,
            on,
            disabled:
              removeLocked || mentions.pending || mentions.names.opening,
            onChange: (next) => mentions.toggle(service, next),
          }}
          onPress={on && !saving ? () => openMention(service) : null}
        >
          {on && <MentionSummary view={view} service={service} />}
          {on && editing?.provider === provider && editing.error !== null && (
            <AppText kind="footnote" tone="error" accessibilityRole="alert">
              {editing.error}
            </AppText>
          )}
        </SwitchRow>
      ),
    };
  }

  const lines = [
    ...(chats ?? []).flatMap((entry) => chatLine(entry) ?? []),
    ...mentions.services.flatMap((service) => mentionLine(service) ?? []),
  ].sort(
    (left, right) =>
      Number(right.connected) - Number(left.connected) ||
      ORDER.indexOf(left.provider) - ORDER.indexOf(right.provider),
  );
  const ownSlack = chats !== null && showsOwnSlack(form, sandboxRemoved);
  const teamsOffered = lines.some(
    (line) => line.provider === "teams" && !line.connected,
  );
  return (
    <>
      {form.unavailable.length > 0 && (
        <Problem
          line={`${form.unavailable.map(connectorProviderLabel).join(", ")} · Connection changed`}
          tone="muted"
          action={{
            label: "Discard unavailable edits",
            disabled: removeLocked,
            onPress: form.discardUnavailable,
          }}
        />
      )}
      {sandboxRemoved && <SandboxRemoved />}
      {read.isError && isBotConnectorOutage(read.error) && (
        <Problem
          line={BOT_CHANNELS_COPY.loadFailed}
          tone="error"
          action={{
            label: BOT_CHANNELS_COPY.retry,
            disabled: read.isFetching,
            onPress: () => void read.refetch(),
          }}
        />
      )}
      {mentions.failed && !(sandboxRemoved && mentions.notFound) && (
        <Problem
          line={BOT_CHANNELS_COPY.loadFailed}
          tone="error"
          action={{
            label: BOT_CHANNELS_COPY.retry,
            disabled: mentions.pending,
            onPress: mentions.retry,
          }}
        />
      )}
      {mentions.unavailable && !mentions.pending && !mentions.failed && (
        <Problem
          line="Mention changes unavailable"
          tone="muted"
          action={{
            label: "Discard changes",
            disabled: removeLocked,
            onPress: mentions.discard,
          }}
        />
      )}
      {ownSlack && (
        <SlackApp
          slackApp={form.slackApp}
          locked={removeLocked}
          onHandle={() => openChat("slack")}
        />
      )}
      {lines.length > 0 ? (
        <Group>
          {lines.map(({ provider, row }) => (
            <Fragment key={provider}>{row}</Fragment>
          ))}
        </Group>
      ) : (
        (read.isPending || mentions.pending) && (
          <Group>
            <SkeletonRows count={4} />
          </Group>
        )
      )}
      {teamsOffered && form.canEdit && (
        <AddToTeam disabled={locked} onAdded={mentions.retry} />
      )}
      {chats !== null && (ownSlack || lines.length > 0) && (
        <Audience form={form} locked={locked} />
      )}
    </>
  );
}

export function SandboxRemoved() {
  return (
    <Problem
      line="This bot’s sandbox was removed."
      tone="muted"
      action={null}
    />
  );
}

/** A bot on a Slack handle: the handle, its channels and the switch. */
function SlackLine({
  entry,
  form,
  disabled,
  locked,
  open,
}: {
  entry: SlackConnectedChannel;
  form: BotChannelsForm;
  disabled: boolean;
  locked: boolean;
  open: () => void;
}) {
  const { provider, installKey } = entry;
  const blocked = form.unavailable.includes(provider);
  const on = form.installs[provider]?.enabled ?? entry.enabled;
  const handle = handleOfInput(form.handleText);
  const label = connectorProviderLabel(provider);
  const places = [
    ...(handle === "" ? [] : [`@${handle}`]),
    ...form.rows.map((row) => `#${slackLabel(form, row)}`),
  ];
  return (
    <SwitchRow
      title={label}
      leading={<ServiceMark provider={provider} />}
      toggle={{
        label,
        on,
        disabled: locked || blocked,
        onChange: (next) => {
          form.setInstall(
            entry,
            next
              ? { provider, installKey, enabled: true, handle }
              : { provider, installKey, enabled: false, handle: null },
          );
          // Save waits for a handle Slack takes, and the page holds the field
          // and the reason Slack refused it.
          if (next && (!isValidHandle(handle) || form.slackRefusal !== null))
            open();
        },
      }}
      onPress={disabled || blocked ? null : open}
    >
      {on && places.length > 0 && (
        <AppText kind="footnote" tone="muted">
          {places.join("  ")}
        </AppText>
      )}
    </SwitchRow>
  );
}

function Audience({
  form,
  locked,
}: {
  form: BotChannelsForm;
  locked: boolean;
}) {
  const { audienceValue: value } = form;
  return (
    <>
      {form.audienceRead === "outage" && (
        <Problem
          line={BOT_CHANNELS_COPY.loadFailed}
          tone="error"
          action={{
            label: BOT_CHANNELS_COPY.retry,
            disabled: form.audienceFetching,
            onPress: form.retryAudience,
          }}
        />
      )}
      {value !== null && (
        <Group title={BOT_CHANNELS_COPY.audience}>
          {form.audienceChoices.map((audience) => (
            <Row
              key={audience}
              title={AUDIENCE_LABELS[audience]}
              trailing={audience === value ? "check" : undefined}
              disabled={locked}
              onPress={() => form.setAudience(audience)}
            />
          ))}
        </Group>
      )}
    </>
  );
}

/** The computer `hostId` names, once this app has a connection to it. */
function useKeeper(
  computer: ComputerClient,
  hostId: string,
): ComputerClient | null {
  const { connections } = fleetOf(computer);
  const held = useSyncExternalStore(
    connections.subscribe,
    connections.getSnapshot,
  ).get(hostId);
  const unopened = held === undefined;
  useEffect(() => {
    if (unopened) connections.open(hostId).catch(() => undefined);
  }, [connections, hostId, unopened]);
  return held?.phase === "ready" ? held.computer : null;
}

/**
 * Teams is connected and has no team yet. Connect stays above it, because it
 * alone repairs a lapsed Microsoft sign-in, which reads the same.
 */
function AddToTeam({
  disabled,
  onAdded,
}: {
  disabled: boolean;
  onAdded: () => void;
}) {
  const { computer, hostId } = useConnectorPages();
  const account = computer.accountReads;
  // Only the computer that keeps the bot can say which environment it is in.
  const keeper = useKeeper(computer, hostId);
  const own = useCell(keeper === null ? null : fleetOf(keeper).own);
  const environmentId =
    own.data === null || own.data.status.principal === null
      ? undefined
      : own.data.environmentId;
  const services = useCell(
    account === undefined || environmentId === undefined
      ? null
      : servicesOf(account, environmentId),
  );
  const teams = services.data?.connectors.find(
    (row) => row.catalogueId === "teams",
  );
  const added =
    teams !== undefined && connectorServiceConnection(teams) === "connected";
  const tell = useEffectEvent(onAdded);
  useEffect(() => {
    if (added) tell();
  }, [added]);
  const url =
    teams !== undefined &&
    "teamsAddUrl" in teams &&
    teams.events?.status === "awaiting_approval"
      ? teams.teamsAddUrl
      : undefined;
  if (url === undefined) return null;
  return (
    <Group>
      <Row
        title="Add to a team"
        leading={<ServiceMark provider="teams" />}
        trailing="chevron"
        disabled={disabled}
        onPress={() => void Linking.openURL(url)}
      />
    </Group>
  );
}
