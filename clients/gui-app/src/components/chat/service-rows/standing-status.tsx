import type { ReactNode } from "react";
import {
  ServiceStatusLine,
  type ServiceRowStatus,
} from "@/components/task-bots/bot-channels/service-row";
import { cn } from "@/lib/utils";
import type { ServiceRowProps } from "./service-row-view";

/** How a service stands with the bot, on a card or on a line of its chat. */
export function StandingStatus(props: {
  readonly status: ServiceRowStatus;
  readonly look: ServiceRowProps["look"];
}): ReactNode {
  const { status } = props;
  const line = props.look === "line";
  return (
    <ServiceStatusLine
      id={undefined}
      status={status}
      className={cn(
        "flex-auto",
        line && "text-ui-sm",
        line && status.tone === "plain" && "text-foreground",
      )}
    />
  );
}
