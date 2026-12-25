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
import { TriggerRow } from "@/components/task-bots/bot-triggers/trigger-row";
import { Button } from "@/components/ui/button";
import {
  ALL_SCOPE,
  bindingBelongsToCard,
  installReady,
  keptMentions,
  linksToConnectors,
  serviceLabels,
  canPauseBinding,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  placeKind,
  scopeLabels,
  storedList,
  triggerServiceForm,
  type SharedTriggerFilters,
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { sharedValues } from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  chosenPlaces,
  namedPlaces,
} from "@/hooks/bot-triggers/shared-trigger-places";
import { sharedRowText } from "@/hooks/bot-triggers/trigger-row-text";
import {
  usePagerDutyPriorities,
  type PagerDutyPriorities,
} from "@/hooks/bot-triggers/use-pagerduty-priorities";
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

function triggerServiceChrome(
  service: BotTriggerServiceAdvertisement,
  scope: BotTriggerScopeOptions,
  controller: BotTriggersController,
  sandboxRemoved: boolean,
) {
  const optionsClosed = scope.status === "not_connected";
  const inactive = !service.connected || optionsClosed || !controller.canEdit;
  const removeDisabled = controller.saving || inactive;
  return {
    removeDisabled,
    editDisabled: removeDisabled || sandboxRemoved,
    allowPause: controller.supportsPause && !optionsClosed && !sandboxRemoved,
    showWebhook:
      service.provider === "webhook" &&
      !(sandboxRemoved && service.installKey === null),
    showConnectors:
      !sandboxRemoved &&
      linksToConnectors(service.provider) &&
      (!service.connected || optionsClosed),
    ...serviceLabels(service),
  };
}

/** Whether a place the row names isn't in the part of the list that was read. */
function hasUnnamedPlace(
  shared: SharedTriggerFilters | undefined,
  kind: string,
  { scopeKey, triggers }: ConnectorBindingDetails,
  scope: BotTriggerScopeOptions,
): boolean {
  if (shared === undefined) return false;
  const ids = chosenPlaces(shared, scopeKey, sharedValues(shared, triggers));
  return ids !== null && namedPlaces(kind, ids, scope) === null;
}

function keepsPriorities({ triggers }: ConnectorBindingDetails): boolean {
  return triggers.some(
    ({ parameters }) => storedList(parameters.priorityIds) !== null,
  );
}

export function BotTriggerService(props: {
  readonly service: BotTriggerServiceAdvertisement;
  /** The bot's computer. */
  readonly hostId: string;
  readonly bot: ConnectorBotKey;
  readonly controller: BotTriggersController;
  /** Only removing still works once the bot's sandbox is gone. */
  readonly sandboxRemoved: boolean;
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  readonly listKey: string;
  readonly formRef: Ref<HTMLDivElement>;
  /** Remove, pressed on the trigger's row or in its form. */
  readonly onRemove: (
    binding: ConnectorBindingDetails,
    descriptor: ConnectorBindingSchema,
  ) => void;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { service, controller, sandboxRemoved } = props;
  const { draftKey, scope, places, optionsClosed } = useTriggerServiceScope(
    props.bot,
    service,
    controller,
  );
  const {
    removeDisabled,
    editDisabled,
    allowPause,
    showWebhook,
    showConnectors,
    provider,
    account,
    serviceName,
  } = triggerServiceChrome(service, scope, controller, sandboxRemoved);
  const rows = controller.bindings.filter(
    (binding) =>
      bindingBelongsToCard(binding, service) &&
      binding.triggers.some(
        (trigger) =>
          !service.descriptor.triggers.some(
            (def) => def.kind === trigger.kind && def.addressesBot,
          ),
      ),
  );
  const { form } = controller;
  const { shared } = triggerServiceForm(service.provider);
  const kind = placeKind(service.descriptor);
  useNextPages(
    scope,
    // An open form asks for its own pages.
    form === null &&
      rows.some((row) => hasUnnamedPlace(shared, kind, row, scope)),
  );
  const open = form !== null && form.serviceKey === draftKey;
  const priorities = usePagerDutyPriorities(
    {
      bot: props.bot,
      provider: service.provider,
      installKey: service.installKey ?? "",
    },
    installReady(service) && (open || rows.some(keepsPriorities)),
  );
  if (open)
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
        priorities={priorities}
        listKey={props.listKey}
        rootRef={props.formRef}
        onRemove={props.onRemove}
      />
    );
  const adding = !sandboxRemoved && isPicked(controller.adding, service);
  if (!adding && rows.length === 0 && !showWebhook && !optionsClosed)
    return null;
  return (
    <div
      role="group"
      aria-label={serviceName}
      hidden={form !== null}
      className="flex flex-col gap-3"
      data-testid={`bot-trigger-service-${service.provider}`}
    >
      <div className="flex items-center justify-between gap-2">
        <ServiceTitle provider={provider} account={account} />
        {showConnectors ? (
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
      {showWebhook ? (
        <BotWebhookEndpoint
          bot={props.bot}
          canEdit={controller.canEdit}
          canCreate={!sandboxRemoved}
          pending={controller.webhookPending}
          setAwaitingDisplay={controller.setWebhookAwaitingDisplay}
          installKey={service.installKey}
        />
      ) : null}
      {rows.map((binding) => {
        const draft = controller.drafts.find(
          (item) => item.bindingId === binding.id,
        );
        if (draft === undefined || draft.removed) return null;
        return (
          <TriggerRow
            key={binding.id}
            binding={binding}
            allowPause={
              allowPause && canPauseBinding(service, binding.triggers)
                ? canPauseBinding(service, draft.triggers)
                : false
            }
            draft={draft}
            projectOff={props.projectOff(binding)}
            descriptor={service.descriptor}
            options={places}
            text={
              shared === undefined
                ? null
                : sharedRowText({
                    shared,
                    descriptor: service.descriptor,
                    scopeKey: draft.scopeKey,
                    triggers: draft.triggers,
                    list: scope,
                    named: priorities.items,
                  })
            }
            disabled={editDisabled}
            removeDisabled={removeDisabled}
            onDraft={controller.setExisting}
            onEdit={() => controller.setEditing(binding.id)}
            onRemove={() => props.onRemove(binding, service.descriptor)}
          />
        );
      })}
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
  readonly priorities: PagerDutyPriorities;
  readonly listKey: string;
  readonly rootRef: Ref<HTMLDivElement>;
  readonly onRemove: (
    binding: ConnectorBindingDetails,
    descriptor: ConnectorBindingSchema,
  ) => void;
}) {
  const { bot, controller, form, hostId, onRemove, service, ...rest } = props;
  const named = useNamedService(hostId, service);
  const { provider, descriptor } = service;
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
  const mentions = keptMentions(descriptor, binding);
  return (
    <TriggerForm
      {...rest}
      label={`Edit ${serviceName} trigger`}
      service={named}
      source={{ bot, provider, installKey: binding.installKey }}
      value={draft}
      placeFixed={mentions !== null}
      idPrefix={binding.id}
      controller={controller}
      saved={binding.triggers}
      onRemove={() => {
        controller.setEditing(null);
        onRemove(binding, descriptor);
      }}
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
    label:
      descriptor.mentionScope?.label ??
      `All ${scopeLabels(placeKind(descriptor)).plural}`,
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
  const optionsClosed = scope.status === "not_connected";
  return { draftKey, scope, places, optionsClosed };
}
