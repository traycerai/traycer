import { useLayoutEffect, useState } from "react";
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
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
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
  bindingBelongsToCard,
  installReady,
  linksToConnectors,
  selectionComplete,
  canPauseBinding,
  shownLabel,
  triggerParameterLabel,
  withParameter,
  withTriggerToggled,
  type BotTriggerServiceAdvertisement,
  type ExistingBindingDraft,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  hasNewDraftEdit,
  serviceDraftKey,
  type BotTriggersController,
  type NewTriggerDraft,
} from "@/hooks/bot-triggers/use-bot-triggers";

function useTriggerDraftScopeEffects(args: {
  readonly installKey: string | null;
  readonly provider: string;
  readonly optionsClosed: boolean;
  readonly scopeStatus: BotTriggerScopeOptions["status"];
  readonly hasNewDraft: boolean;
  readonly draftScopeKey: string | null;
  readonly setProviderClosed: BotTriggersController["setProviderClosed"];
  readonly setScopeUnavailable: BotTriggersController["setScopeUnavailable"];
}): void {
  const {
    installKey,
    provider,
    optionsClosed,
    scopeStatus,
    hasNewDraft,
    draftScopeKey,
    setProviderClosed,
    setScopeUnavailable,
  } = args;
  useLayoutEffect(() => {
    if (installKey === null) return;
    const key = serviceDraftKey(provider, installKey);
    setProviderClosed(key, optionsClosed);
    const blocked =
      scopeStatus === "unavailable" && hasNewDraft && draftScopeKey !== null;
    setScopeUnavailable(key, blocked);
    return () => {
      setProviderClosed(key, false);
      setScopeUnavailable(key, false);
    };
  }, [
    draftScopeKey,
    hasNewDraft,
    installKey,
    optionsClosed,
    provider,
    scopeStatus,
    setProviderClosed,
    setScopeUnavailable,
  ]);
}

function triggerServiceChrome(
  service: BotTriggerServiceAdvertisement,
  scope: BotTriggerScopeOptions,
  canEdit: boolean,
  optionsClosed: boolean,
) {
  return {
    inactive: !service.connected || optionsClosed || !canEdit,
    showConnectors:
      linksToConnectors(service.provider) &&
      (!service.connected || scope.status === "not_connected"),
    ...serviceLabels(service),
  };
}

export function BotTriggerService(props: {
  readonly service: BotTriggerServiceAdvertisement;
  readonly bot: ConnectorBotKey;
  readonly controller: BotTriggersController;
  readonly listKey: string;
  readonly adding: boolean;
  readonly onConnectors: (provider: ConnectorProviderId) => void;
}) {
  const { service, controller } = props;
  const { ready, draftKey, newDraft, scope, optionsClosed } =
    useTriggerServiceScope(props.bot, service, controller);
  const { inactive, showConnectors, provider, account, serviceName } =
    triggerServiceChrome(service, scope, controller.canEdit, optionsClosed);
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
  const adding =
    props.adding || (newDraft !== null && hasNewDraftEdit(newDraft));
  if (
    !adding &&
    rows.length === 0 &&
    service.provider !== "webhook" &&
    !showConnectors
  )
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
      {service.provider === "webhook" ? (
        <BotWebhookEndpoint
          bot={props.bot}
          canEdit={controller.canEdit}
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
              controller.supportsPause &&
              !optionsClosed &&
              canPauseBinding(service, binding.triggers)
                ? canPauseBinding(service, draft.triggers)
                : false
            }
            draft={draft}
            descriptor={service.descriptor}
            options={scope.options}
            disabled={controller.saving || inactive}
            listKey={props.listKey}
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
          disabled={controller.saving || !controller.canEdit}
          listKey={props.listKey}
          controller={controller}
        />
      ) : null}
    </div>
  );
}

function serviceLabels(service: BotTriggerServiceAdvertisement) {
  const provider = connectorProviderLabel(service.provider);
  const account =
    service.provider === "github"
      ? connectorHeaderLabel(service.accountName ?? "")
      : "";
  const serviceName = account === "" ? provider : `${provider} (${account})`;
  return { provider, account, serviceName };
}

function ServiceTitle(props: {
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
  readonly descriptor: ConnectorBindingSchema;
  readonly options: BotTriggerScopeOptions["options"];
  readonly disabled: boolean;
  readonly listKey: string;
  readonly onDraft: (draft: ExistingBindingDraft) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { binding, draft, descriptor } = props;
  const webhook = binding.provider === "webhook";
  const label = scopeLabel(webhook, props.options, draft.scopeKey);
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
        {draft.paused ? (
          <span className="text-ui-xs text-muted-foreground">Paused</span>
        ) : null}
        {props.allowPause ? (
          <Switch
            aria-label={`${draft.paused ? "Resume" : "Pause"} ${label}`}
            checked={!draft.paused}
            disabled={props.disabled}
            onCheckedChange={(enabled) =>
              props.onDraft({ ...draft, paused: !enabled })
            }
          />
        ) : null}
        {!webhook ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={props.disabled}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Done" : "Edit"}
          </Button>
        ) : null}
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
            disabled={props.disabled}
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

function NewTrigger(props: {
  readonly draft: NewTriggerDraft;
  readonly draftKey: string;
  readonly descriptor: ConnectorBindingSchema;
  readonly scope: BotTriggerScopeOptions;
  readonly disabled: boolean;
  readonly listKey: string;
  readonly controller: BotTriggersController;
}) {
  // Sentry returns "All projects" and individual projects in one list.
  const kinds =
    props.draft.provider === "sentry"
      ? []
      : uniqueStrings(props.descriptor.scopeKinds);
  const { prompt, plural } = scopeLabels(props.draft.scopeKind);
  const edited = hasNewDraftEdit(props.draft);
  const hint =
    edited && !props.disabled
      ? incompleteSelectionHint(
          props.draft,
          props.scope,
          props.descriptor,
          prompt,
        )
      : null;
  return (
    <div className="flex flex-col gap-3">
      {kinds.length > 1 ? (
        <Select
          value={props.draft.scopeKind}
          onValueChange={(scopeKind) =>
            props.controller.setScopeKind(props.draftKey, scopeKind)
          }
          disabled={props.disabled}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label="Scope kind"
            data-testid={`bot-trigger-scope-kind-${props.draft.provider}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {kinds.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {shownLabel(kind, kind)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <ScopePicker
            provider={props.draft.provider}
            prompt={prompt}
            plural={plural}
            scopeKey={props.draft.scopeKey}
            scope={props.scope}
            disabled={props.disabled}
            onScopeKey={(scopeKey) =>
              props.controller.setNewScopeKey(props.draftKey, scopeKey)
            }
          />
        </div>
        {edited ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.disabled}
            onClick={() => props.controller.clearNewDraft(props.draftKey)}
          >
            Clear
          </Button>
        ) : null}
      </div>
      {hint !== null ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      <TriggerEditor
        descriptor={props.descriptor}
        triggers={props.draft.triggers}
        disabled={props.disabled}
        idPrefix={`new-${props.draft.provider}`}
        listKey={props.listKey}
        onTriggers={(triggers) =>
          props.controller.setNewTriggers(props.draftKey, triggers)
        }
      />
    </div>
  );
}

function scopeLabels(kind: string) {
  switch (kind) {
    case "project":
      return { prompt: "Choose a project", plural: "projects" };
    case "repo":
      return { prompt: "Choose a repository", plural: "repositories" };
    case "team":
      return { prompt: "Choose a team", plural: "teams" };
    case "service":
      return { prompt: "Choose a service", plural: "services" };
    default:
      return { prompt: "Choose a scope", plural: "scopes" };
  }
}

function incompleteSelectionHint(
  draft: NewTriggerDraft,
  scope: BotTriggerScopeOptions,
  descriptor: ConnectorBindingSchema,
  prompt: string,
): string | null {
  if (draft.scopeKey === null) {
    if (scope.status === "loading")
      return "Wait for scopes to load or clear this draft.";
    if (scope.options.length === 0)
      return scope.hasMore
        ? "Select More to find a scope or clear this draft."
        : null;
    return `${prompt} or clear this draft.`;
  }
  if (draft.triggers.length === 0)
    return "Select at least one event or clear this draft.";
  return selectionComplete(draft.triggers, descriptor)
    ? null
    : "Complete the required event fields or clear this draft.";
}

function scopeUnavailablePicker(props: {
  readonly plural: string;
  readonly scopeKey: string | null;
  readonly scope: BotTriggerScopeOptions;
  readonly disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className="text-ui-xs text-destructive">
          Couldn't load {props.plural}.
        </span>
        {props.scope.retry !== null ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={props.scope.retry}
          >
            Retry
          </Button>
        ) : null}
      </div>
      {props.scopeKey === null ? null : (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {props.scope.retry !== null
            ? "Retry or use Clear to drop this selection."
            : "Use Clear to drop this selection."}
        </p>
      )}
    </div>
  );
}

function ScopePicker(props: {
  readonly provider: string;
  readonly prompt: string;
  readonly plural: string;
  readonly scopeKey: string | null;
  readonly scope: BotTriggerScopeOptions;
  readonly disabled: boolean;
  readonly onScopeKey: (scopeKey: string) => void;
}) {
  if (props.scope.status === "loading") {
    return (
      <AgentSpinningDots
        className={undefined}
        testId={`bot-trigger-scope-loading-${props.provider}`}
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (props.scope.status === "unavailable") {
    return scopeUnavailablePicker(props);
  }
  if (props.scope.status !== "ready") return null;
  const known = props.scope.options.some(
    (option) => option.key === props.scopeKey,
  );
  const options =
    props.scopeKey !== null && !known
      ? [{ key: props.scopeKey, label: props.scopeKey }, ...props.scope.options]
      : props.scope.options;
  if (options.length === 0 && !props.scope.hasMore) {
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        No {props.plural} available. Check your access.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      {options.length > 0 ? (
        <Select
          value={props.scopeKey ?? ""}
          onValueChange={props.onScopeKey}
          disabled={props.disabled}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label="Scope"
            data-testid={`bot-trigger-scope-${props.provider}`}
          >
            <SelectValue placeholder={props.prompt} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {shownLabel(option.label, option.key)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {props.scope.hasMore ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={props.disabled || props.scope.loadingMore}
          data-testid={`bot-trigger-more-${props.provider}`}
          onClick={() => {
            void props.scope.loadMore();
          }}
        >
          {props.scope.loadingMore ? (
            <AgentSpinningDots
              className={undefined}
              testId={`bot-trigger-more-spinner-${props.provider}`}
              variant={undefined}
              tone="inherit"
            />
          ) : null}
          More
        </Button>
      ) : null}
    </div>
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

function scopeKindFor(
  draft: NewTriggerDraft | null,
  scopeKinds: readonly string[],
): string {
  if (draft !== null) return draft.scopeKind;
  if (scopeKinds.length === 0) return "";
  return scopeKinds[0];
}

function joined(value: readonly string[] | undefined): string {
  return value === undefined ? "" : value.join(", ");
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    unique.push(value);
  }
  return unique;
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
) {
  const ready = installReady(service);
  const draftKey =
    service.installKey === null
      ? ""
      : serviceDraftKey(service.provider, service.installKey);
  const newDraft = draftOf(controller.newDrafts, draftKey);
  const scopeKind = scopeKindFor(newDraft, service.descriptor.scopeKinds);
  const scope = useBotTriggerScopeOptions({
    bot,
    provider: service.provider,
    installKey: service.installKey ?? "",
    scopeKind,
    enabled: ready && newDraft !== null && scopeKind.length > 0,
  });
  const optionsClosed = scope.status === "not_connected";
  const draftScopeKey = newDraft?.scopeKey ?? null;
  useTriggerDraftScopeEffects({
    installKey: service.installKey,
    provider: service.provider,
    optionsClosed,
    scopeStatus: scope.status,
    hasNewDraft: newDraft !== null,
    draftScopeKey,
    setProviderClosed: controller.setProviderClosed,
    setScopeUnavailable: controller.setScopeUnavailable,
  });
  return { ready, draftKey, newDraft, scope, optionsClosed };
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
  webhook: boolean,
  options: BotTriggerScopeOptions["options"],
  key: string,
): string {
  if (webhook) return "Incoming webhook";
  const match = options.find((option) => option.key === key);
  return shownLabel(match?.label ?? key, key);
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
