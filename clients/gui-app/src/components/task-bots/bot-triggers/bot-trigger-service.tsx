import { useLayoutEffect, useState, type Ref } from "react";
import { Switch } from "@/components/ui/switch";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBotKey,
  ConnectorBindingDetails,
} from "@traycer/protocol/environment/connector-bot-settings";
import { PROJECT_OFF_NOTE } from "@/components/task-bots/bot-channels/mention-model";
import { BotWebhookEndpoint } from "@/components/task-bots/bot-triggers/bot-webhook-endpoint";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ALL_SCOPE,
  installReady,
  linksToConnectors,
  listedBindings,
  serviceLabels,
  canPauseBinding,
  shownLabel,
  triggerParameterLabel,
  unnamedPlace,
  withParameter,
  withTriggerToggled,
  type BotTriggerServiceAdvertisement,
  type ExistingBindingDraft,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  hasNewDraftEdit,
  serviceDraftKey,
  type BotTriggersController,
  type AddingTrigger,
  type NewTriggerDraft,
} from "@/hooks/bot-triggers/use-bot-triggers";

function useTriggerDraftScopeEffects(args: {
  readonly installKey: string | null;
  readonly provider: string;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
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
  held: {
    readonly sandboxRemoved: boolean;
    readonly holdsConnect: boolean;
    readonly holdsWebhook: boolean;
  },
) {
  const { sandboxRemoved } = held;
  const optionsClosed = scope.status === "not_connected";
  const inactive = !service.connected || optionsClosed || !controller.canEdit;
  const removeDisabled = controller.saving || inactive;
  return {
    removeDisabled,
    editDisabled: removeDisabled || sandboxRemoved,
    allowPause: controller.supportsPause && !optionsClosed && !sandboxRemoved,
    showWebhook:
      !held.holdsWebhook &&
      service.provider === "webhook" &&
      !(sandboxRemoved && service.installKey === null),
    showConnectors:
      !held.holdsConnect &&
      !sandboxRemoved &&
      linksToConnectors(service.provider) &&
      (!service.connected || optionsClosed),
    ...serviceLabels(service),
  };
}

export function BotTriggerService(props: {
  readonly service: BotTriggerServiceAdvertisement;
  readonly bot: ConnectorBotKey;
  readonly controller: BotTriggersController;
  /** Only removing still works once the bot's sandbox is gone. */
  readonly sandboxRemoved: boolean;
  /** The server refuses this person every change, so nothing offers one. */
  readonly readOnly: boolean;
  /** Keeps out the reads of place names and of the webhook's address. */
  readonly readsHeld: boolean;
  readonly projectOff: (binding: ConnectorBindingDetails) => boolean;
  readonly listKey: string;
  readonly newTriggerRef: Ref<HTMLDivElement>;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { service, controller, sandboxRemoved } = props;
  const { ready, draftKey, newDraft, scope, places, optionsClosed } =
    useTriggerServiceScope(props.bot, service, controller, props.readsHeld);
  const {
    removeDisabled,
    editDisabled,
    allowPause,
    showWebhook,
    showConnectors,
    provider,
    account,
    serviceName,
  } = triggerServiceChrome(service, scope, controller, {
    sandboxRemoved,
    holdsConnect: props.readOnly,
    holdsWebhook: props.readsHeld,
  });
  const rows = listedBindings(controller.bindings, service);
  const adding =
    (!sandboxRemoved && isPicked(controller.adding, service)) ||
    (newDraft !== null && hasNewDraftEdit(newDraft));
  if (!adding && rows.length === 0 && !showWebhook && !optionsClosed)
    return null;
  return (
    <div
      role="group"
      aria-label={serviceName}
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
          <ExistingTrigger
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
            disabled={editDisabled}
            removeDisabled={removeDisabled}
            listKey={props.listKey}
            readOnly={props.readOnly}
            namesHeld={props.readsHeld}
            onDraft={controller.setExisting}
          />
        );
      })}
      {adding &&
      ready &&
      newDraft !== null &&
      scope.status !== "not_connected" ? (
        <NewTrigger
          draft={newDraft}
          draftKey={draftKey}
          descriptor={service.descriptor}
          scope={scope}
          places={places}
          rootRef={props.newTriggerRef}
          label={`New ${serviceName} trigger`}
          disabled={controller.saving || !controller.canEdit}
          listKey={props.listKey}
          controller={controller}
        />
      ) : null}
    </div>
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

function ExistingTrigger(props: {
  readonly binding: ConnectorBindingDetails;
  readonly allowPause: boolean;
  readonly draft: ExistingBindingDraft;
  readonly projectOff: boolean;
  readonly descriptor: ConnectorBindingSchema;
  readonly options: BotTriggerScopeOptions["options"];
  readonly disabled: boolean;
  readonly removeDisabled: boolean;
  readonly listKey: string;
  readonly readOnly: boolean;
  readonly namesHeld: boolean;
  readonly onDraft: (draft: ExistingBindingDraft) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { binding, draft, descriptor } = props;
  const webhook = binding.provider === "webhook";
  const label = props.namesHeld
    ? unreadScopeLabel(binding.provider, descriptor, draft.scopeKey)
    : scopeLabel(binding.provider, descriptor, props.options, draft.scopeKey);
  const mentions = mixedMentions(descriptor, binding);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <TriggerSummary
          binding={binding}
          draft={draft}
          descriptor={descriptor}
          label={label}
        />
        {props.projectOff ? (
          <span className="text-ui-xs text-muted-foreground">
            {PROJECT_OFF_NOTE}
          </span>
        ) : null}
        {draft.paused ? (
          <span className="text-ui-xs text-muted-foreground">Paused</span>
        ) : null}
        {props.readOnly ? null : (
          <TriggerRowControls
            paused={draft.paused}
            label={label}
            allowPause={props.allowPause}
            webhook={webhook}
            disabled={props.disabled}
            removeDisabled={props.removeDisabled}
            editing={editing}
            onPaused={(paused) => props.onDraft({ ...draft, paused })}
            onEditing={setEditing}
          />
        )}
      </div>
      {editing && !webhook ? (
        <>
          <TriggerEditor
            descriptor={descriptor}
            triggers={props.draft.triggers}
            disabled={props.disabled}
            idPrefix={props.draft.bindingId}
            listKey={props.listKey}
            onTriggers={(triggers) =>
              props.onDraft({ ...props.draft, triggers })
            }
          />
          {!props.disabled && props.draft.triggers.length === 0 ? (
            <p role="status" className="text-ui-xs text-muted-foreground">
              Select at least one event or remove this trigger.
            </p>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="destructive-ghost"
            className="self-start"
            // Keeping the mention is an edit, so it is locked as the others are.
            disabled={mentions === null ? props.removeDisabled : props.disabled}
            data-testid={`bot-trigger-remove-${draft.bindingId}`}
            onClick={() =>
              props.onDraft(
                mentions !== null
                  ? { ...draft, triggers: mentions }
                  : { ...draft, removed: true },
              )
            }
          >
            Remove
          </Button>
        </>
      ) : null}
    </div>
  );
}

/** A stored trigger's pause switch and its way into the editor. */
function TriggerRowControls(props: {
  readonly paused: boolean;
  readonly label: string;
  readonly allowPause: boolean;
  readonly webhook: boolean;
  readonly disabled: boolean;
  readonly removeDisabled: boolean;
  readonly editing: boolean;
  readonly onPaused: (paused: boolean) => void;
  readonly onEditing: (editing: boolean) => void;
}) {
  return (
    <>
      {props.allowPause ? (
        <Switch
          aria-label={`${props.paused ? "Resume" : "Pause"} ${props.label}`}
          checked={!props.paused}
          disabled={props.disabled}
          onCheckedChange={(enabled) => props.onPaused(!enabled)}
        />
      ) : null}
      {!props.webhook ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={props.removeDisabled}
          aria-expanded={props.editing}
          onClick={() => props.onEditing(!props.editing)}
        >
          {props.editing ? "Done" : "Edit"}
        </Button>
      ) : null}
    </>
  );
}

function NewTrigger(props: {
  readonly draft: NewTriggerDraft;
  readonly draftKey: string;
  readonly descriptor: ConnectorBindingSchema;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly rootRef: Ref<HTMLDivElement>;
  readonly label: string;
  readonly disabled: boolean;
  readonly listKey: string;
  readonly controller: BotTriggersController;
}) {
  const { rootRef, ...rest } = props;
  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={rest.label}
      tabIndex={-1}
      className="flex flex-col gap-3 outline-none"
    >
      <ScopePicker
        provider={rest.draft.provider}
        {...scopeLabels(placeKind(rest.descriptor))}
        scopeKey={rest.draft.scopeKey}
        missing={hasNewDraftEdit(rest.draft) && rest.draft.scopeKey === null}
        scope={rest.scope}
        places={rest.places}
        disabled={rest.disabled}
        onScopeKey={(scopeKey) =>
          rest.controller.setNewScopeKey(rest.draftKey, scopeKey)
        }
      />
      <TriggerEditor
        descriptor={rest.descriptor}
        triggers={rest.draft.triggers}
        disabled={rest.disabled}
        idPrefix={`new-${rest.draft.provider}`}
        listKey={rest.listKey}
        onTriggers={(triggers) =>
          rest.controller.setNewTriggers(rest.draftKey, triggers)
        }
      />
      <TriggerSaveButton
        controller={rest.controller}
        label="Add"
        onSaved={() => rest.controller.setAdding(null)}
      />
    </div>
  );
}

/** Sends the trigger edits. */
export function TriggerSaveButton(props: {
  readonly controller: BotTriggersController;
  readonly label: "Add" | "Save";
  readonly onSaved: (() => void) | null;
}) {
  const { controller, onSaved } = props;
  return (
    <Button
      type="button"
      size="sm"
      className="self-end"
      disabled={!controller.canSave || controller.saving}
      onClick={() => {
        void controller.save().then((result) => {
          if (result === "saved") onSaved?.();
        });
      }}
    >
      {props.label}
      {controller.saving ? (
        <AgentSpinningDots
          className="ml-1"
          testId="bot-triggers-save-spinner"
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

function scopeLabels(kind: string) {
  switch (kind) {
    case "project":
      return {
        prompt: "Choose a project",
        singular: "project",
        plural: "projects",
      };
    case "repo":
      return {
        prompt: "Choose a repository",
        singular: "repository",
        plural: "repositories",
      };
    case "team":
      return {
        prompt: "Choose a team",
        singular: "team",
        plural: "teams",
      };
    case "service":
      return {
        prompt: "Choose a service",
        singular: "service",
        plural: "services",
      };
    default:
      return { prompt: "Choose a scope", singular: "place", plural: "scopes" };
  }
}

function ScopePicker(props: {
  readonly provider: string;
  readonly prompt: string;
  readonly plural: string;
  readonly scopeKey: string | null;
  /** An event is ticked and no place is chosen, which keeps Save off. */
  readonly missing: boolean;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly disabled: boolean;
  readonly onScopeKey: (scopeKey: string) => void;
}) {
  const { scope, scopeKey, places } = props;
  if (scope.status === "ready" && places.length === 0 && !scope.hasMore) {
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        No {props.plural} available. Check your access.
      </p>
    );
  }
  const known = places.some((option) => option.key === scopeKey);
  const options =
    scope.status === "ready" &&
    scopeKey !== null &&
    scopeKey !== ALL_SCOPE &&
    !known
      ? [
          { key: scopeKey, label: unnamedPlace(props.provider, scopeKey) },
          ...places,
        ]
      : places;
  // A place whose name could not be read shows the prompt, not a blank.
  const shown = options.find((option) => option.key === scopeKey);
  return (
    <div className="flex flex-col gap-1.5">
      {options.length > 0 ? (
        <Select
          value={shown?.key ?? ""}
          onValueChange={props.onScopeKey}
          disabled={props.disabled}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label="Scope"
            aria-invalid={props.missing}
            data-testid={`bot-trigger-scope-${props.provider}`}
          >
            <SelectValue placeholder={props.prompt} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {shownLabel(
                  option.label,
                  unnamedPlace(props.provider, option.key),
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <PlacesRead
        provider={props.provider}
        plural={props.plural}
        scope={scope}
        disabled={props.disabled}
      />
    </div>
  );
}

/** What the list of places is waiting for: its read, a retry or its next page. */
function PlacesRead(props: {
  readonly provider: string;
  readonly plural: string;
  readonly scope: BotTriggerScopeOptions;
  readonly disabled: boolean;
}) {
  const { scope } = props;
  if (scope.status === "loading")
    return (
      <AgentSpinningDots
        className={undefined}
        testId={`bot-trigger-scope-loading-${props.provider}`}
        variant={undefined}
        tone="muted"
      />
    );
  if (scope.status === "unavailable")
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="text-ui-xs text-destructive">
          Couldn't load {props.plural}.
        </span>
        {scope.retry !== null ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={scope.retry}
          >
            Retry
          </Button>
        ) : null}
      </div>
    );
  if (!scope.hasMore) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={props.disabled || scope.loadingMore}
      data-testid={`bot-trigger-more-${props.provider}`}
      onClick={() => {
        void scope.loadMore();
      }}
    >
      {scope.loadingMore ? (
        <AgentSpinningDots
          className={undefined}
          testId={`bot-trigger-more-spinner-${props.provider}`}
          variant={undefined}
          tone="inherit"
        />
      ) : null}
      More
    </Button>
  );
}

function TriggerEditor(props: {
  readonly descriptor: ConnectorBindingSchema;
  readonly triggers: readonly TriggerDraft[];
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {props.descriptor.triggers
        .filter((def) => !def.addressesBot)
        .map((definition) => {
          const selected = props.triggers.some(
            (trigger) => trigger.kind === definition.kind,
          );
          return (
            <div key={definition.kind} className="flex flex-col gap-1.5">
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={selected}
                  disabled={props.disabled}
                  data-testid={`bot-trigger-kind-${props.idPrefix}-${definition.kind}`}
                  onCheckedChange={(value) => {
                    if (value === "indeterminate") return;
                    props.onTriggers(
                      withTriggerToggled(
                        props.triggers,
                        definition.kind,
                        value,
                      ),
                    );
                  }}
                />
                <span className="min-w-0 text-ui-sm text-foreground">
                  {shownLabel(definition.label, definition.kind)}
                </span>
              </label>
              {selected
                ? definition.parameters.map((parameter) => (
                    <ParameterField
                      key={parameter.key}
                      kind={definition.kind}
                      parameterKey={parameter.key}
                      parameterType={parameter.type}
                      triggers={props.triggers}
                      disabled={props.disabled}
                      idPrefix={props.idPrefix}
                      listKey={props.listKey}
                      onTriggers={props.onTriggers}
                    />
                  ))
                : null}
            </div>
          );
        })}
    </div>
  );
}

function ParameterField(props: {
  readonly kind: string;
  readonly parameterKey: string;
  readonly parameterType: "string" | "number" | "boolean" | "string-list";
  readonly triggers: readonly TriggerDraft[];
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  const parameterType = props.parameterType;
  const label = triggerParameterLabel(props.parameterKey);
  const current = props.triggers.find((trigger) => trigger.kind === props.kind)
    ?.parameters[props.parameterKey];
  const setValue = (
    value: string | number | boolean | readonly string[] | undefined,
  ) => {
    props.onTriggers(
      withParameter(props.triggers, props.kind, props.parameterKey, value),
    );
  };
  if (parameterType === "boolean") {
    return (
      <label className="flex items-center gap-2">
        <Checkbox
          checked={current === true}
          disabled={props.disabled}
          data-testid={`bot-trigger-param-${props.idPrefix}-${props.kind}-${props.parameterKey}`}
          onCheckedChange={(value) => {
            if (value === "indeterminate") return;
            setValue(value);
          }}
        />
        <span className="min-w-0 text-ui-sm text-foreground">{label}</span>
      </label>
    );
  }
  if (parameterType === "string-list") {
    const listed = Array.isArray(current)
      ? current.filter(isString)
      : undefined;
    return (
      <StringListParameter
        label={label}
        value={listed}
        disabled={props.disabled}
        listKey={props.listKey}
        onValue={setValue}
      />
    );
  }
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      <Input
        size="sm"
        variant="default"
        type={parameterType === "number" ? "number" : "text"}
        disabled={props.disabled}
        value={inputValue(current, parameterType)}
        data-testid={`bot-trigger-param-${props.idPrefix}-${props.kind}-${props.parameterKey}`}
        onChange={(event) => {
          setValue(readInput(event.target.value, parameterType));
        }}
      />
    </label>
  );
}

function StringListParameter(props: {
  readonly label: string;
  readonly value: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly listKey: string;
  readonly onValue: (value: readonly string[]) => void;
}) {
  const [seen, setSeen] = useState(props.listKey);
  const [text, setText] = useState(() => joined(props.value));
  if (seen !== props.listKey) {
    setSeen(props.listKey);
    setText(joined(props.value));
  }
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">
        {props.label}
      </span>
      <Input
        size="sm"
        variant="default"
        type="text"
        disabled={props.disabled}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          props.onValue(
            next
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part.length > 0),
          );
        }}
      />
    </label>
  );
}

function draftOf(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  key: string,
): NewTriggerDraft | null {
  if (!Object.hasOwn(drafts, key)) return null;
  return drafts[key];
}

/** The kind a service's places are listed by. */
function placeKind(descriptor: ConnectorBindingSchema): string {
  const kinds = descriptor.scopeKinds;
  return kinds.find((kind) => kind !== ALL_SCOPE) ?? kinds.at(0) ?? "";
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

function joined(value: readonly string[] | undefined): string {
  return value === undefined ? "" : value.join(", ");
}

function isString(value: string | number | boolean | null): value is string {
  return typeof value === "string";
}

function inputValue(
  current: TriggerDraft["parameters"][string] | undefined,
  parameterType: "string" | "number",
): string {
  if (parameterType === "number") {
    return typeof current === "number" ? String(current) : "";
  }
  return typeof current === "string" ? current : "";
}

function readInput(
  raw: string,
  parameterType: "string" | "number",
): string | number | undefined {
  if (parameterType === "string") return raw;
  if (raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function useTriggerServiceScope(
  bot: ConnectorBotKey,
  service: BotTriggerServiceAdvertisement,
  controller: BotTriggersController,
  readsHeld: boolean,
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
    enabled: !readsHeld && ready && newDraft !== null && scopeKind.length > 0,
  });
  const places = placesOf(service.descriptor, scope);
  useTriggerDraftScopeEffects({
    installKey: service.installKey,
    provider: service.provider,
    scope,
    places,
    draftScopeKey: newDraft?.scopeKey ?? null,
    controller,
  });
  const optionsClosed = scope.status === "not_connected";
  return { ready, draftKey, newDraft, scope, places, optionsClosed };
}

function mixedMentions(
  descriptor: ConnectorBindingSchema,
  binding: ConnectorBindingDetails,
) {
  const mentions = binding.triggers.filter((trigger) =>
    descriptor.triggers.some(
      (def) => def.kind === trigger.kind && def.addressesBot,
    ),
  );
  return mentions.length > 0 && mentions.length < binding.triggers.length
    ? mentions
    : null;
}

function scopeLabel(
  provider: ConnectorProviderId,
  descriptor: ConnectorBindingSchema,
  options: BotTriggerScopeOptions["options"],
  key: string,
): string {
  if (provider === "webhook") return "Incoming webhook";
  const match = options.find((option) => option.key === key);
  const unnamed =
    key === ALL_SCOPE
      ? allPlacesLabel(descriptor)
      : unnamedPlace(provider, key);
  return shownLabel(match?.label ?? "", unnamed);
}

/** What a row watches, where the place's name is not read: never its key. */
function unreadScopeLabel(
  provider: ConnectorProviderId,
  descriptor: ConnectorBindingSchema,
  key: string,
): string {
  if (provider === "webhook") return "Incoming webhook";
  if (key === ALL_SCOPE) return allPlacesLabel(descriptor);
  return `1 ${scopeLabels(placeKind(descriptor)).singular}`;
}

function allPlacesLabel(descriptor: ConnectorBindingSchema): string {
  return (
    descriptor.mentionScope?.label ??
    `All ${scopeLabels(placeKind(descriptor)).plural}`
  );
}

function TriggerSummary({
  binding,
  draft,
  descriptor,
  label,
}: {
  readonly binding: ConnectorBindingDetails;
  readonly draft: ExistingBindingDraft;
  readonly descriptor: ConnectorBindingSchema;
  readonly label: string;
}) {
  const webhook = binding.provider === "webhook";
  const author = useCollaboratorDisplayName(
    binding.taskId,
    binding.createdByUserId,
  );
  const events = draft.triggers
    .filter(
      (trigger) =>
        !descriptor.triggers.some(
          (def) => def.kind === trigger.kind && def.addressesBot,
        ),
    )
    .map(
      (trigger) =>
        descriptor.triggers.find((def) => def.kind === trigger.kind)?.label ??
        trigger.kind,
    );
  const origin = binding.origin === "chat" ? "From chat" : "By hand";
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="truncate text-ui-sm font-medium">{label}</span>
      {!webhook ? (
        <span className="text-ui-xs wrap-anywhere">{events.join(", ")}</span>
      ) : null}
      <span className="text-ui-xs text-muted-foreground">
        {author === null ? origin : `${origin} · ${author}`}
      </span>
    </div>
  );
}
