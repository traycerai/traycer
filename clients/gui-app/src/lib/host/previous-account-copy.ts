import {
  previousAccountCounts,
  previousAccountSummary,
  settingsCountWords,
  signInsCountWords,
  type PreviousAccountCounts,
  type PreviousAccountHeld,
} from "@traycer-clients/shared/host-client/previous-account-words";
import type { HostHealth } from "@/components/settings/host-scope/host-health";
import { providerDisplayName } from "@/lib/provider-ordering";

export function previousAccountCountsInApp(
  held: PreviousAccountHeld,
): PreviousAccountCounts {
  return previousAccountCounts(held, providerDisplayName);
}

/** "[n] settings and [n] sign-ins in [agents]" */
export function previousAccountCardLine(held: PreviousAccountHeld): string {
  return previousAccountSummary(previousAccountCountsInApp(held));
}

/** Settings › Host › Overview's line for a held computer. */
export function previousAccountOverviewLine(
  hostName: string,
  held: PreviousAccountHeld,
): string {
  const counts = previousAccountCountsInApp(held);
  return `Previous account's settings are still on ${hostName}: ${settingsCountWords(counts.settings)} and ${signInsCountWords(counts.signIns)}.`;
}

/**
 * The health a held computer shows in Settings › Host: it answers, but serves
 * nobody until the previous account's settings are removed.
 */
export function notStartedHealth(health: HostHealth): HostHealth {
  return {
    ...health,
    label: "Not started",
    detail: null,
    tone: "warn",
    live: false,
  };
}
