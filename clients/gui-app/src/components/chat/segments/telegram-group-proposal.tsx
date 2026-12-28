import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { ChannelTitle } from "@/components/task-bots/bot-channels/channel-row";
import {
  TelegramPanel,
  TelegramScan,
} from "@/components/task-bots/bot-channels/telegram-code-panel";
import {
  useBotTelegram,
  type TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramInstalledQuery } from "@/hooks/bot-connectors/use-telegram-installed-query";
import { useHeldTranscriptRow } from "@/hooks/chats/use-held-transcript-row";
import { displayTitle } from "@/lib/display-title";
import { useChatById } from "@/lib/epic-selectors";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import { offerAfterRead } from "./answer-offer";
import { ConnectorProposalCard } from "./connector-proposal-card";
import type { RenderProposalRequest } from "./request-shell";
import { useCanEditProposals } from "./trigger-proposal-context";
import {
  proposalDismissRequest,
  useProposalDismiss,
} from "./use-proposal-dismiss";

function groupLinkOf(standing: TelegramStanding | null): string | null {
  return standing?.kind === "connected" && standing.enabled
    ? `https://t.me/${standing.username}?startgroup=true`
    : null;
}

const CHOOSE_GROUP = (
  <>
    Choose the group
    <ArrowUpRight aria-hidden />
  </>
);

/**
 * A bot that is in Telegram asks to be added to a group there. Telegram lets
 * only a person do that, and opens on their list of groups.
 */
export function TelegramGroupProposal(props: {
  readonly blockId: string;
  readonly bot: ConnectorBotKey;
  readonly place: NonNullable<ConnectorProposalStamp["place"]>;
  readonly renderRequest: RenderProposalRequest | undefined;
}): ReactNode {
  const { blockId, bot, place } = props;
  const session = useChatTileSession();
  const chat = useChatById(bot.botChatId);
  const mayEdit = useCanEditProposals() && session !== null;
  const telegram = useBotTelegram({
    bot,
    offered: mayEdit && place.state === "asked",
    canEdit: mayEdit,
    listedLook: undefined,
  });
  const canEdit = telegram.standing === null ? mayEdit : telegram.canEdit;
  const url = groupLinkOf(telegram.standing);
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    blockId,
  );
  const openLink = useOpenLink();
  const installed = useTelegramInstalledQuery();
  /** The button whose link is on screen, for a phone to scan. */
  const [scan, setScan] = useState<HTMLButtonElement | null>(null);
  const panelOpen =
    scan !== null && canEdit && place.state === "asked" && url !== null;
  if (scan !== null && !panelOpen) setScan(null);
  useHeldTranscriptRow(panelOpen ? scan : null);
  return (
    <>
      <ConnectorProposalCard
        blockId={blockId}
        catalogueId="telegram"
        readOnly={!canEdit}
        renderRequest={props.renderRequest}
        name={place.name}
        addedBot={displayTitle(chat?.title ?? "", "bot")}
        place={{ service: "Telegram", press: CHOOSE_GROUP }}
        environmentLabel={undefined}
        standing={null}
        waiting={false}
        workspace={null}
        connected={place.state === "added"}
        dismissed={false}
        connectOffer={offerAfterRead(url !== null, telegram.reading)}
        showDismiss={canEdit}
        reconnect={false}
        connectDisabled={dismissMutation.isPending}
        dismissDisabled={!hostCanDismiss || dismissMutation.isPending}
        onConnect={(button) => {
          if (url === null) return;
          if (isMobileApp() || installed.data === true)
            void openLink(url, "auth", null);
          else setScan(button);
        }}
        onDismiss={() => {
          if (session === null) return;
          dismissMutation.mutate(proposalDismissRequest(session, blockId));
        }}
      />
      {panelOpen ? (
        <TelegramPanel
          anchor={scan}
          title={<ChannelTitle provider="telegram" />}
          onClose={() => setScan(null)}
        >
          <TelegramScan title="Continue in Telegram" url={url} kind="auth">
            {null}
          </TelegramScan>
        </TelegramPanel>
      ) : null}
    </>
  );
}
