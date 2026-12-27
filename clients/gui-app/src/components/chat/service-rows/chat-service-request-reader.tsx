import type { ReactNode } from "react";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { UnreadServiceRow } from "@/components/task-bots/bot-channels/unread-service-row";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { CopyRequestButton } from "@/components/task-bots/bot-channels/copy-request-button";
import { ServiceStatusLine } from "@/components/task-bots/bot-channels/service-row";
import { whomToAsk } from "@/components/task-bots/bot-channels/slack-row-model";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { ServiceRequestReaderProps } from "./service-row-view";

/**
 * Who can connect a chat service, and the request to copy, for somebody who
 * can't change the bot. Nothing where the server names nobody.
 */
export function ChatServiceRequestReader({
  bot,
  provider,
  children,
}: ServiceRequestReaderProps & {
  readonly provider: "slack" | "teams";
}): ReactNode {
  const phone = useBotEditorSheet();
  const query = useBotChatServicesQuery(bot, true);
  if (query.isError || serviceUnread(query.data, provider))
    return children(
      <UnreadServiceRow
        provider={provider}
        fetching={query.isFetching}
        onRetry={() => void query.refetch()}
      />,
    );
  const service = query.data?.services.find(
    (entry) => entry.provider === provider,
  );
  const line =
    service === undefined || service.whoCanConnect === null
      ? null
      : whomToAsk(service, connectorProviderLabel(provider));
  return children(
    service === undefined || line === null ? null : (
      <>
        <ServiceStatusLine
          id={undefined}
          status={{ text: line, tone: "plain" }}
          className="flex-auto"
        />
        {service.requestText === null ? null : (
          <CopyRequestButton
            text={service.requestText}
            next
            size={phone ? "touch" : "sm"}
          />
        )}
      </>
    ),
  );
}
