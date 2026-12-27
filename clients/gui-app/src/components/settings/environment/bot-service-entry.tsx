import type { ReactNode } from "react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { BotServicePicker } from "./bot-service-picker";
import type { BotService } from "./bot-service";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import type { ConnectorUse } from "./connector-list-model";
import {
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  ConnectorTileButton,
} from "./connector-list-row";
import { useRowPanel } from "./use-row-panel";

interface BotServicePicking {
  readonly environmentId: string | null;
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
    <li
      data-connector={service.id}
      data-settings-anchor={connectorAnchor(service.id)}
      className="min-w-0"
    >
      <BotServicePicker
        service={service}
        environmentId={props.environmentId}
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
    readonly usedBy: ConnectorUse;
    readonly canEdit: boolean;
  },
): ReactNode {
  const { service, usedBy, held } = props;
  const [open, setOpen] = useRowPanel(usedBy);
  return (
    <>
      <ConnectorRowHead
        name={service.name}
        catalogueId={service.id}
        wraps={false}
        status={
          <ConnectorStatus
            name={service.name}
            tone="done"
            line={COPY.connected(null)}
          >
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            <ConnectorBotsButton
              usedBy={usedBy}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {props.canEdit ? (
              <BotServicePicker
                service={service}
                environmentId={props.environmentId}
                open={props.picking}
                onOpenChange={props.onPicking}
                disabled={held}
              >
                <Button
                  data-connector-add=""
                  type="button"
                  variant="outline"
                  aria-disabled={held || undefined}
                  className="aria-disabled:opacity-50"
                >
                  {COPY.addBot}
                </Button>
              </BotServicePicker>
            ) : null}
          </>
        }
      />
      {open === "bots" ? (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={usedBy}
            catalogueId={service.id}
            canEdit={false}
            adding={null}
          />
        </ConnectorRowPanel>
      ) : null}
    </>
  );
}
