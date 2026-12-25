import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import {
  CONNECTOR_LIST_COPY,
  connectRequestMessage,
} from "@traycer/protocol/environment/connector-list";
import { CopyMessageButton } from "@/components/settings/environment/connector-attempt";
import { ServiceCardActions } from "./service-card";

/** For a person who may not change connectors here: what to ask someone else. */
export function ConnectorProposalViewer(props: {
  readonly name: string;
  readonly environmentLabel: string;
}): ReactNode {
  const { name, environmentLabel } = props;
  const message = connectRequestMessage(name, environmentLabel);
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-find-skip="">
      <span className="flex min-w-0 items-start gap-1.5 text-ui-xs wrap-anywhere text-muted-foreground">
        <CircleAlert
          aria-hidden
          className="mt-px size-3.5 shrink-0 text-warning-foreground"
        />
        You can&apos;t change connectors in {environmentLabel}
      </span>
      <p className="m-0 rounded-lg border border-input px-3.5 py-3 wrap-anywhere">
        {message}
      </p>
      <ServiceCardActions>
        <CopyMessageButton
          look="card"
          message={message}
          shown
          label={CONNECTOR_LIST_COPY.copyMessage}
          describedBy={undefined}
        />
      </ServiceCardActions>
    </div>
  );
}
