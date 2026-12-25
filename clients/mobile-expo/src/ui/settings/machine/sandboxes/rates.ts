import { sandboxBilledPriceField } from "@/components/hosts/sandbox-card-model";
import { sandboxCostTodayMc } from "@/lib/sandboxes/sandbox-balance";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import {
  awakeHourlyRate,
  formatSandboxCost,
  hourlyRate,
} from "@/lib/sandboxes/sandbox-strings";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

/** States billed by what they were entered from, which only a ledger knows. */
const BILLED_BY_ENTRY: ReadonlySet<string> = new Set([
  "suspending",
  "resuming",
  "stopping",
  "starting",
  "destroying",
]);

function rateNow(row: SandboxSummary, cost: SandboxCost | null): string | null {
  const price = row.priceMcPerHour;
  if (cost !== null) {
    if (cost.currentRateMillicreditsPerHour !== 0)
      return hourlyRate(cost.currentRateMillicreditsPerHour);
    return !row.frozen && price === null && row.state !== "creating"
      ? null
      : "Not billing";
  }
  if (row.frozen) return "Not billing";
  if (BILLED_BY_ENTRY.has(row.state)) return null;
  const field = sandboxBilledPriceField(row.state);
  if (field === null) return "Not billing";
  return price === null ? null : hourlyRate(price[field]);
}

/**
 * What a sandbox costs now, and today where that is the person's own to see.
 * Only their own Automations host can be free.
 */
export function headerCost(
  row: SandboxSummary,
  credits: SandboxPageConfiguration | null,
  cost: SandboxCost | null,
  now: number,
): { readonly rate: string | null; readonly today: string | null } {
  const pod = row.kind === "automation";
  const free =
    pod && credits?.kind === "personal" && row.priceMcPerHour === null;
  const own = pod ? credits?.kind === "personal" : credits?.kind !== "team";
  const charged = own ? cost : null;
  return {
    rate: free ? "Free" : rateNow(row, charged),
    today:
      charged === null
        ? null
        : free
          ? "Free today"
          : `${formatSandboxCost(sandboxCostTodayMc(charged, now))} today`,
  };
}

/** The rate it is not at now: what waking it costs, or what resting does. */
export function otherRate(
  row: SandboxSummary,
): { readonly label: string; readonly value: string } | null {
  const price = row.priceMcPerHour;
  if (
    price === null ||
    row.state === "destroyed" ||
    BILLED_BY_ENTRY.has(row.state)
  )
    return null;
  const field = sandboxBilledPriceField(row.state);
  return field === "suspendedMc" || field === "stoppedMc"
    ? {
        label: "Awake rate",
        value: awakeHourlyRate(price.awakeMc, price.offer ?? null),
      }
    : {
        label: "Storage rate",
        value: hourlyRate(Math.max(price.suspendedMc, price.stoppedMc)),
      };
}
