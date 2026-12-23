import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { RoutingDraft, RoutingStepKind } from "./routing-draft";

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  "extra-high": "Extra high",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

/** A model's own name for an effort level when it gives one, else ours. */
export function effortLabel(
  effort: string,
  model: GuiAgentModelOption | null,
): string {
  const named = model?.supportedReasoningEfforts.find(
    (option) => option.id === effort,
  );
  if (named !== undefined) return named.label;
  return Object.hasOwn(EFFORT_LABELS, effort) ? EFFORT_LABELS[effort] : effort;
}

export const STEP_LABELS: Readonly<
  Record<RoutingStepKind, { readonly long: string; readonly verb: string }>
> = {
  profile: {
    long: "Another account on the same provider",
    verb: "tries another account",
  },
  tier: { long: "The next model in the tier", verb: "tries the next model" },
  wait: { long: "Wait for the limit to reset", verb: "waits for the reset" },
};

/** The page's subtitle: what happens to a stopped chat, in the order set. */
export function routingSummary(draft: RoutingDraft): string {
  const lead = "When a limit or another problem stops your chat, Traycer";
  const verbs = draft.steps
    .filter((step) => step.on)
    .map((step) => STEP_LABELS[step.kind].verb);
  if (verbs.length === 0) return `${lead} notifies you.`;
  const sentence = verbs
    .join(", then ")
    .replace("account, then tries", "account, then")
    .replace("model, then tries", "model, then");
  return `${lead} ${sentence}.`;
}

export const MAX_WAIT_MINUTES: readonly number[] = [
  60, 180, 360, 720, 1440, 4320, 10_080,
];

export function waitLabel(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? "1 day" : `${String(days)} days`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hour" : `${String(hours)} hours`;
  }
  return minutes === 1 ? "1 minute" : `${String(minutes)} minutes`;
}
