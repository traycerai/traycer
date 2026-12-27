import { AskConnectorAgain } from "./ask-again";
import { use, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { useTelegramProposal } from "@/components/task-bots/bot-channels/use-telegram-proposal";
import { displayTitle } from "@/lib/display-title";
import { useChatById } from "@/lib/epic-selectors";
import {
  ConnectorProposalCard,
  DismissedConnectorProposal,
} from "./connector-proposal-card";
import type { RenderProposalRequest } from "./request-shell";
import { TelegramGroupProposal } from "./telegram-group-proposal";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "./trigger-proposal-context";
import {
  proposalDismissRequest,
  useProposalDismiss,
} from "./use-proposal-dismiss";

const NAME = connectorProviderLabel("telegram");
const noPress = (): void => undefined;

interface TelegramProposalProps {
  readonly blockId: string;
  readonly dismissed: boolean;
  /** The group it asks to be added to, for a bot that is in Telegram. */
  readonly place: ConnectorProposalStamp["place"];
  readonly renderRequest: RenderProposalRequest | undefined;
}

/** A bot asks to be added to Telegram or to a group there, in its own chat. */
export function TelegramProposal(props: TelegramProposalProps): ReactNode {
  const { place } = props;
  const proposals = use(TriggerProposalContext);
  const name = place?.name ?? NAME;
  const canEdit = useCanEditProposals();
  if (props.dismissed)
    return (
      <DismissedConnectorProposal
        blockId={props.blockId}
        kind={place === undefined ? "Connector" : "Telegram"}
        name={name}
        reopen={
          canEdit && proposals !== null && place === undefined ? (
            <AskConnectorAgain blockId={props.blockId} />
          ) : null
        }
        renderRequest={props.renderRequest}
      />
    );
  // A copy of the chat has no bot to add, only what it asked for.
  if (proposals === null)
    return (
      <ConnectorProposalCard
        blockId={props.blockId}
        catalogueId="telegram"
        readOnly
        renderRequest={props.renderRequest}
        name={name}
        addedBot={undefined}
        place={
          place === undefined ? undefined : { service: "Telegram", press: null }
        }
        environmentLabel={undefined}
        standing={null}
        waiting={false}
        workspace={null}
        connected={place?.state === "added"}
        dismissed={false}
        connectOffer="gone"
        showDismiss={false}
        reconnect={false}
        connectDisabled
        dismissDisabled
        onConnect={noPress}
        onDismiss={noPress}
      />
    );
  return place === undefined ? (
    <OpenTelegramProposal {...props} bot={proposals.bot} />
  ) : (
    <TelegramGroupProposal {...props} bot={proposals.bot} place={place} />
  );
}

function OpenTelegramProposal(
  props: TelegramProposalProps & { readonly bot: ConnectorBotKey },
): ReactNode {
  const { blockId, bot } = props;
  const session = useChatTileSession();
  const chat = useChatById(bot.botChatId);
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    blockId,
  );
  function dismissProposal(): void {
    if (!hostCanDismiss || dismissMutation.isPending || session === null)
      return;
    dismissMutation.mutate(proposalDismissRequest(session, blockId));
  }
  const canEditProposals = useCanEditProposals();
  const row = useTelegramProposal({
    bot,
    canEdit: canEditProposals && session !== null,
    dismissRequest: dismissProposal,
  });
  const dismissDisabled =
    !hostCanDismiss || dismissMutation.isPending || row.busy;
  return (
    <ConnectorProposalCard
      blockId={blockId}
      catalogueId="telegram"
      readOnly={!row.canEdit}
      renderRequest={props.renderRequest}
      name={NAME}
      addedBot={displayTitle(chat?.title ?? "", "bot")}
      place={undefined}
      environmentLabel={undefined}
      standing={row.setup}
      waiting={row.setup !== null}
      workspace={row.name}
      connected={row.name !== null}
      dismissed={false}
      connectOffer={row.offer}
      showDismiss={row.canEdit}
      reconnect={false}
      connectDisabled={dismissMutation.isPending || row.busy}
      dismissDisabled={dismissDisabled}
      onConnect={row.add}
      onDismiss={() => {
        if (!dismissDisabled) dismissProposal();
      }}
    />
  );
}
