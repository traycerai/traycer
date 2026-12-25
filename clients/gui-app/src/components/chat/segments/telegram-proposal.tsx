import { use, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { useTelegramProposal } from "@/components/task-bots/bot-channels/use-telegram-proposal";
import { displayTitle } from "@/lib/display-title";
import { useChatById } from "@/lib/epic-selectors";
import {
  ConnectorProposalCard,
  DismissedConnectorProposal,
} from "./connector-proposal-card";
import type { RenderProposalRequest } from "./request-shell";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "./trigger-proposal-context";
import {
  proposalDismissRequest,
  useProposalDismiss,
} from "./use-connector-proposal-dismiss";

const NAME = connectorProviderLabel("telegram");
const noPress = (): void => undefined;

interface TelegramProposalProps {
  readonly blockId: string;
  readonly dismissed: boolean;
  readonly renderRequest: RenderProposalRequest | undefined;
}

/** A bot asks to be added to Telegram, in its own chat. */
export function TelegramProposal(props: TelegramProposalProps): ReactNode {
  const proposals = use(TriggerProposalContext);
  if (props.dismissed)
    return (
      <DismissedConnectorProposal
        blockId={props.blockId}
        name={NAME}
        renderRequest={props.renderRequest}
      />
    );
  // A copy of the chat has no bot to add, only what it asked for.
  if (proposals === null)
    return (
      <ConnectorProposalCard
        blockId={props.blockId}
        readOnly
        renderRequest={props.renderRequest}
        name={NAME}
        addedBot={undefined}
        environmentLabel={undefined}
        returnControls={null}
        waiting={false}
        workspace={null}
        connected={false}
        dismissed={false}
        showConnect={false}
        reconnect={false}
        connectDisabled
        dismissDisabled
        onConnect={noPress}
        onDismiss={noPress}
      />
    );
  return <OpenTelegramProposal {...props} bot={proposals.bot} />;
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
  const dismissDisabled = !hostCanDismiss || dismissMutation.isPending;
  function dismissRequest(): void {
    if (dismissDisabled || session === null) return;
    dismissMutation.mutate(proposalDismissRequest(session, blockId));
  }
  const canEditProposals = useCanEditProposals();
  const row = useTelegramProposal({
    bot,
    canEdit: canEditProposals && session !== null,
    dismissRequest,
  });
  return (
    <ConnectorProposalCard
      blockId={blockId}
      readOnly={!row.canEdit}
      renderRequest={props.renderRequest}
      name={NAME}
      addedBot={displayTitle(chat?.title ?? "", "bot")}
      environmentLabel={undefined}
      returnControls={row.setup}
      waiting={row.setup !== null}
      workspace={row.name}
      connected={row.name !== null}
      dismissed={false}
      showConnect={!row.unread}
      reconnect={false}
      connectDisabled={dismissMutation.isPending}
      dismissDisabled={dismissDisabled}
      onConnect={row.add}
      onDismiss={dismissRequest}
    />
  );
}
