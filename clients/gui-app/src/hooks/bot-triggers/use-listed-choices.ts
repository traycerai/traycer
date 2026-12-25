import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import type { ListedChoices } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
  useNextPages,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import type { TriggerCountSource } from "@/hooks/bot-triggers/use-trigger-counts";

/** The choices a service lists for a filter, read to the last page. */
export function useListedChoices(
  source: TriggerCountSource,
  choices: ListedChoices,
  enabled: boolean,
): BotTriggerScopeOptions {
  const list = useBotTriggerScopeOptions({
    ...source,
    scopeKind: choices.scopeKind,
    enabled,
  });
  useNextPages(list, true);
  return list;
}

export type StoredChoice = {
  /** The entry as it is stored. */
  readonly stored: string;
  /** The name it was chosen by; null where only its key was stored. */
  readonly label: string | null;
  /** The listed choice it stands for. */
  readonly option: BotTriggerScopeOption | null;
  /** The whole list was read, and it isn't in it. */
  readonly gone: boolean;
};

/** What a filter offers a trigger, and what its stored entries stand for. */
export type ChoicesAtPlace = {
  /**
   * The choices that touch the trigger's place, and every ticked one, which
   * could not be taken off otherwise. Null until the whole list is read.
   */
  readonly shown: BotTriggerScopeOptions["whole"];
  readonly entries: readonly StoredChoice[];
};

export function choicesAtPlace(
  choices: ListedChoices,
  stored: readonly string[],
  whole: BotTriggerScopeOptions["whole"],
  scopeKey: string | null,
): ChoicesAtPlace {
  if (whole === null)
    return { shown: null, entries: storedChoices(choices, stored, null) };
  const near = whole.filter((option) => touches(option, scopeKey));
  // One stored by name alone means the near one of that name first.
  const entries = storedChoices(choices, stored, [...near, ...whole]);
  return {
    shown: whole.filter(
      (option) =>
        near.includes(option) ||
        entries.some((entry) => entry.option === option),
    ),
    entries,
  };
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

/** The projects of a choice, where its name alone doesn't tell it from another. */
export function projectsNote(
  option: BotTriggerScopeOption,
  shown: readonly BotTriggerScopeOption[],
): string | null {
  const { label, projects } = option;
  if (projects === undefined || projects.length === 0) return null;
  return shown.some((other) => other !== option && other.label === label)
    ? projects.map(({ name }) => name).join(", ")
    : null;
}

/**
 * What the entries of a stored filter stand for. One stored by name alone
 * stands for the first choice of that name.
 */
function storedChoices(
  choices: ListedChoices,
  stored: readonly string[],
  whole: BotTriggerScopeOptions["whole"],
): readonly StoredChoice[] {
  return stored.map((entry) => {
    const { key, label } = choices.read(entry);
    const option =
      whole?.find((item) =>
        key === null ? item.label === label : item.key === key,
      ) ?? null;
    return {
      stored: entry,
      label: option?.label ?? label,
      option,
      gone: whole !== null && option === null,
    };
  });
}
