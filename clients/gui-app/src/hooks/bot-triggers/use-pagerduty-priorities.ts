import {
  NO_PRIORITY,
  type TriggerChoice,
} from "@/hooks/bot-triggers/trigger-form-services";
import { useBotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";
import type { TriggerCountSource } from "@/hooks/bot-triggers/use-trigger-counts";

export type PagerDutyPriorities = {
  /** As PagerDuty orders them, then "No priority"; null when they can't be read. */
  readonly items: readonly TriggerChoice[] | null;
  readonly loading: boolean;
};

/**
 * The priorities of a PagerDuty account by name. An account's plan or the
 * connected person's role can keep them from being read.
 */
export function usePagerDutyPriorities(
  source: TriggerCountSource,
  enabled: boolean,
): PagerDutyPriorities {
  const { status, options } = useBotTriggerScopeOptions({
    ...source,
    scopeKind: "priority",
    enabled: enabled && source.provider === "pagerduty",
  });
  return {
    items:
      options.length === 0
        ? null
        : [
            ...options.map(({ key, label }) => ({ value: key, label })),
            NO_PRIORITY,
          ],
    loading: status === "loading",
  };
}
