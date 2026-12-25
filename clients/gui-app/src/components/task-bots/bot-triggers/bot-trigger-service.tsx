import { useLayoutEffect, type Ref } from "react";
import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBotKey,
  ConnectorBindingDetails,
} from "@traycer/protocol/environment/connector-bot-settings";
import { BotWebhookEndpoint } from "@/components/task-bots/bot-triggers/bot-webhook-endpoint";
import { TriggerForm } from "@/components/task-bots/bot-triggers/trigger-form";
import { Button } from "@/components/ui/button";
import {
  ALL_SCOPE,
  installReady,
  keptMentions,
  linksToConnectors,
  removalOf,
  serviceLabels,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  allPlacesLabel,
  placeKind,
  triggerServiceForm,
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { usePagerDutyPriorities } from "@/hooks/bot-triggers/use-pagerduty-priorities";
import type { TriggerChange } from "@/hooks/bot-triggers/use-trigger-changes";
import { useNamedService } from "@/hooks/bot-triggers/use-named-service";
import {
  serviceDraftKey,
  type BotTriggersController,
  type AddingTrigger,
  type NewTriggerDraft,
  type OpenTriggerForm,
} from "@/hooks/bot-triggers/use-bot-triggers";

function useTriggerDraftScopeEffects(args: {
  readonly installKey: string | null;
  readonly provider: string;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  /** A person picks among the places by name, so the list has to be read. */
  readonly severalPlaces: boolean;
  readonly draftScopeKey: string | null;
  readonly controller: BotTriggersController;
}): void {
  const { installKey, provider, scope, places, draftScopeKey } = args;
  const { setProviderClosed, setScopeUnavailable, setNewScopeKey } =
    args.controller;
  const optionsClosed = scope.status === "not_connected";
  const complete = scope.status === "ready" && !scope.hasMore;
  const blocked =
    draftScopeKey !== null &&
    ((complete && places.length === 0) ||
      (args.severalPlaces && scope.status !== "ready") ||
      (draftScopeKey !== ALL_SCOPE && scope.status === "unavailable"));
  const onlyPlace =
    draftScopeKey === null && complete && places.length === 1
      ? places[0].key
      : null;
  useLayoutEffect(() => {
    if (installKey === null) return;
    const key = serviceDraftKey(provider, installKey);
    setProviderClosed(key, optionsClosed);
    setScopeUnavailable(key, blocked);
    return () => {
      setProviderClosed(key, false);
      setScopeUnavailable(key, false);
    };
  }, [
    blocked,
    installKey,
    optionsClosed,
    provider,
    setProviderClosed,
    setScopeUnavailable,
  ]);
  useLayoutEffect(() => {
    if (installKey === null || onlyPlace === null) return;
    setNewScopeKey(serviceDraftKey(provider, installKey), onlyPlace);
  });
}

export function BotTriggerService(props: {
  readonly service: BotTriggerServiceAdvertisement;
  /** The bot's computer. */
  readonly hostId: string;
  readonly bot: ConnectorBotKey;
  readonly controller: BotTriggersController;
  /** Only removing still works once the bot's sandbox is gone. */
  readonly sandboxRemoved: boolean;
  /** The services to add by hand stand in for the list. */
  readonly choosing: boolean;
  readonly listKey: string;
  readonly formRef: Ref<HTMLDivElement>;
  readonly onChange: (
    binding: ConnectorBindingDetails,
    change: TriggerChange,
  ) => void;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { service, controller, sandboxRemoved } = props;
  const { draftKey, scope, places } = useTriggerServiceScope(
    props.bot,
    service,
    controller,
  );
  const { form } = controller;
  if (form !== null && form.serviceKey === draftKey)
    return (
      <OpenForm
        // A trigger opened in place of another starts afresh.
        key={form.kind === "edit" ? form.binding.id : "new"}
        form={form}
        service={service}
        hostId={props.hostId}
        bot={props.bot}
        controller={controller}
        scope={scope}
        places={places}
        listKey={props.listKey}
        rootRef={props.formRef}
        onChange={props.onChange}
      />
    );
  const { provider, account, serviceName } = serviceLabels(service);
  const webhook =
    service.provider === "webhook" &&
    !(sandboxRemoved && service.installKey === null);
  const picked = !sandboxRemoved && isPicked(controller.adding, service);
  if (!picked && !webhook) return null;
  return (
    <div
      role="group"
      aria-label={serviceName}
      hidden={form !== null || props.choosing}
      className="flex flex-col gap-3"
      data-testid={`bot-trigger-service-${service.provider}`}
    >
      <div className="flex items-center justify-between gap-2">
        <ServiceTitle provider={provider} account={account} />
        {picked &&
        linksToConnectors(service.provider) &&
        controller.accessEnded(service) ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={`Connect ${serviceName}`}
            data-testid={`bot-trigger-connectors-${service.provider}`}
            disabled={!controller.canEdit || controller.saving}
            onClick={() => props.onConnectors(service.provider)}
          >
            Connect
          </Button>
        ) : null}
      </div>
      {webhook ? (
        <BotWebhookEndpoint
          bot={props.bot}
          canEdit={controller.canEdit}
          canCreate={!sandboxRemoved}
          pending={controller.webhookPending}
          setAwaitingDisplay={controller.setWebhookAwaitingDisplay}
          installKey={service.installKey}
        />
      ) : null}
    </div>
  );
}

function OpenForm(props: {
  readonly form: OpenTriggerForm;
  readonly service: BotTriggerServiceAdvertisement;
  readonly hostId: string;
  readonly bot: ConnectorBotKey;
  readonly controller: BotTriggersController;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly listKey: string;
  readonly rootRef: Ref<HTMLDivElement>;
  readonly onChange: (
    binding: ConnectorBindingDetails,
    change: TriggerChange,
  ) => void;
}) {
  const { bot, controller, form, hostId, onChange, service, ...fields } = props;
  const named = useNamedService(hostId, service);
  const { provider, descriptor } = service;
  const priorities = usePagerDutyPriorities(
    { bot, provider, installKey: service.installKey ?? "" },
    installReady(service),
  );
  const rest = { ...fields, priorities };
  const { serviceName } = serviceLabels(service);
  if (form.kind === "new") {
    const { draft, serviceKey } = form;
    return (
      <TriggerForm
        {...rest}
        label={`New ${serviceName} trigger`}
        service={named}
        source={{ bot, provider, installKey: draft.installKey }}
        value={draft}
        placeFixed={false}
        idPrefix={`new-${provider}`}
        controller={controller}
        saved={[]}
        onRemove={null}
        onScopeKey={(key) => controller.setNewScopeKey(serviceKey, key)}
        onEverywhere={(next) => {
          controller.setNewScopeKey(serviceKey, ALL_SCOPE);
          controller.setNewTriggers(serviceKey, next);
        }}
        onTriggers={(next) => controller.setNewTriggers(serviceKey, next)}
        onClose={() => controller.setAdding(null)}
      />
    );
  }
  const { binding, draft } = form;
  const removal = removalOf(binding, descriptor);
  return (
    <TriggerForm
      {...rest}
      label={`Edit ${serviceName} trigger`}
      service={named}
      source={{ bot, provider, installKey: binding.installKey }}
      value={draft}
      placeFixed={keptMentions(descriptor, binding) !== null}
      idPrefix={binding.id}
      controller={controller}
      saved={binding.triggers}
      onRemove={
        removal === null
          ? null
          : () => {
              controller.setEditing(null);
              onChange(binding, {
                op: "remove",
                bindingId: binding.id,
                keep: removal.keep,
              });
            }
      }
      onScopeKey={(scopeKey) => controller.setExisting({ ...draft, scopeKey })}
      onEverywhere={(triggers) =>
        controller.setExisting({ ...draft, scopeKey: ALL_SCOPE, triggers })
      }
      onTriggers={(triggers) => controller.setExisting({ ...draft, triggers })}
      onClose={() => controller.setEditing(null)}
    />
  );
}

export function ServiceTitle(props: {
  readonly provider: string;
  readonly account: string;
}) {
  const { provider, account } = props;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
        {provider}
      </span>
      {account === "" ? null : (
        <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
          {account}
        </span>
      )}
    </span>
  );
}

function draftOf(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  key: string,
): NewTriggerDraft | null {
  if (!Object.hasOwn(drafts, key)) return null;
  return drafts[key];
}

/**
 * The places a trigger can watch, "All" first where the service offers it.
 * A service that has none to list has nothing for "All" to cover.
 */
function placesOf(
  descriptor: ConnectorBindingSchema,
  scope: BotTriggerScopeOptions,
): readonly BotTriggerScopeOption[] {
  const { options } = scope;
  if (
    !descriptor.scopeKinds.includes(ALL_SCOPE) ||
    (scope.status === "ready" && options.length === 0 && !scope.hasMore)
  )
    return options;
  const all = options.find((option) => option.key === ALL_SCOPE) ?? {
    key: ALL_SCOPE,
    label: allPlacesLabel(descriptor),
  };
  return [all, ...options.filter((option) => option.key !== ALL_SCOPE)];
}

/** A service that lost its install stays open, so its Connect does too. */
function isPicked(
  adding: AddingTrigger,
  service: BotTriggerServiceAdvertisement,
): boolean {
  return (
    adding !== null &&
    adding !== "choose" &&
    adding.provider === service.provider &&
    (adding.installKey === null ||
      service.installKey === null ||
      adding.installKey === service.installKey)
  );
}

function useTriggerServiceScope(
  bot: ConnectorBotKey,
  service: BotTriggerServiceAdvertisement,
  controller: BotTriggersController,
) {
  const ready = installReady(service);
  const draftKey =
    service.installKey === null
      ? ""
      : serviceDraftKey(service.provider, service.installKey);
  const newDraft = draftOf(controller.newDrafts, draftKey);
  const scopeKind = placeKind(service.descriptor);
  const scope = useBotTriggerScopeOptions({
    bot,
    provider: service.provider,
    installKey: service.installKey ?? "",
    scopeKind,
    enabled: ready && newDraft !== null && scopeKind.length > 0,
  });
  const places = placesOf(service.descriptor, scope);
  useTriggerDraftScopeEffects({
    installKey: service.installKey,
    provider: service.provider,
    scope,
    places,
    severalPlaces: triggerServiceForm(service.provider).shared !== undefined,
    draftScopeKey: newDraft?.scopeKey ?? null,
    controller,
  });
  return { draftKey, scope, places };
}
