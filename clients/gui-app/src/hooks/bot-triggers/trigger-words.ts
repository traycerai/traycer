import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isFilledParameter,
  shownLabel,
  triggerParameterLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  triggerServiceForm,
  type FixedChoices,
  type ListedChoices,
} from "@/hooks/bot-triggers/trigger-form-services";

type ParameterValue = TriggerDraft["parameters"][string];

/** The filter of a service whose choices the service lists. */
export function listedFilterOf(
  binding: Pick<ConnectorBindingDetails, "provider">,
): ListedChoices | null {
  const { choices } = triggerServiceForm(binding.provider);
  return (
    Object.values(choices).find((choice) => choice.source === "listed") ?? null
  );
}

/** What a trigger stored of the filter its service lists the choices of. */
export function listedEntriesOf(
  binding: Pick<ConnectorBindingDetails, "provider" | "triggers">,
): readonly string[] {
  const { choices } = triggerServiceForm(binding.provider);
  return binding.triggers.flatMap(({ parameters }) =>
    Object.entries(parameters).flatMap(([key, value]) =>
      Object.hasOwn(choices, key) && choices[key].source === "listed"
        ? entriesOf(value)
        : [],
    ),
  );
}

/** The ids the server keeps behind the names a trigger stored. */
export function storedIdsOf(
  { idsIn }: ListedChoices,
  parameters: TriggerDraft["parameters"],
): readonly string[] {
  return idsIn !== undefined && Object.hasOwn(parameters, idsIn)
    ? entriesOf(parameters[idsIn])
    : [];
}

/**
 * What a trigger listens to, line by line: where and to which events, then
 * their filters. Events with other filters than the rest get their own line.
 */
export function triggerLines(input: {
  readonly binding: Pick<ConnectorBindingDetails, "provider" | "triggers">;
  readonly descriptor: ConnectorBindingSchema;
  readonly place: string;
  /** The name of an entry of the filter the service lists. */
  readonly listedName: (entry: string) => string | null;
}): readonly string[] {
  const { binding, descriptor, place } = input;
  const events = new Map<string, string[]>();
  for (const trigger of binding.triggers) {
    const definition = descriptor.triggers.find(
      ({ kind }) => kind === trigger.kind,
    );
    if (definition?.addressesBot === true) continue;
    const filter = saidParameters(definition?.parameters ?? [], trigger)
      .map(({ key }) =>
        filterWords(
          binding.provider,
          key,
          Object.hasOwn(trigger.parameters, key)
            ? trigger.parameters[key]
            : undefined,
          input.listedName,
        ),
      )
      .filter((words) => words !== null)
      .join(" · ");
    const label = shownLabel(definition?.label ?? "", trigger.kind);
    events.set(filter, [...(events.get(filter) ?? []), label]);
  }
  const groups = [...events];
  if (groups.length !== 1)
    return [
      place,
      ...groups.map(([filter, labels]) => joined([labels.join(", "), filter])),
    ];
  const [[filter, labels]] = groups;
  return [joined([place, labels.join(", ")]), filter].filter(
    (line) => line !== "",
  );
}

/**
 * The parameters a person sets. What Traycer filled in is said only where it
 * is stored without them, as the one filter the trigger has.
 */
function saidParameters(
  parameters: ConnectorBindingSchema["triggers"][number]["parameters"],
  trigger: TriggerDraft,
) {
  const isStored = ({ key }: { readonly key: string }) =>
    Object.hasOwn(trigger.parameters, key);
  const set = parameters.filter((parameter) => !isFilledParameter(parameter));
  const filled = parameters.filter(
    (parameter) => isFilledParameter(parameter) && isStored(parameter),
  );
  return set.length === 0 || set.some(isStored) || filled.length === 0
    ? set
    : filled;
}

function joined(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(" · ");
}

function filterWords(
  provider: ConnectorBindingDetails["provider"],
  key: string,
  value: ParameterValue | undefined,
  listedName: (entry: string) => string | null,
): string | null {
  const { choices } = triggerServiceForm(provider);
  if (Object.hasOwn(choices, key)) {
    const choice = choices[key];
    return choice.source === "fixed"
      ? fixedWords(choice, entriesOf(value))
      : listedWords(choice, entriesOf(value), listedName);
  }
  const label = triggerParameterLabel(key);
  if (typeof value === "boolean") return value ? label : null;
  const words = Array.isArray(value) ? value.join(", ") : String(value ?? "");
  return words === "" ? null : `${label}: ${words}`;
}

function fixedWords(choice: FixedChoices, stored: readonly string[]): string {
  if (
    stored.length === 0 ||
    choice.items.every(({ value }) => stored.includes(value))
  )
    return choice.all;
  return stored
    .map(
      (entry) =>
        choice.items.find(({ value }) => value === entry)?.label ?? entry,
    )
    .join(", ");
}

function listedWords(
  choice: ListedChoices,
  stored: readonly string[],
  listedName: (entry: string) => string | null,
): string | null {
  if (stored.length === 0) return choice.any;
  const names = stored.map(listedName).filter((name) => name !== null);
  return names.length === 0 ? null : names.join(", ");
}

function entriesOf(value: ParameterValue | undefined): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === "string")
    : [];
}
