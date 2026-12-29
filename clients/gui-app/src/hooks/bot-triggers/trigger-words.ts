import type {
  ConnectorBindingSchema,
  ConnectorProviderId,
} from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isFilledParameter,
  shownLabel,
  triggerParameterLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  formEvents,
  triggerServiceForm,
  knownChoice,
  type FixedChoices,
  type ListedChoices,
} from "@/hooks/bot-triggers/trigger-form-services";
import { traycerTimings } from "@/hooks/bot-triggers/traycer-trigger-words";

type ParameterValue = TriggerDraft["parameters"][string];

/** A filter whose choices its service lists, and what a trigger stored of it. */
export type ListedFilter = {
  readonly choices: ListedChoices;
  readonly entries: readonly string[];
  readonly storedIds: readonly string[];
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
            storedIds: binding.triggers.flatMap(({ parameters }) =>
              storedIdsOf(choice, parameters),
            ),
            entries: binding.triggers.flatMap(({ parameters }) =>
              Object.hasOwn(parameters, key) ? entriesOf(parameters[key]) : [],
            ),
          },
        ]
      : [],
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
  /** The name of an entry of the filter the service lists, where it is read. */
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
  for (const { key } of saidParameters(definition?.parameters ?? [], trigger)) {
    if (!isFilter(provider, key)) continue;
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

/**
 * Whether a parameter is said as a filter. Of a Traycer trigger, its place
 * says the tasks, and only the card that proposes it says the times.
 */
function isFilter(provider: ConnectorProviderId | null, key: string): boolean {
  return (
    provider !== "traycer" ||
    Object.hasOwn(triggerServiceForm(provider).choices, key)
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

/**
 * The filters of a rule a bot proposed, in the words {@link triggerLines} has
 * for them once it is a trigger. Its service can't be asked for names here.
 */
export function proposedFilterWords(
  provider: ConnectorProviderId | null,
  trigger: TriggerDraft,
): readonly string[] {
  const { kind, parameters } = trigger;
  const offered = Object.entries(triggerServiceForm(provider).choices).flatMap(
    ([key, { events }]) => (events.includes(kind) ? [key] : []),
  );
  const stored = Object.keys(parameters).filter((key) =>
    isFilter(provider, key),
  );
  // A rule may filter by something the form no longer offers. To say "Any"
  // of what it does offer would then be wrong.
  const filtersByOther =
    stored.length > 0 && !offered.some((key) => stored.includes(key));
  const keys = filtersByOther ? stored : [...new Set([...offered, ...stored])];
  return [
    ...keys.map((key) =>
      proposedWords(
        provider,
        key,
        Object.hasOwn(parameters, key) ? parameters[key] : undefined,
      ),
    ),
    provider === "traycer" ? traycerTimings(trigger) : null,
  ].filter((words) => words !== null);
}

/**
 * A filter of a proposed rule in its own words; null where it filters nothing
 * out. A card names the event in the service's words, so a choice that a row
 * reads after the event's name says here what it is.
 */
function proposedWords(
  provider: ConnectorProviderId | null,
  key: string,
  value: ParameterValue | undefined,
): string | null {
  const { choices } = triggerServiceForm(provider);
  const choice = Object.hasOwn(choices, key) ? choices[key] : null;
  const unlisted = (): null => null;
  if (choice?.source !== "listed" || choice.afterEvent === null)
    return filterWords(provider, key, value, unlisted);
  const entries = entriesOf(value);
  return entries.length === 0
    ? choice.any
    : `${triggerParameterLabel(key)}: ${listedWords(choice, entries, unlisted)}`;
}

function joined(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(" · ");
}

function filterWords(
  provider: ConnectorProviderId | null,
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

function fixedWords(choice: FixedChoices, entries: readonly string[]): string {
  const stored = [
    ...new Set(entries.map((entry) => knownChoice(choice, entry))),
  ];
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
): string {
  const { afterEvent } = choice;
  if (stored.length === 0)
    return afterEvent === null ? choice.any : choice.any.toLowerCase();
  if (afterEvent === null)
    return stored
      .map((entry) => listedName(entry) ?? storedName(choice, entry))
      .join(", ");
  // The event's name can't end there, so what has no name is counted.
  const names = stored
    .map((entry) => listedName(entry) ?? choice.read(entry).label)
    .filter((name) => name !== null);
  const unnamed = stored.length - names.length;
  if (names.length === 0)
    return `${unnamed} ${unnamed === 1 ? afterEvent.one : choice.plural}`;
  return [...names, ...(unnamed === 0 ? [] : [`${unnamed} more`])].join(", ");
}

/** What to call a listed entry whose name the service has not given. */
function storedName(choice: ListedChoices, entry: string): string {
  const { key, label } = choice.read(entry);
  return shownLabel(label ?? "", key === null ? entry : choice.unnamed(key));
}

/** A filter's entries. A bot can propose a single one as plain text. */
function entriesOf(value: ParameterValue | undefined): readonly string[] {
  if (typeof value === "string") return value === "" ? [] : [value];
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === "string")
    : [];
}
