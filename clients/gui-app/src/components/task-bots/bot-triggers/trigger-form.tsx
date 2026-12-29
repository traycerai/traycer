import { ChevronLeft } from "lucide-react";
import { useState, type Ref } from "react";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { PlacePicker } from "@/components/task-bots/bot-triggers/place-picker";
import { PlacesPicker } from "@/components/task-bots/bot-triggers/places-picker";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { SharedFilters } from "@/components/task-bots/bot-triggers/shared-filters";
import {
  FixedChoiceField,
  ListedChoiceField,
} from "@/components/task-bots/bot-triggers/trigger-choice-field";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  isFilledParameter,
  shownLabel,
  triggerParameterLabel,
  withParameter,
  withTriggerToggled,
  type BotTriggerServiceAdvertisement,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  formEvents,
  placeKind,
  sharedParameters,
  storedList,
  triggerServiceForm,
  withKnownChoices,
  type SharedTriggerFilters,
} from "@/hooks/bot-triggers/trigger-form-services";
import { storedIdsOf } from "@/hooks/bot-triggers/trigger-words";
import type {
  BotTriggerScopeOption,
  BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import type { BotTriggersController } from "@/hooks/bot-triggers/use-bot-triggers";
import {
  sumLevels,
  useTriggerCounts,
  useWeekCounts,
  type TriggerCountSource,
} from "@/hooks/bot-triggers/use-trigger-counts";
import { evenedText } from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  goneText,
  mostText,
  namedPlaces,
} from "@/hooks/bot-triggers/shared-trigger-places";
import type { PagerDutyPriorities } from "@/hooks/bot-triggers/use-pagerduty-priorities";
import { useSharedFilters } from "@/hooks/bot-triggers/use-shared-filters";
import { useSharedWeekText } from "@/hooks/bot-triggers/use-shared-week-text";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";

/** What the form holds: where the trigger listens, and to which events. */
export type TriggerFormValue = {
  readonly scopeKey: string | null;
  readonly triggers: readonly TriggerDraft[];
};

/** One trigger of a service, new or stored, with its own Save and Cancel. */
export function TriggerForm(props: {
  readonly rootRef: Ref<HTMLDivElement>;
  readonly label: string;
  readonly service: BotTriggerServiceAdvertisement;
  readonly source: TriggerCountSource;
  readonly value: TriggerFormValue;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  readonly priorities: PagerDutyPriorities;
  /** A trigger that also answers mentions stays where it is. */
  readonly placeFixed: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly controller: BotTriggersController;
  /** The events as they are saved; none for a new trigger. */
  readonly saved: readonly TriggerDraft[];
  /** Null for a new trigger. */
  readonly onRemove: (() => void) | null;
  readonly onScopeKey: (scopeKey: string) => void;
  /** The events of a trigger that now listens everywhere they let it. */
  readonly onEverywhere: (triggers: readonly TriggerDraft[]) => void;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
  readonly onClose: () => void;
}) {
  const { rootRef, ...rest } = props;
  const { controller, service, source } = rest;
  const value: TriggerFormValue = {
    scopeKey: rest.value.scopeKey,
    triggers: withKnownChoices(service.provider, rest.value.triggers),
  };
  const { descriptor } = service;
  const { counted, shared } = triggerServiceForm(service.provider);
  const disabled = controller.saving || !controller.canEdit;
  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={rest.label}
      tabIndex={-1}
      className="flex flex-col gap-3 outline-none"
    >
      {shared === undefined ? (
        <div className="flex items-center gap-2">
          <FormTitle service={service} />
          {rest.onRemove === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto pointer-coarse:min-h-11"
              disabled={disabled}
              data-testid={`bot-trigger-remove-${rest.idPrefix}`}
              onClick={rest.onRemove}
            >
              Remove
            </Button>
          )}
        </div>
      ) : (
        <>
          <BackToTriggers disabled={controller.saving} onBack={rest.onClose} />
          <div className="flex items-center gap-2">
            <FormTitle service={service} />
            <WeekCount source={source} value={value} />
          </div>
        </>
      )}
      {shared === undefined ? (
        <>
          <PlacePicker
            provider={service.provider}
            kind={placeKind(descriptor)}
            scopeKey={value.scopeKey}
            saved={rest.onRemove !== null}
            missing={value.triggers.length > 0 && value.scopeKey === null}
            scope={rest.scope}
            places={rest.places}
            counts={counted === null ? null : source}
            disabled={disabled || rest.placeFixed}
            onScopeKey={rest.onScopeKey}
          />
          <TriggerEvents
            descriptor={descriptor}
            source={source}
            value={value}
            disabled={disabled}
            idPrefix={rest.idPrefix}
            listKey={rest.listKey}
            onTriggers={rest.onTriggers}
          />
        </>
      ) : (
        // What is moved to comes to rest above the foot, not under it.
        <div className="flex flex-col gap-3 **:scroll-mb-16">
          <SharedFields
            shared={shared}
            descriptor={descriptor}
            source={source}
            value={value}
            saved={rest.saved}
            scope={rest.scope}
            priorities={rest.priorities}
            placeFixed={rest.placeFixed}
            disabled={disabled}
            idPrefix={rest.idPrefix}
            listKey={rest.listKey}
            onTriggers={rest.onTriggers}
            onEverywhere={rest.onEverywhere}
          />
        </div>
      )}
      <FormFoot
        controller={controller}
        disabled={disabled}
        inView={shared !== undefined}
        onClose={rest.onClose}
      />
    </div>
  );
}

/** Save and Cancel, for a long form always in view under its fields. */
function FormFoot(props: {
  readonly controller: BotTriggersController;
  readonly disabled: boolean;
  readonly inView: boolean;
  readonly onClose: () => void;
}) {
  const { controller } = props;
  // A phone's two buttons share the row, under a line for a failed save.
  const phone = useBotEditorSheet();
  const button = cn("pointer-coarse:min-h-11", phone && "flex-1");
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-end gap-2",
        props.inView && "sticky bottom-0 border-t bg-popover pt-3",
      )}
    >
      {controller.saveFailed ? (
        <FailedLine
          text={
            controller.saveDuplicate
              ? "This bot already has a trigger for this."
              : "Couldn't save"
          }
          className={phone ? "basis-full" : "mr-auto"}
        />
      ) : null}
      <Button
        type="button"
        size="sm"
        variant={phone ? "outline" : "ghost"}
        className={button}
        disabled={controller.saving}
        onClick={props.onClose}
      >
        Cancel
      </Button>
      <Button
        type="button"
        size="sm"
        className={button}
        disabled={!controller.canSave || props.disabled}
        onClick={() => void controller.save()}
      >
        Save
        {controller.saving ? (
          <AgentSpinningDots
            className="ml-1"
            testId="bot-triggers-save-spinner"
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

/** Out of the form, as its Cancel is. */
function BackToTriggers(props: {
  readonly disabled: boolean;
  readonly onBack: () => void;
}) {
  return (
    <div className="flex text-muted-foreground">
      <Button
        type="button"
        size="inline"
        variant="plain-link"
        className="pointer-coarse:min-h-11"
        disabled={props.disabled}
        onClick={props.onBack}
      >
        <ChevronLeft aria-hidden />
        Event triggers
      </Button>
    </div>
  );
}

/** The fields of a service whose events have their filters in common. */
function SharedFields(props: {
  readonly shared: SharedTriggerFilters;
  readonly descriptor: ConnectorBindingSchema;
  readonly source: TriggerCountSource;
  readonly value: TriggerFormValue;
  readonly saved: readonly TriggerDraft[];
  readonly scope: BotTriggerScopeOptions;
  readonly priorities: PagerDutyPriorities;
  readonly placeFixed: boolean;
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
  readonly onEverywhere: (triggers: readonly TriggerDraft[]) => void;
}) {
  const { shared, descriptor, value, scope, disabled } = props;
  const kind = placeKind(descriptor);
  const form = useSharedFilters(shared, {
    ...value,
    onTriggers: props.onTriggers,
    onEverywhere: props.onEverywhere,
  });
  const named =
    form.places === null ? null : namedPlaces(kind, form.places, scope);
  return (
    <>
      <PlacesPicker
        provider={props.source.provider}
        kind={kind}
        most={shared.places.most}
        places={form.places}
        named={named}
        scope={scope}
        disabled={disabled || props.placeFixed}
        onPlaces={form.setPlaces}
      />
      <TriggerEvents
        descriptor={descriptor}
        source={props.source}
        value={value}
        disabled={disabled}
        idPrefix={props.idPrefix}
        listKey={props.listKey}
        onTriggers={form.setEvents}
      />
      <SharedFilters
        shared={shared}
        form={form}
        priorities={props.priorities}
        evened={evenedText(shared, props.saved)}
        fault={
          (form.places?.length ?? 0) > shared.places.most
            ? mostText(kind, shared.places.most)
            : goneText(kind, props.source.provider, named)
        }
        disabled={disabled}
      />
    </>
  );
}

/** What the trigger's filters let through last week, where it is known. */
function WeekCount(props: {
  readonly source: TriggerCountSource;
  readonly value: TriggerFormValue;
}) {
  const text = useSharedWeekText({ source: props.source, ...props.value });
  return text === null ? null : (
    <span className="min-w-0 flex-1 text-right text-ui-xs text-muted-foreground">
      {text}
    </span>
  );
}

function FormTitle(props: {
  readonly service: BotTriggerServiceAdvertisement;
}) {
  const { service } = props;
  const account = connectorHeaderLabel(service.accountName ?? "");
  return (
    <>
      <TriggerServiceMark provider={service.provider} />
      <span className="shrink-0 text-ui-sm font-medium text-foreground">
        {connectorProviderLabel(service.provider)}
      </span>
      {account === "" ? null : (
        <span className="min-w-0 truncate text-ui-sm text-muted-foreground">
          {account}
        </span>
      )}
    </>
  );
}

function TriggerEvents(props: {
  readonly descriptor: ConnectorBindingSchema;
  readonly source: TriggerCountSource;
  readonly value: TriggerFormValue;
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  const { source, value } = props;
  const { counted, retired, shared } = triggerServiceForm(source.provider);
  // What the trigger had when the form opened, so an unticked event stays.
  const [had] = useState(() => value.triggers.map(({ kind }) => kind));
  const elsewhere = shared === undefined ? [] : sharedParameters(shared);
  return (
    <div className="flex flex-col gap-1">
      {formEvents(source.provider, props.descriptor.triggers)
        .filter(
          ({ kind, addressesBot }) =>
            !addressesBot && (!retired.includes(kind) || had.includes(kind)),
        )
        .map((definition) => {
          const { kind } = definition;
          const trigger = value.triggers.find((item) => item.kind === kind);
          return (
            <div key={kind} className="flex flex-col gap-1.5">
              <div className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-11">
                <label className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
                  <Checkbox
                    checked={trigger !== undefined}
                    disabled={props.disabled}
                    data-testid={`bot-trigger-kind-${props.idPrefix}-${kind}`}
                    onCheckedChange={(checked) => {
                      if (checked === "indeterminate") return;
                      props.onTriggers(
                        withTriggerToggled(value.triggers, kind, checked),
                      );
                    }}
                  />
                  <span className="min-w-0 text-ui-sm text-foreground">
                    {shownLabel(definition.label, kind)}
                  </span>
                </label>
                {counted?.kind === kind &&
                trigger !== undefined &&
                value.scopeKey !== null ? (
                  <EventCount
                    source={source}
                    scopeKey={value.scopeKey}
                    only={storedList(trigger.parameters[counted.parameter])}
                  />
                ) : null}
              </div>
              {trigger === undefined
                ? null
                : definition.parameters
                    .filter(
                      (parameter) =>
                        !isFilledParameter(parameter) &&
                        !elsewhere.includes(parameter.key),
                    )
                    .map((parameter) => (
                      <ParameterField
                        key={parameter.key}
                        kind={kind}
                        parameterKey={parameter.key}
                        parameterType={parameter.type}
                        filled={definition.parameters
                          .filter(isFilledParameter)
                          .map(({ key }) => key)}
                        source={source}
                        value={value}
                        disabled={props.disabled}
                        idPrefix={props.idPrefix}
                        listKey={props.listKey}
                        onTriggers={props.onTriggers}
                      />
                    ))}
            </div>
          );
        })}
    </div>
  );
}

/** How often an event came up last week, where the trigger listens. */
function EventCount(props: {
  readonly source: TriggerCountSource;
  readonly scopeKey: string;
  /** The levels the trigger is limited to; null for all of them. */
  readonly only: readonly string[] | null;
}) {
  const { source, scopeKey, only } = props;
  const scopeKeys = [scopeKey];
  const weeks = useWeekCounts(only === null ? source : null, scopeKeys);
  const levels = useTriggerCounts({
    source: only === null ? null : source,
    want: "levels",
    scopeKeys,
  });
  const count =
    only === null ? weeks.get(scopeKey) : sumLevels(levels.get(scopeKey), only);
  if (count === undefined || count === null) return null;
  return (
    <span className="shrink-0 text-ui-sm text-muted-foreground">
      {count} last week
    </span>
  );
}

function ParameterField(props: {
  readonly kind: string;
  readonly parameterKey: string;
  readonly parameterType: "string" | "number" | "boolean" | "string-list";
  /** The keys of the event's parameters that Traycer fills in by itself. */
  readonly filled: readonly string[];
  readonly source: TriggerCountSource;
  readonly value: TriggerFormValue;
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  const { kind, parameterKey, parameterType, source } = props;
  const { triggers, scopeKey } = props.value;
  const label = triggerParameterLabel(parameterKey);
  const testId = `bot-trigger-param-${props.idPrefix}-${kind}-${parameterKey}`;
  const parameters =
    triggers.find((trigger) => trigger.kind === kind)?.parameters ?? {};
  const current = Object.hasOwn(parameters, parameterKey)
    ? parameters[parameterKey]
    : undefined;
  const setValue = (
    value: string | number | boolean | readonly string[] | undefined,
  ) => {
    props.onTriggers(withParameter(triggers, kind, parameterKey, value));
  };
  if (parameterType === "boolean") {
    return (
      <label className="flex items-center gap-2 pl-6">
        <Checkbox
          checked={current === true}
          disabled={props.disabled}
          data-testid={testId}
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
    const form = triggerServiceForm(source.provider);
    const choices = Object.hasOwn(form.choices, parameterKey)
      ? form.choices[parameterKey]
      : null;
    if (choices === null)
      return (
        <StringListParameter
          label={label}
          value={Array.isArray(current) ? current.filter(isString) : undefined}
          disabled={props.disabled}
          listKey={props.listKey}
          onValue={setValue}
        />
      );
    const field = {
      label,
      stored: storedList(current),
      disabled: props.disabled,
      testId,
      onStored: (stored: readonly string[] | null) =>
        setValue(stored ?? undefined),
    };
    // An emptied list is its own state where Save waits for a pick.
    const stored =
      choices.source === "listed" && choices.choose !== null
        ? keptList(current)
        : field.stored;
    return choices.source === "fixed" ? (
      <FixedChoiceField
        {...field}
        choices={choices}
        counts={
          form.counted?.kind === kind && form.counted.parameter === parameterKey
            ? source
            : null
        }
        scopeKey={scopeKey}
      />
    ) : (
      <ListedChoiceField
        {...field}
        stored={stored}
        choices={choices}
        storedIds={storedIdsOf(choices, parameters)}
        source={source}
        scopeKey={scopeKey}
        onStored={(stored) => {
          const named = withParameter(
            triggers,
            kind,
            parameterKey,
            stored ?? undefined,
          );
          // What Traycer filled in stood behind the names before this change.
          props.onTriggers(
            choices.idsIn === undefined
              ? named
              : props.filled.reduce(
                  (left, key) => withParameter(left, kind, key, undefined),
                  named,
                ),
          );
        }}
      />
    );
  }
  return (
    <label className="flex flex-col gap-1.5 pl-6">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      <Input
        size="sm"
        variant="default"
        type={parameterType === "number" ? "number" : "text"}
        disabled={props.disabled}
        value={inputValue(current, parameterType)}
        data-testid={testId}
        onChange={(event) => {
          setValue(readInput(event.target.value, parameterType));
        }}
      />
    </label>
  );
}

/** The entries of a list parameter, none among them; null where it isn't set. */
function keptList(
  value: TriggerDraft["parameters"][string] | undefined,
): readonly string[] | null {
  return Array.isArray(value) ? value.filter(isString) : null;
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
    <label className="flex flex-col gap-1.5 pl-6">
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
