import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  shownLabel,
  triggerParameterLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  formEvents,
  triggerServiceForm,
  type FixedChoices,
  type ListedChoices,
} from "@/hooks/bot-triggers/trigger-form-services";

type ParameterValue = TriggerDraft["parameters"][string];

/** A filter whose choices its service lists, and what a trigger stored of it. */
export type ListedFilter = {
  readonly choices: ListedChoices;
  readonly entries: readonly string[];
};

/** Every such filter of a trigger's service, stored or not. */
export function listedFiltersOf(
  binding: Pick<ConnectorBindingDetails, "provider" | "triggers">,
): readonly ListedFilter[] {
  const { choices } = triggerServiceForm(binding.provider);
  return Object.entries(choices).flatMap(([key, choice]) =>
    choice.source === "listed"
      ? [
          {
            choices: choice,
            entries: binding.triggers.flatMap(({ parameters }) =>
              Object.hasOwn(parameters, key) ? entriesOf(parameters[key]) : [],
            ),
          },
        ]
      : [],
  );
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
  const definitions = formEvents(binding.provider, descriptor.triggers);
  for (const trigger of binding.triggers) {
    const definition = definitions.find(({ kind }) => kind === trigger.kind);
    if (definition?.addressesBot === true) continue;
    const { label, filter } = eventWords(
      binding.provider,
      trigger,
      definition,
      input.listedName,
    );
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

/** An event's name, with what it leads into, and the filters that follow. */
function eventWords(
  provider: ConnectorBindingDetails["provider"],
  trigger: ConnectorBindingDetails["triggers"][number],
  definition: ConnectorBindingSchema["triggers"][number] | undefined,
  listedName: (entry: string) => string | null,
): { readonly label: string; readonly filter: string } {
  const { choices } = triggerServiceForm(provider);
  let label = shownLabel(definition?.label ?? "", trigger.kind);
  const filters: string[] = [];
  for (const { key } of definition?.parameters ?? []) {
    const words = filterWords(
      provider,
      key,
      Object.hasOwn(trigger.parameters, key)
        ? trigger.parameters[key]
        : undefined,
      listedName,
    );
    if (words === null) continue;
    const choice = Object.hasOwn(choices, key) ? choices[key] : null;
    if (choice?.source === "listed" && choice.afterEvent !== null)
      label = `${label} ${words}`;
    else filters.push(words);
  }
  return { label, filter: filters.join(" · ") };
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
  const { afterEvent } = choice;
  if (stored.length === 0)
    return afterEvent === null ? choice.any : choice.any.toLowerCase();
  const names = stored.map(listedName).filter((name) => name !== null);
  if (afterEvent === null) return names.length === 0 ? null : names.join(", ");
  // The event's name can't end there, so what has no name is counted.
  const unnamed = stored.length - names.length;
  if (names.length === 0)
    return `${unnamed} ${unnamed === 1 ? afterEvent.one : choice.plural}`;
  return [...names, ...(unnamed === 0 ? [] : [`${unnamed} more`])].join(", ");
}

function entriesOf(value: ParameterValue | undefined): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === "string")
    : [];
}
