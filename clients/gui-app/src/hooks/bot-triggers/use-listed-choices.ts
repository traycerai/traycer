import { useEffect, useEffectEvent } from "react";
import type { ListedChoices } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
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
  const nextPage = list.hasMore && !list.loadingMore && !list.moreFailed;
  const readNextPage = useEffectEvent(() => void list.loadMore());
  useEffect(() => {
    if (nextPage) readNextPage();
  }, [nextPage]);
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

/**
 * What the entries of a stored filter stand for. One stored by name alone
 * stands for the choice of that name.
 */
export function storedChoices(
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
