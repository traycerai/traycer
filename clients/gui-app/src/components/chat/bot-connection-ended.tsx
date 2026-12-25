import type { ReactNode } from "react";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";

/** The bot's own word that a service ended its access, with the way back. */
export function BotConnectionEnded(props: {
  /** This occurrence: a later one has a card of its own. */
  readonly id: string;
  readonly service: string;
  /** When the access ended, in epoch milliseconds. */
  readonly at: number;
}): ReactNode {
  const { id, service, at } = props;
  const name = connectorHeaderLabel(connectorProviderLabel(service));
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2.5 pt-1 text-foreground">
      <p className="m-0 wrap-anywhere">
        I can’t see new incidents until someone reconnects {name}.
      </p>
      <ConnectorProposalLive
        blockId={id}
        catalogueId={service}
        ended={{ reason: "access_ended", at, byName: null }}
        dismissed={false}
        environmentResolver={undefined}
        connect={undefined}
        dismiss={undefined}
      />
    </div>
  );
}
