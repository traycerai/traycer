import type { ReactNode } from "react";
import { SlackMark } from "@/components/icons/slack-mark";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

/** A provider mark for a conversation without implying a person authored it. */
export function ExternalProviderMark(props: {
  readonly provider: string;
}): ReactNode {
  const name = connectorProviderLabel(props.provider);
  return (
    <span
      role="img"
      aria-label={name}
      className="flex size-4 shrink-0 items-center justify-center text-ui-xs font-semibold text-muted-foreground"
    >
      {props.provider === "slack" ? (
        <SlackMark className="size-3.5" />
      ) : (
        name.slice(0, 1)
      )}
    </span>
  );
}
