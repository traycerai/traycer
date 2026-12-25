import type { ReactNode } from "react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { ConnectorStatus } from "./connector-list-row";
import type { BotService } from "./bot-service";

/** How many bots use a service, under its name in its row. */
export function ConnectorBotCount(props: {
  readonly service: BotService;
  readonly count: number;
}): ReactNode {
  return (
    <ConnectorStatus
      name={props.service.name}
      tone="plain"
      line={CONNECTOR_LIST_COPY.bots(props.count)}
    >
      {null}
    </ConnectorStatus>
  );
}
