import {
  CONNECTOR_ACTION,
  CONNECTOR_DISMISS,
  REQUEST_TARGET,
} from "./request-look";
import {
  setupApprovalFailure,
  setupApprovalLabel,
} from "./setup-approval-label";
import { AskConnectorAgain } from "./ask-again";
import type { ReactNode } from "react";
import { ArrowUpRight, CheckCircle2, X } from "lucide-react";
import { toast } from "sonner";
import {
  CONNECTOR_SET_UP_ACTION,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorPlaceLevelRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import type {
  ServiceRowBot,
  ServiceRowServer,
  ServiceRowView,
} from "@/components/chat/service-rows/service-row-view";
import {
  ServiceRequestReader,
  ServiceRowFor,
} from "@/components/chat/service-rows/service-rows";
import { useServiceRowBot } from "@/components/chat/service-rows/use-service-row-bot";
import { ConnectorIdentity } from "./service-card";
import { useTranscriptBot } from "@/components/chat/use-transcript-bot";
import { Button } from "@/components/ui/button";
import {
  discordMemberships,
  useBotDiscordHistoryQuery,
} from "@/hooks/bot-connectors/use-bot-discord";
import {
  useBotSetPlacesQuery,
  useDiscordChannelPageQuery,
} from "@/hooks/bot-connectors/use-bot-places";
import { useBotStanding } from "@/hooks/bot-triggers/use-bot-standing";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { OfferedButton } from "./offered-button";
import { proposalFindUnitId } from "./proposal-card-text";
import { RequestAsk, type RenderProposalRequest } from "./request-shell";
import { useCanEditProposals } from "./trigger-proposal-context";
import {
  proposalDismissRequest,
  useProposalDismiss,
} from "./use-proposal-dismiss";

type Channel = NonNullable<ConnectorProposalStamp["channel"]>;

interface ChannelRequestProps {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly channel: Channel;
  readonly dismissed: boolean;
  readonly renderRequest: RenderProposalRequest;
}

/** The service a request adds the bot to; null for none. */
function requestedService(catalogueId: string): string | null {
  // The catalogue's entry holds Jira and Confluence; a bot is added to Jira.
  return connectorCatalogueProvider(catalogueId) === "jira"
    ? "Jira"
    : connectorCatalogueName(catalogueId);
}

/** Discord asks to join by the name in Traycer. Other services use a mention. */
function askingName(
  bot: Pick<ServiceRowBot, "name"> | null,
  joins: boolean,
): string {
  if (bot === null) return outsideBotName(null);
  return joins ? bot.name : `@${bot.name}`;
}

/**
 * "Add @Reviewer to Slack": a bot asks to be added to a chat service. While it
 * is asked, the card holds the bot's own row of that service. Closed it says
 * what became of it.
 */
export function ChannelRequest(props: ChannelRequestProps): ReactNode {
  const { catalogueId, channel, renderRequest } = props;
  const ownBot = useOutsideBot();
  const readBot = useTranscriptBot(ownBot === null);
  const bot = ownBot ?? readBot;
  const rowBot = useServiceRowBot();
  const canEdit = useCanEditProposals();
  const service = requestedService(catalogueId);
  if (service === null) return null;
  const joins = catalogueId === "discord";
  const name = askingName(bot, joins);
  const card = {
    ...props,
    name,
    service,
    server: joins ? (channel.server ?? null) : null,
    joins,
  };
  if (channel.state === "added")
    return (
      <AddedRequest
        {...card}
        rowBot={canEdit ? rowBot : null}
        name={channel.name ?? name}
        url={channel.url}
      />
    );
  const canAnswer = canEdit && rowBot !== null;
  if (props.dismissed)
    return renderRequest({
      kind: "Connector",
      readOnly: true,
      subject: `Add ${name} to ${service}`,
      verdict: "Dismissed",
      link: canAnswer ? <AskConnectorAgain blockId={props.blockId} /> : null,
      body: <ChannelAsk {...card} />,
      footer: null,
    });
  if (!canAnswer) {
    const ask = (footer: ReactNode): ReactNode =>
      renderRequest({
        kind: "Connector",
        readOnly: !canEdit,
        subject: `Add ${name} to ${service}`,
        verdict: null,
        body: (
          <ConnectorIdentity catalogueId={catalogueId} name={service}>
            <ChannelAsk {...card} />
          </ConnectorIdentity>
        ),
        footer,
      });
    const asked = rowBot ?? readBot;
    return asked === null ? (
      ask(null)
    ) : (
      <ServiceRequestReader catalogueId={catalogueId} bot={asked.key}>
        {ask}
      </ServiceRequestReader>
    );
  }
  return <OpenChannelRequest {...card} rowBot={rowBot} />;
}

function OpenChannelRequest(
  props: ChannelRequestProps &
    ChannelAskProps & {
      readonly rowBot: ServiceRowBot;
    },
): ReactNode {
  const { blockId, catalogueId, name, renderRequest, rowBot, service } = props;
  const session = useChatTileSession();
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    blockId,
  );
  const { holder, take } = useWriteSlot<"dismiss">();
  const locked = holder !== null || dismissMutation.isPending;
  const canDismiss = session !== null && hostCanDismiss && !locked;
  const always = useAlwaysAllow(props.joins ? rowBot.key : null);
  const close = (row: ServiceRowView, alsoLeave: boolean): void => {
    const { leave } = row;
    const blocked =
      locked || (alsoLeave && leave !== null ? leave.disabled : !canDismiss);
    if (blocked) return;
    const release = take("dismiss");
    if (release === null) return;
    void (async () => {
      if (alsoLeave && leave !== null && !(await leave.run())) return;
      if (session === null || !hostCanDismiss) return;
      await dismissMutation.mutateAsync(
        proposalDismissRequest(session, blockId),
      );
    })()
      .catch(() => undefined)
      .finally(release);
  };
  return (
    <ServiceRowFor
      catalogueId={catalogueId}
      bot={rowBot}
      canEdit
      locked={locked}
      look="card"
      server={props.server}
    >
      {(row) =>
        row.added === null ? (
          renderRequest({
            kind: "Connector",
            readOnly: row.readOnly ?? false,
            subject: `Add ${name} to ${service}`,
            verdict: null,
            body: <ChannelHeading {...props} added={false} />,
            footer: (
              <ChannelActions
                addLabel={props.joins ? "Allow" : `Add to ${service}`}
                dismissLabel={props.joins ? "Not now" : "Dismiss"}
                always={always}
                row={row}
                locked={locked}
                canDismiss={canDismiss}
                onClose={(alsoLeave) => close(row, alsoLeave)}
              />
            ),
          })
        ) : (
          <AddedRequest
            {...props}
            name={`@${row.added.name}`}
            url={row.added.url}
          />
        )
      }
    </ServiceRowFor>
  );
}

type AlwaysAllow = "reserved" | { readonly save: () => void };

/**
 * Only Discord has this option. Keep its height even if it isn't offered.
 * A chat following its end would otherwise move the buttons under the pointer
 * as a permission read completes or another view revokes the grant.
 */
function useAlwaysAllow(bot: ConnectorBotKey | null): AlwaysAllow | null {
  const { allow, rows, status } = useBotStanding(bot);
  const allowed = rows.some(
    ({ provider, action }) =>
      provider === "discord" && action === CONNECTOR_SET_UP_ACTION,
  );
  if (bot === null) return null;
  if (status !== "ready" || allowed) return "reserved";
  return {
    save: () => {
      allow({ provider: "discord", action: CONNECTOR_SET_UP_ACTION }).catch(
        () => {
          toast.error(setupApprovalFailure("discord"));
        },
      );
    },
  };
}

interface ChannelAskProps {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly name: string;
  readonly service: string;
  readonly server: ServiceRowServer | null;
  /** The bot asks to join a server, which the person allows. */
  readonly joins: boolean;
}

function ChannelAsk(props: ChannelAskProps): ReactNode {
  const { blockId, joins, name, server, service } = props;
  return (
    <>
      <RequestAsk>
        Add {name} to{" "}
        <span data-chat-find-unit={proposalFindUnitId(blockId)}>{service}</span>
        {joins ? "?" : null}
      </RequestAsk>
      {server === null ? null : (
        <p className="mt-2 text-ui-sm break-words">{server.name}</p>
      )}
    </>
  );
}

function ChannelHeading(
  props: ChannelAskProps & { readonly added: boolean },
): ReactNode {
  const { blockId, service, name, added, joins, catalogueId } = props;
  return (
    <ConnectorIdentity
      name={service}
      catalogueId={service === "Jira" ? "jira" : catalogueId}
    >
      {joins && !added ? (
        <ChannelAsk {...props} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className="text-ui font-semibold"
              data-chat-find-unit={proposalFindUnitId(blockId)}
            >
              {service}
            </span>
            {added ? (
              <span
                role="status"
                className="inline-flex items-center gap-1 text-ui-xs text-success-foreground"
              >
                <CheckCircle2 className="size-3.5" aria-hidden />
                Connected
              </span>
            ) : null}
          </div>
          <span className="block text-muted-foreground">
            {name}
            {props.server === null ? null : ` · ${props.server.name}`}
          </span>
        </>
      )}
    </ConnectorIdentity>
  );
}

const ANY_DISCORD_CHANNEL = "a channel it's in";

function isDiscordChannel(row: ConnectorPlaceLevelRow): boolean {
  return (
    row.thread === null &&
    row.kind !== "direct" &&
    row.level !== "off" &&
    row.name.trim() !== ""
  );
}

function firstChannel(
  page: ConnectorPlacesResponse,
  off: ReadonlySet<string> | null,
): string | null {
  const channel = page.places.find(
    (row) => isDiscordChannel(row) && !off?.has(row.place),
  );
  return channel === undefined
    ? null
    : `#${channel.name.trim().replace(/^#+/, "")}`;
}

function DefaultDiscordChannel(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly configured: readonly ConnectorPlaceLevelRow[];
}): ReactNode {
  const read = useDiscordChannelPageQuery(props.bot, props.installKey);
  const page = read.data?.pages[0];
  if (read.isError || !page || page.paused) return ANY_DISCORD_CHANNEL;
  // Opening Channels can refresh "set" while "all" still lists old defaults.
  const off = new Set<string>();
  for (const row of props.configured) {
    if (row.thread === null && row.level === "off") off.add(row.place);
  }
  return firstChannel(page, off) ?? ANY_DISCORD_CHANNEL;
}

function DiscordChannel(props: {
  readonly bot: ConnectorBotKey;
  readonly server: ServiceRowServer | null;
  readonly url: string | null;
}): ReactNode {
  const { bot, server, url } = props;
  const discord = useBotDiscordHistoryQuery(bot);
  // A server picked on Discord's page may be known only by the saved link.
  const matches = discordMemberships(discord.data).filter(
    (entry) =>
      (server === null || server.id === entry.serverId) &&
      (url === null || url === entry.url),
  );
  const installKey =
    discord.isError || matches.length !== 1 ? null : matches[0].installKey;
  const places = useBotSetPlacesQuery(
    bot,
    "discord",
    installKey,
    installKey === null ? false : "history",
  );
  if (
    installKey === null ||
    places.isError ||
    !places.data ||
    places.data.paused
  )
    return ANY_DISCORD_CHANNEL;
  return (
    firstChannel(places.data, null) ?? (
      <DefaultDiscordChannel
        bot={bot}
        installKey={installKey}
        configured={places.data.places}
      />
    )
  );
}

function AddedRequest(
  props: ChannelAskProps & {
    readonly rowBot: ServiceRowBot | null;
    readonly url: string | null;
    readonly renderRequest: RenderProposalRequest;
  },
): ReactNode {
  const { rowBot, joins, server, service, url } = props;
  const name = joins ? `@${props.name.replace(/^@+/, "")}` : props.name;
  const openLink = useOpenLink();
  return props.renderRequest({
    kind: "Connector",
    readOnly: true,
    subject: name,
    verdict: `Added to ${service}`,
    verdictNotice: joins ? (
      <p
        data-find-skip=""
        className="text-ui-xs text-muted-foreground wrap-anywhere"
      >
        In{" "}
        {rowBot === null ? (
          ANY_DISCORD_CHANNEL
        ) : (
          <DiscordChannel bot={rowBot.key} server={server} url={url} />
        )}
        , write {name} and your question.
      </p>
    ) : null,
    link:
      url === null ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={CONNECTOR_ACTION}
          onClick={(event) => void openLink(url, "service", event)}
        >
          Open in {service}
          <ArrowUpRight aria-hidden />
        </Button>
      ),
    body: <ChannelHeading {...props} name={name} added />,
    footer: null,
  });
}

/** What the person can do about the request, or how it stands and the way out. */
function ChannelActions(props: {
  readonly addLabel: string;
  readonly dismissLabel: string;
  /** Adds the bot too. Null where that isn't offered. */
  readonly always: AlwaysAllow | null;
  readonly row: ServiceRowView;
  readonly locked: boolean;
  readonly canDismiss: boolean;
  readonly onClose: (alsoLeave: boolean) => void;
}): ReactNode {
  const { always, canDismiss, locked, onClose, row } = props;
  const { add, leave, standing } = row;
  if (row.readOnly) return standing;
  const leaveDisabled =
    locked || (leave === null ? !canDismiss : leave.disabled);
  if (standing !== null)
    return (
      <>
        {standing}
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          className="ml-auto @max-md:size-11"
          aria-label={leave === null ? "Dismiss" : "Cancel"}
          disabled={leaveDisabled}
          onClick={() => onClose(true)}
        >
          <X aria-hidden />
        </Button>
        {row.below === undefined || row.below === null ? null : (
          <div className="min-w-0 basis-full">{row.below}</div>
        )}
      </>
    );
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={always === null ? CONNECTOR_DISMISS : REQUEST_TARGET}
        disabled={!canDismiss}
        onClick={() => onClose(false)}
      >
        {props.dismissLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        className={CONNECTOR_ACTION}
        disabled={locked || add === null}
        onClick={() => add?.()}
      >
        {props.addLabel}
      </Button>
      {/* A later standing read must never put a grant where Not now was,
          including when the buttons would fit side by side. */}
      {always === null ? null : (
        <OfferedButton
          offer={always === "reserved" ? "gone" : "ready"}
          variant="outline"
          size="two-line"
          className={`${REQUEST_TARGET} w-full whitespace-normal`}
          disabled={locked || add === null}
          onClick={() => {
            if (always === "reserved") return;
            always.save();
            add?.();
          }}
        >
          {setupApprovalLabel("discord")}
        </OfferedButton>
      )}
    </>
  );
}
