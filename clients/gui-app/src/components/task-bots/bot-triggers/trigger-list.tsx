import type { ReactNode } from "react";
import {
  connectorCatalogueIdForProvider,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import {
  TriggerRow,
  UnreadTriggerRow,
} from "@/components/task-bots/bot-triggers/trigger-row";
import { Button } from "@/components/ui/button";
import {
  serviceLabels,
  serviceOf,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  serviceDraftKey,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import type { ListedTrigger } from "@/hooks/bot-triggers/use-listed-triggers";
import type { TriggerChange } from "@/hooks/bot-triggers/use-trigger-changes";
import { useDisconnectedServices } from "@/hooks/bot-triggers/use-disconnected-services";
import { useMayChangeConnectors } from "@/hooks/environment/use-may-change-connectors";

/** The bot's triggers, those of every service in one list. */
export function TriggerList(props: {
  readonly bot: ConnectorBotKey;
  /** The bot's computer. */
  readonly hostId: string;
  readonly controller: BotTriggersController;
  readonly triggers: readonly ListedTrigger[];
  /** Whether the list is on the screen. */
  readonly shown: boolean;
  /** The server refuses this person every change, so nothing offers one. */
  readonly readOnly: boolean;
  /** Keeps out the reads of the names. */
  readonly readsHeld: boolean;
  /** Only removing still works once the bot's sandbox is gone. */
  readonly sandboxRemoved: boolean;
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  readonly stacked: boolean;
  readonly onChange: (
    binding: ConnectorBindingDetails,
    change: TriggerChange,
  ) => void;
  readonly onReconnect: (provider: ConnectorProviderId) => void;
  /** The row that had the focus is about to go. */
  readonly onFocusLost: () => void;
}): ReactNode {
  const { controller, triggers, sandboxRemoved } = props;
  const { services, accessEnded } = controller;
  const disabled = controller.saving || !controller.canEdit;
  const rows = triggers
    .map((item) => ({
      item,
      service: serviceOf(services, item.binding),
      unread: controller.unread(item.binding.provider),
    }))
    .filter(({ service, unread }) => service !== undefined || unread);
  const ended = controller.available.filter(
    (service) =>
      accessEnded(service) &&
      rows.some((row) => row.service === service && !row.item.removed),
  );
  const mayReconnect = useMayChangeConnectors(
    props.hostId,
    ended.length > 0 && !sandboxRemoved && !props.readOnly,
  );
  const disconnected = useDisconnectedServices(props.hostId, ended.length > 0);
  if (rows.length === 0) return null;
  return (
    <>
      {ended.map((service) => {
        const { provider } = service;
        const offered = connectorOffered(
          connectorCatalogueIdForProvider(provider) ?? provider,
        );
        if (!offered && !disconnected.lost.has(provider)) return null;
        const { serviceName } = serviceLabels(service);
        const byPerson = offered && disconnected.byPerson.has(provider);
        const action = byPerson ? "Connect" : "Reconnect";
        return (
          <div
            key={serviceDraftKey(service.provider, service.installKey ?? "")}
            className="flex min-w-0 items-center justify-between gap-2"
          >
            {byPerson ? (
              <p className="min-w-0 text-ui-sm text-muted-foreground">
                {`${serviceName} isn't connected`}
              </p>
            ) : (
              <FailedLine
                text={`${serviceName} access ended`}
                className={undefined}
              />
            )}
            {mayReconnect && !props.readOnly ? (
              <Button
                type="button"
                size="sm"
                className="shrink-0 pointer-coarse:min-h-11"
                aria-label={`${action} ${serviceName}`}
                disabled={disabled}
                onClick={() => props.onReconnect(service.provider)}
              >
                {action}
              </Button>
            ) : null}
          </div>
        );
      })}
      <ul
        aria-label="Event triggers"
        className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60"
      >
        {rows.map(({ item, service, unread }) =>
          service === undefined ? (
            <UnreadTriggerRow key={item.binding.id} item={item} />
          ) : (
            <TriggerRow
              key={item.binding.id}
              bot={props.bot}
              hostId={props.hostId}
              item={item}
              service={service}
              unread={unread}
              live={!sandboxRemoved && !unread && !accessEnded(service)}
              shown={props.shown}
              namesHeld={props.readsHeld}
              readOnly={props.readOnly}
              supportsPause={controller.supportsPause}
              projectOff={!unread && props.projectOff(item.binding)}
              disabled={disabled || unread}
              stacked={props.stacked}
              onChange={(change) => props.onChange(item.binding, change)}
              onEdit={() => controller.setEditing(item.binding.id)}
              onFocusLost={props.onFocusLost}
            />
          ),
        )}
      </ul>
    </>
  );
}
