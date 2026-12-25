import { QueryClientContext } from "@tanstack/react-query";
import { use } from "react";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { ProposedEventLabelReader } from "./proposal-card-text";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "./trigger-proposal-context";
import { proposedEventLabel } from "./trigger-proposal-policy";

/**
 * Reads the event of a trigger's card as the card shows it, from what the
 * window holds at the call. Only a card the person can act on asks for the
 * provider's words (`TriggerProposalLive`).
 */
export function useProposedEventLabels(): ProposedEventLabelReader {
  const queryClient = use(QueryClientContext);
  const session = use(TriggerProposalContext);
  const canEdit = useCanEditProposals();
  const viewer = useBotConnectorViewer();
  return (proposal) => {
    const isLive = canEdit && !("state" in proposal) && !proposal.dismissed;
    return proposedEventLabel(
      proposal,
      isLive && session !== null
        ? queryClient?.getQueryData<ConnectorTriggerDescriptors>(
            botConnectorQueryKeys.descriptors(viewer, session.bot),
          )
        : undefined,
    );
  };
}
