import type { ReactNode } from "react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { ChannelService } from "./channel-row";
import { ServiceRow } from "./service-row";

export function UnreadServiceRow(props: {
  readonly provider: ChannelService;
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <ServiceRow
      provider={props.provider}
      status={{
        text: `Couldn't load ${connectorProviderLabel(props.provider)}.`,
        tone: "failed",
      }}
      menu={null}
    >
      <Button
        type="button"
        variant="outline"
        size={phone ? "touch" : "sm"}
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        Retry
        {props.fetching ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </ServiceRow>
  );
}
