import {
  ALL_SCOPE,
  shownLabel,
  unnamedPlace,
} from "@/hooks/bot-triggers/bot-trigger-model";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ListedChoices } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerWholeOptions,
  useNextPages,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import type { TriggerCountSource } from "@/hooks/bot-triggers/use-trigger-counts";

/** The choices a service lists for a filter, read to the last page. */
export function useListedChoices(
  source: TriggerCountSource,
  scopeKind: string,
  enabled: boolean,
  rereads: boolean,
): BotTriggerScopeOptions {
  const list = useBotTriggerWholeOptions({
    ...source,
    scopeKind,
    enabled,
    rereads,
  });
  useNextPages(list, true);
  return list;
}

export type StoredChoice = {
  /** The entry as it is stored. */
  readonly stored: string;
  /** The name it was chosen by, or has now; null where only its key was stored. */
  readonly label: string | null;
  /** The listed choice it stands for. */
  readonly option: BotTriggerScopeOption | null;
  /** The choices it stands for by its ids, now that its name isn't listed. */
  readonly renamed: readonly BotTriggerScopeOption[];
  /** The whole list was read, and it isn't in it. */
  readonly gone: boolean;
};

/** What a filter offers a trigger, and what its stored entries stand for. */
export type ChoicesAtPlace = {
  /** The choices that touch the trigger's place. Null like `shown`. */
  readonly near: BotTriggerScopeOptions["whole"];
  /**
   * The choices that touch the trigger's place, and every ticked one, which
   * could not be taken off otherwise. Null until the whole list is read.
   */
  readonly shown: BotTriggerScopeOptions["whole"];
  readonly entries: readonly StoredChoice[];
};

export function choicesAtPlace(input: {
  readonly choices: ListedChoices;
  readonly stored: readonly string[];
  readonly storedIds: readonly string[];
  readonly whole: BotTriggerScopeOptions["whole"];
  readonly scopeKey: string | null;
}): ChoicesAtPlace {
  const { choices, stored, storedIds, whole, scopeKey } = input;
  if (whole === null)
    return {
      near: null,
      shown: null,
      entries: stored.map((entry) => storedChoice(choices, entry, null, [])),
    };
  const near = whole.filter((option) => touches(option, scopeKey));
  const missing = stored.filter(
    (entry) => namedChoice(choices, entry, near) === null,
  );
  const renamed = near.filter(
    (option) =>
      option.ids?.some((id) => storedIds.includes(id)) === true &&
      !stored.some((entry) => namedChoice(choices, entry, [option]) !== null),
  );
  const entries = stored.map((entry) =>
    storedChoice(
      choices,
      entry,
      // One stored by name alone means the near one of that name first.
      [...near, ...whole],
      shareOf(renamed, missing.indexOf(entry), missing.length),
    ),
  );
  return {
    near,
    shown: whole.filter((option) => {
      const entry = entries.find(
        (item) => item.option === option || item.renamed.includes(option),
      );
      // Several choices behind one entry are one line, under that entry.
      return entry === undefined
        ? near.includes(option)
        : entry.option === option;
    }),
    entries,
  };
}

/**
 * The ids don't say which name they were stored for, so renamed choices are
 * dealt out in order, and the last name takes those left.
 */
function shareOf(
  renamed: readonly BotTriggerScopeOption[],
  index: number,
  count: number,
): readonly BotTriggerScopeOption[] {
  if (index === -1) return [];
  return renamed.slice(index, index === count - 1 ? undefined : index + 1);
}

/** Ticked entries as they are stored now: a renamed one under today's names. */
export function entriesToday(
  choices: ListedChoices,
  entries: readonly StoredChoice[],
  ticked: readonly string[],
): readonly string[] {
  const today = ticked.flatMap((value) => {
    const renamed =
      entries.find(({ stored }) => stored === value)?.renamed ?? [];
    return renamed.length === 0 ? [value] : renamed.map(choices.store);
  });
  return [...new Set(today)];
}

/** A choice the service ties to no project touches every place. */
function touches(
  { projects }: BotTriggerScopeOption,
  scopeKey: string | null,
): boolean {
  return (
    scopeKey === null ||
    scopeKey === ALL_SCOPE ||
    projects === undefined ||
    projects.length === 0 ||
    projects.some(({ key }) => key === scopeKey)
  );
}

/** What a choice is called on screen. */
export function choiceLabel(
  choices: ListedChoices,
  { key, label }: BotTriggerScopeOption,
): string {
  return shownLabel(label, choices.unnamed(key));
}

/** The projects of a choice, where its name alone doesn't tell it from another. */
export function projectsNote(
  provider: ConnectorProviderId,
  choices: ListedChoices,
  option: BotTriggerScopeOption,
  shown: readonly BotTriggerScopeOption[],
): string | null {
  const { projects } = option;
  if (projects === undefined || projects.length === 0) return null;
  const label = choiceLabel(choices, option);
  return shown.some(
    (other) => other !== option && choiceLabel(choices, other) === label,
  )
    ? projects
        .map(({ key, name }) => shownLabel(name, unnamedPlace(provider, key)))
        .join(", ")
    : null;
}

/** The first choice an entry names. */
function namedChoice(
  choices: ListedChoices,
  entry: string,
  options: readonly BotTriggerScopeOption[],
): BotTriggerScopeOption | null {
  const { key, label } = choices.read(entry);
  return (
    options.find((item) =>
      key === null ? sameName(choices, item.label, label) : item.key === key,
    ) ?? null
  );
}

/** What an entry of a stored filter stands for. `whole` is null until read. */
function storedChoice(
  choices: ListedChoices,
  entry: string,
  whole: BotTriggerScopeOptions["whole"],
  renamed: readonly BotTriggerScopeOption[],
): StoredChoice {
  if (renamed.length > 0)
    return {
      stored: entry,
      label: renamed.map((option) => choiceLabel(choices, option)).join(", "),
      option: renamed.length === 1 ? renamed[0] : null,
      renamed,
      gone: false,
    };
  const { label } = choices.read(entry);
  const option = whole === null ? null : namedChoice(choices, entry, whole);
  return {
    stored: entry,
    label: label === null ? null : connectorHeaderLabel(label) || null,
    option,
    renamed,
    gone: whole !== null && option === null,
  };
}

function sameName(
  { ignoresCase }: ListedChoices,
  listed: string,
  stored: string | null,
): boolean {
  return ignoresCase
    ? listed.toLowerCase() === stored?.toLowerCase()
    : listed === stored;
}
