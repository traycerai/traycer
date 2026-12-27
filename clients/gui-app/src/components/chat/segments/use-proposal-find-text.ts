import { use, useEffect } from "react";
import { QueryClientContext, matchQuery } from "@tanstack/react-query";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  findWebhookOfCard,
  type ConnectorWebhook,
} from "@traycer/protocol/environment/connector-webhooks";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { ToolSegment } from "@/stores/composer/chat-store";
import {
  editedTriggerText,
  proposalFindText,
  triggerFindText,
} from "./proposal-card-text";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "./trigger-proposal-context";
import { triggerProposalView } from "./trigger-proposal-policy";

export type ReadProposalFindText = (
  segment: Pick<
    ToolSegment,
    | "id"
    | "connectorProposal"
    | "deferredTriggerProposal"
    | "triggerProposal"
    | "webhook"
  >,
  isBotConversation: boolean,
) => string | null;

/** Read the same lists as the cards at search time, without starting a read. */
export function useProposalFindText(
  onChange: () => void,
): ReadProposalFindText {
  const session = use(TriggerProposalContext);
  const canEdit = useCanEditProposals();
  const viewer = useBotConnectorViewer();
  const queries = use(QueryClientContext);
  const bot = session?.threadBot?.key ?? session?.bot;
  // A save changes the words in a mounted card without changing the transcript.
  useEffect(() => {
    if (!bot || !canEdit || !viewer.ready || !queries) return;
    const bindings = botConnectorQueryKeys.bindings(viewer, bot);
    const descriptors = botConnectorQueryKeys.descriptors(viewer, bot);
    return queries.getQueryCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        (event.action.type !== "success" && event.action.type !== "error")
      )
        return;
      const { query } = event;
      if (
        (!matchQuery({ queryKey: bindings, exact: true }, query) &&
          matchQuery({ queryKey: bindings }, query)) ||
        matchQuery({ queryKey: descriptors, exact: true }, query)
      )
        onChange();
    });
  }, [bot, canEdit, viewer, queries, onChange]);

  const webhookWords = (bindingId: string) => {
    if (bot === undefined) return null;
    const webhooks = queries?.getQueryData<ReadonlyArray<ConnectorWebhook>>(
      botConnectorQueryKeys.webhooks(viewer, bot),
    );
    return webhooks === undefined
      ? null
      : (findWebhookOfCard(webhooks, bindingId) ?? null);
  };
  return (segment, isBotConversation) => {
    const original = () =>
      proposalFindText(segment, isBotConversation, webhookWords);
    const proposal = segment.triggerProposal;
    if (!proposal || proposal.dismissed || !bot || !canEdit || !viewer.ready)
      return original();

    const read = queries?.getQueryState<BotBindingsList>(
      botConnectorQueryKeys.proposal(viewer, bot, segment.id),
    );
    const list = read?.status === "success" ? read.data : undefined;
    if (!list) return original();
    const descriptors = queries?.getQueryState<ConnectorTriggerDescriptors>(
      botConnectorQueryKeys.descriptors(viewer, bot),
    );
    const view = triggerProposalView({
      blockId: segment.id,
      proposal,
      list,
      descriptors:
        descriptors?.status === "success" ? descriptors.data : undefined,
      confirmed: null,
      duplicateId: null,
    });

    return triggerFindText(
      proposal,
      editedTriggerText(proposal, view, descriptors?.data),
    );
  };
}
