import type { ReactNode } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import type { ServiceRowView } from "@/components/chat/service-rows/service-row-view";
import { ServiceRowFor } from "@/components/chat/service-rows/service-rows";
import { useServiceRowBot } from "@/components/chat/service-rows/use-service-row-bot";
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
  const bot = useOutsideBot();
  const rowBot = useServiceRowBot();
  const canEdit = useCanEditProposals();
  const service = connectorCatalogueName(catalogueId);
  if (service === null) return null;
  const name = bot === null ? outsideBotName(bot) : `@${bot.name}`;
  const card = { ...props, name, service };
  if (channel.state === "added")
    return (
      <AddedRequest
        {...card}
        name={channel.name === null ? name : `@${channel.name}`}
        url={channel.url}
      />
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
  if (!canEdit || rowBot === null)
    return renderRequest({
      kind: "Connector",
      readOnly: !canEdit,
      subject: `Add ${name} to ${service}`,
      verdict: null,
      body: <ChannelAsk {...card} />,
      footer: null,
    });
  return (
    <ServiceRowFor catalogueId={catalogueId} bot={rowBot} canEdit look="card">
      {(row) =>
        row.added === null ? (
          renderRequest({
            kind: "Connector",
            readOnly: false,
            subject: `Add ${name} to ${service}`,
            verdict: null,
            body: <ChannelAsk {...card} />,
            footer: (
              <ChannelActions
                blockId={props.blockId}
                service={service}
                row={row}
              />
            ),
          })
        ) : (
          <AddedRequest
            {...card}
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
          onClick={(event) => void openLink(url, "auth", event)}
        >
          Open in {service}
          <ArrowUpRight aria-hidden />
        </Button>
      ),
    body: <ChannelAsk {...props} />,
    footer: null,
  });
}

/** What the person can do about the request, or how it stands and the way out. */
function ChannelActions(props: {
  readonly blockId: string;
  readonly service: string;
  readonly row: ServiceRowView;
}): ReactNode {
  const { row, service } = props;
  const { add, leave, standing } = row;
  const session = useChatTileSession();
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    props.blockId,
  );
  const { holder, take } = useWriteSlot<"dismiss">();
  const canDismiss =
    session !== null &&
    hostCanDismiss &&
    holder === null &&
    !dismissMutation.isPending;
  const close = (alsoLeave: boolean): void => {
    const blocked = alsoLeave && leave !== null ? leave.disabled : !canDismiss;
    if (blocked) return;
    const release = take("dismiss");
    if (release === null) return;
    if (alsoLeave) leave?.run();
    if (session === null || !hostCanDismiss) {
      release();
      return;
    }
    void dismissMutation
      .mutateAsync({
        epicId: session.epicId,
        chatId: chatIdOf(session.address),
        blockId: props.blockId,
        action: "dismiss",
      })
      .then(
        (answer) => {
          if (answer.kind !== "proposal" || !answer.proposal.dismissed)
            release();
        },
        () => {
          release();
        },
      );
  };
  const leaveDisabled =
    holder !== null || (leave === null ? !canDismiss : leave.disabled);
  if (standing !== null)
    return (
      <>
        {standing}
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          className="ml-auto @max-md:size-11"
          aria-label={leave === null ? "Dismiss" : leave.label}
          disabled={leaveDisabled}
          onClick={() => close(true)}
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
        disabled={add === null}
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
        onClick={() => close(false)}
      >
        Dismiss
      </Button>
    </>
  );
}
