import type { FocusAgentRow } from "@/lib/home-focus/focus-model";

/**
 * What a Home row calls the two things it names but cannot always know: a task
 * with no title, and an agent in a task no tile in this window has open.
 *
 * Both views and both densities read these, and so does the Tasks view's nested
 * agent list, so they live beside the model rather than inside one view's
 * component module.
 */

const UNTITLED_TASK = "Untitled task";

export function focusTaskTitleOf(title: string | null): string {
  return title ?? UNTITLED_TASK;
}

/**
 * What Home calls an agent's activity tier wherever it prints one: the status
 * cell, the cold task's summary, the Stop-all list.
 *
 * The wire word for the mid-turn tier is `turn`, and the `FocusAgentRow.tier`
 * union keeps it - but `● turn` on a row read as a noun with no verb, and the
 * user asked for `running`. `background` stays as it is: it matches the
 * Background panel, the background chip and the `N bg` badge, all of which the
 * reader already knows. One helper so the word cannot drift between the three
 * places that say it.
 */
const AGENT_TIER_WORDS: Readonly<Record<FocusAgentRow["tier"], string>> = {
  turn: "running",
  background: "background",
};

export function focusTierWord(tier: FocusAgentRow["tier"]): string {
  return AGENT_TIER_WORDS[tier];
}

export function focusAgentDisplayName(agent: FocusAgentRow): string {
  return agent.title ?? "Agent";
}
