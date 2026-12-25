import type { ReactNode } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { BotServicePicker } from "./bot-service-picker";
import type { BotService } from "./bot-service";
import { ConnectorBotCount } from "./connector-bot-count";
import {
  ConnectorMenuButton,
  ConnectorRowHead,
  ConnectorTileButton,
} from "./connector-list-row";

interface BotServicePicking {
  /** Whether the bots it can be added to are open. */
  readonly picking: boolean;
  readonly onPicking: (picking: boolean) => void;
  /** Something else holds the list's actions for now. */
  readonly held: boolean;
}

/** A service that no bot uses yet. Pressing it picks the bot. */
export function BotServiceTile(
  props: BotServicePicking & {
    readonly service: BotService;
    readonly canEdit: boolean;
  },
): ReactNode {
  const { service, canEdit, held } = props;
  const open = props.picking && canEdit;
  return (
    <li data-connector={service.id} className="min-w-0">
      <BotServicePicker
        service={service}
        heading="task"
        align="start"
        open={open}
        onOpenChange={props.onPicking}
        disabled={held || !canEdit}
      >
        <ConnectorTileButton
          connector={service.id}
          name={service.name}
          disabled={!canEdit}
          aria-disabled={held || undefined}
        />
      </BotServicePicker>
    </li>
  );
}

/** A service that bots use, with the way to add it to another. */
export function BotServiceRow(
  props: BotServicePicking & {
    readonly service: BotService;
    readonly bots: readonly ConnectorUsageBot[];
    readonly canEdit: boolean;
  },
): ReactNode {
  const { service, held } = props;
  return (
    <ConnectorRowHead
      name={service.name}
      catalogueId={service.id}
      wraps={false}
      status={<ConnectorBotCount service={service} count={props.bots.length} />}
      actions={
        props.canEdit ? (
          <BotServicePicker
            service={service}
            heading="service"
            align="end"
            open={props.picking}
            onOpenChange={props.onPicking}
            disabled={held}
          >
            <ConnectorMenuButton
              name={service.name}
              pending={false}
              inert={held}
            />
          </BotServicePicker>
        ) : null
      }
    />
  );
}
