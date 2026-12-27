import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { ServiceTitle } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  serviceLabels,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { triggerServiceForm } from "@/hooks/bot-triggers/trigger-form-services";
import type { PickedTriggerService } from "@/hooks/bot-triggers/use-bot-triggers";

/** The services "Add by hand" can open, one row per account. */
export function TriggerServiceList(props: {
  /** Rows before the services' own. */
  readonly first: ReactNode;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly disabled: boolean;
  readonly onPick: (picked: PickedTriggerService) => void;
  /** For a service whose Add makes the trigger; settles once it is made. */
  readonly onAdd: (picked: PickedTriggerService) => Promise<void>;
  readonly onConnect: (provider: ConnectorProviderId) => void;
}) {
  return (
    <TriggerChoices>
      {props.first}
      {props.services.map((service) => (
        <li key={`${service.provider}:${service.installKey ?? ""}`}>
          <ServiceRow {...props} service={service} />
        </li>
      ))}
    </TriggerChoices>
  );
}

export function TriggerChoices({ children }: { readonly children: ReactNode }) {
  return (
    <ul
      aria-label="Services"
      className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60"
    >
      {children}
    </ul>
  );
}

function ServiceRow(props: {
  readonly service: BotTriggerServiceAdvertisement;
  readonly disabled: boolean;
  readonly onPick: (picked: PickedTriggerService) => void;
  readonly onAdd: (picked: PickedTriggerService) => Promise<void>;
  readonly onConnect: (provider: ConnectorProviderId) => void;
}) {
  const { disabled, service } = props;
  const { provider, installKey, connected } = service;
  const labels = serviceLabels(service);
  const title = (
    <>
      <TriggerServiceMark provider={provider} />
      <ServiceTitle provider={labels.provider} account={labels.account} />
    </>
  );
  if (!connected)
    return (
      <div className="flex min-w-0 items-center gap-3 p-3">
        {title}
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="ml-auto pointer-coarse:min-h-11"
          aria-label={`Connect ${labels.serviceName}`}
          disabled={disabled}
          onClick={() => props.onConnect(provider)}
        >
          Connect
        </Button>
      </div>
    );
  if (triggerServiceForm(provider).addsAtOnce === true)
    return (
      <div className="flex min-w-0 items-center gap-3 p-3">
        {title}
        <AddButton
          label={`Add ${labels.serviceName}`}
          disabled={disabled}
          onAdd={() => props.onAdd({ provider, installKey })}
        />
      </div>
    );
  return (
    <TriggerChoice
      name={labels.serviceName}
      disabled={disabled}
      onPress={() => props.onPick({ provider, installKey })}
    >
      {title}
    </TriggerChoice>
  );
}

export function TriggerChoice(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="flex w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={props.name}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
      <ChevronRight
        aria-hidden
        className="ml-auto size-4 shrink-0 text-muted-foreground"
      />
    </button>
  );
}

function AddButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onAdd: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const add = async (): Promise<void> => {
    setAdding(true);
    await props.onAdd();
    setAdding(false);
  };
  return (
    <Button
      type="button"
      size="xs"
      variant="default"
      className="ml-auto pointer-coarse:min-h-11"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => void add()}
    >
      Add
      {adding ? (
        <AgentSpinningDots
          className="ml-1"
          testId="bot-trigger-adding"
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}
