import { use } from "react";
import { useStore } from "zustand";
import {
  connectorCatalogueName,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import type { DeferredTriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type {
  WaitingTriggers,
  WaitingTriggerStatus,
} from "@/stores/chats/waiting-triggers";
import type { RenderProposalRequest } from "./request-shell";
import { TriggerProposalCard, DeclineProposal } from "./trigger-proposal-card";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "./trigger-proposal-context";
import {
  proposedEventLabel,
  SCOPE_UNAVAILABLE,
} from "./trigger-proposal-policy";

interface Props {
  readonly blockId: string;
  readonly proposal: DeferredTriggerProposalStamp;
  readonly renderRequest?: RenderProposalRequest | undefined;
}

export function DeferredTriggerProposal(props: Props) {
  const session = use(TriggerProposalContext);
  const canEdit = useCanEditProposals();
  const waiting = session?.waitingTriggers;
  if (
    !canEdit ||
    !session?.canEdit ||
    !waiting ||
    props.proposal.state === "dismissed"
  ) {
    return <Card {...props} editor={null} />;
  }
  return <LiveCard {...props} waiting={waiting} />;
}

function LiveCard(props: Props & { readonly waiting: WaitingTriggers }) {
  const { waiting, blockId } = props;
  const active = useStore(waiting.view, (state) => state.active);
  const status = useStore(waiting.view, (state) => state.statuses.get(blockId));
  const dismissal = useStore(waiting.view, (state) =>
    state.dismissals.get(blockId),
  );
  return (
    <Card
      {...props}
      editor={{
        status,
        busy: typeof dismissal === "string" || !active,
        dismissFailed: dismissal === null,
        decline: () => waiting.dismiss(blockId),
      }}
    />
  );
}

interface Editor {
  readonly status: WaitingTriggerStatus | undefined;
  readonly busy: boolean;
  readonly dismissFailed: boolean;
  readonly decline: () => void;
}

function statusLine(
  proposal: DeferredTriggerProposalStamp,
  editor: Editor | null,
) {
  if (editor?.dismissFailed) return "Couldn’t dismiss";
  switch (proposal.state) {
    case "disconnected": {
      if (!connectorOffered(proposal.catalogueId)) return "Not connected";
      const name = connectorCatalogueName(proposal.catalogueId);
      return name === null
        ? "Disconnected. Reconnect it in Connectors."
        : `${name} is disconnected. Reconnect it in Connectors.`;
    }
    case "unavailable":
      return SCOPE_UNAVAILABLE;
    case "dismissed":
      return null;
    case "waiting":
      if (editor?.status === "checking") return "Checking…";
      if (editor?.status === "failed")
        return "Couldn't check this trigger. Reopen the chat to try again.";
      return "Waiting for someone who can approve.";
  }
}

function Card({
  blockId,
  proposal,
  renderRequest,
  editor,
}: Props & { readonly editor: Editor | null }) {
  return (
    <TriggerProposalCard
      blockId={blockId}
      proposal={proposal}
      renderRequest={renderRequest}
      eventLabel={proposedEventLabel(proposal, undefined)}
      disconnected={false}
      status={statusLine(proposal, editor)}
      actions={
        editor === null ? null : (
          <DeclineProposal
            focused={renderRequest !== undefined}
            canPress={!editor.busy}
            decline={editor.decline}
          />
        )
      }
    />
  );
}
