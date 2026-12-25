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
  triggerServiceForm,
  knownChoice,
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
  /** The name of an entry of the filter the service lists, where it is read. */
  readonly listedName: (entry: string) => string | null;
}): readonly string[] {
  const { binding, descriptor, place } = input;
  const events = new Map<string, string[]>();
  for (const trigger of binding.triggers) {
    const definition = descriptor.triggers.find(
      ({ kind }) => kind === trigger.kind,
    );
    if (definition?.addressesBot === true) continue;
    const filter = filterLines({
      provider: binding.provider,
      keys: saidParameters(definition?.parameters ?? [], trigger).map(
        ({ key }) => key,
      ),
      parameters: trigger.parameters,
      listedName: input.listedName,
    }).join(" · ");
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

/**
 * The filters of a rule a bot proposed, in the words {@link triggerLines} has
 * for them once it is a trigger. Its service can't be asked for names here.
 */
export function proposedFilterWords(
  provider: ConnectorProviderId | null,
  { kind, parameters }: TriggerDraft,
): readonly string[] {
  const offered = Object.entries(triggerServiceForm(provider).choices).flatMap(
    ([key, { events }]) => (events.includes(kind) ? [key] : []),
  );
  const stored = Object.keys(parameters);
  // A rule may filter by something the form no longer offers. To say "Any"
  // of what it does offer would then be wrong.
  const filtersByOther =
    stored.length > 0 && !offered.some((key) => stored.includes(key));
  return filterLines({
    provider,
    keys: filtersByOther ? stored : [...new Set([...offered, ...stored])],
    parameters,
    listedName: () => null,
  });
}

/** Each filter of a rule in its own words, those that filter nothing left out. */
function filterLines(input: {
  readonly provider: ConnectorProviderId | null;
  readonly keys: readonly string[];
  readonly parameters: TriggerDraft["parameters"];
  readonly listedName: (entry: string) => string | null;
}): readonly string[] {
  const { provider, keys, parameters, listedName } = input;
  return keys
    .map((key) =>
      filterWords(
        provider,
        key,
        Object.hasOwn(parameters, key) ? parameters[key] : undefined,
        listedName,
      ),
    )
    .filter((words) => words !== null);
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
  if (stored.length === 0) return choice.any;
  return stored
    .map((entry) => listedName(entry) ?? storedName(choice, entry))
    .join(", ");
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
