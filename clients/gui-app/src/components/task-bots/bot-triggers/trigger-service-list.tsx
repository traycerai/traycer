import { ChevronRight } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ServiceTitle } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { Button } from "@/components/ui/button";
import {
  serviceLabels,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import type { PickedTriggerService } from "@/hooks/bot-triggers/use-bot-triggers";

/** The services "Add by hand" can open, one row per account. */
export function TriggerServiceList(props: {
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly disabled: boolean;
  readonly onPick: (picked: PickedTriggerService) => void;
  readonly onConnect: (provider: ConnectorProviderId) => void;
}) {
  return (
    <ul
      aria-label="Services"
      className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60"
    >
      {props.services
        .filter((service) => service.provider !== "webhook")
        .map((service) => {
          const { provider, installKey } = service;
          const labels = serviceLabels(service);
          const title = (
            <>
              <span aria-hidden className="contents">
                <ConnectorMarkImage
                  id={connectorCatalogueIdForProvider(provider) ?? provider}
                  className="size-4 shrink-0"
                  fallback={<ExternalProviderMark provider={provider} />}
                />
              </span>
              <ServiceTitle
                provider={labels.provider}
                account={labels.account}
              />
            </>
          );
          return (
            <li key={`${provider}:${installKey ?? ""}`}>
              {service.connected ? (
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={labels.serviceName}
                  disabled={props.disabled}
                  onClick={() => props.onPick({ provider, installKey })}
                >
                  {title}
                  <ChevronRight
                    aria-hidden
                    className="ml-auto size-4 shrink-0 text-muted-foreground"
                  />
                </button>
              ) : (
                <div className="flex min-w-0 items-center gap-3 p-3">
                  {title}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="ml-auto"
                    aria-label={`Connect ${labels.serviceName}`}
                    disabled={props.disabled}
                    onClick={() => props.onConnect(provider)}
                  >
                    Connect
                  </Button>
                </div>
              )}
            </li>
          );
        })}
    </ul>
  );
}
