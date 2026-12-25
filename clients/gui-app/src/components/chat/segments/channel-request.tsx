import type { ReactNode } from "react";
import { ArrowUpRight, X } from "lucide-react";
import {
  connectorCatalogueName,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import type {
  ServiceRowBot,
  ServiceRowView,
} from "@/components/chat/service-rows/service-row-view";
import {
  ServiceRequestReader,
  ServiceRowFor,
} from "@/components/chat/service-rows/service-rows";
import { useServiceRowBot } from "@/components/chat/service-rows/use-service-row-bot";
import { useTranscriptBot } from "@/components/chat/use-transcript-bot";
import { Button } from "@/components/ui/button";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { proposalFindUnitId } from "./proposal-card-text";
import { REQUEST_END_TARGET, REQUEST_PRIMARY_TARGET } from "./request-look";
import { RequestAsk, type RenderProposalRequest } from "./request-shell";
import { useCanEditProposals } from "./trigger-proposal-context";
import { chatIdOf, useProposalDismiss } from "./use-proposal-dismiss";

type Channel = NonNullable<ConnectorProposalStamp["channel"]>;

interface ChannelRequestProps {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly channel: Channel;
  readonly dismissed: boolean;
  /** Whether a dismissed request leaves its closed card behind. */
  readonly keepsDismissed: boolean;
  readonly renderRequest: RenderProposalRequest;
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
  // The catalogue's entry holds Jira and Confluence; a bot is added to Jira.
  const service =
    connectorCatalogueProvider(catalogueId) === "jira"
      ? "Jira"
      : connectorCatalogueName(catalogueId);
  if (service === null) return null;
  const name = bot === null ? outsideBotName(null) : `@${bot.name}`;
  const card = { ...props, name, service };
  if (channel.state === "added")
    return (
      <AddedRequest {...card} name={channel.name ?? name} url={channel.url} />
    );
  if (props.dismissed)
    return props.keepsDismissed
      ? renderRequest({
          kind: "Connector",
          readOnly: true,
          subject: `Add ${name} to ${service}`,
          verdict: "Dismissed",
          body: <ChannelAsk {...card} />,
          footer: null,
        })
      : null;
  if (!canEdit || rowBot === null) {
    const ask = (footer: ReactNode): ReactNode =>
      renderRequest({
        kind: "Connector",
        readOnly: !canEdit,
        subject: `Add ${name} to ${service}`,
        verdict: null,
        body: <ChannelAsk {...card} />,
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
  const close = (row: ServiceRowView, alsoLeave: boolean): void => {
    const { leave } = row;
    const blocked =
      locked || (alsoLeave && leave !== null ? leave.disabled : !canDismiss);
    if (blocked) return;
    const release = take("dismiss");
    if (release === null) return;
    void (async () => {
      if (alsoLeave && leave !== null && !(await leave.run())) {
        release();
        return;
      }
      if (session === null || !hostCanDismiss) {
        release();
        return;
      }
      const answer = await dismissMutation
        .mutateAsync({
          epicId: session.epicId,
          chatId: chatIdOf(session.address),
          blockId,
          action: "dismiss",
        })
        .catch(() => null);
      if (answer?.kind !== "proposal" || !answer.proposal.dismissed) release();
    })();
  };
  return (
    <ServiceRowFor
      catalogueId={catalogueId}
      bot={rowBot}
      canEdit
      locked={locked}
      look="card"
    >
      {(row) =>
        row.added === null ? (
          renderRequest({
            kind: "Connector",
            readOnly: false,
            subject: `Add ${name} to ${service}`,
            verdict: null,
            body: <ChannelAsk {...props} />,
            footer: (
              <ChannelActions
                service={service}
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

interface ChannelAskProps {
  readonly blockId: string;
  readonly name: string;
  readonly service: string;
}

function ChannelAsk({ blockId, name, service }: ChannelAskProps): ReactNode {
  return (
    <RequestAsk>
      Add {name} to{" "}
      <span data-chat-find-unit={proposalFindUnitId(blockId)}>{service}</span>
    </RequestAsk>
  );
}

function AddedRequest(
  props: ChannelAskProps & {
    readonly url: string | null;
    readonly renderRequest: RenderProposalRequest;
  },
): ReactNode {
  const { name, service, url } = props;
  const openLink = useOpenLink();
  return props.renderRequest({
    kind: "Connector",
    readOnly: true,
    subject: name,
    verdict: `Added to ${service}`,
    link:
      url === null ? null : (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="relative @max-xs:before:absolute @max-xs:before:-inset-x-2 @max-xs:before:-inset-y-2.5 @max-xs:before:content-['']"
          onClick={(event) => void openLink(url, "auth", event)}
        >
          <span className="@max-xs:sr-only">Open in {service}</span>
          <ArrowUpRight aria-hidden />
        </Button>
      ),
    body: <ChannelAsk {...props} />,
    footer: null,
  });
}

/** What the person can do about the request, or how it stands and the way out. */
function ChannelActions(props: {
  readonly service: string;
  readonly row: ServiceRowView;
  readonly locked: boolean;
  readonly canDismiss: boolean;
  readonly onClose: (alsoLeave: boolean) => void;
}): ReactNode {
  const { canDismiss, locked, onClose, row, service } = props;
  const { add, leave, standing } = row;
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
      </>
    );
  return (
    <>
      <Button
        type="button"
        size="sm"
        className={REQUEST_PRIMARY_TARGET}
        disabled={locked || add === null}
        onClick={() => add?.()}
      >
        Add to {service}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={REQUEST_END_TARGET}
        disabled={!canDismiss}
        onClick={() => onClose(false)}
      >
        Dismiss
      </Button>
    </>
  );
}
