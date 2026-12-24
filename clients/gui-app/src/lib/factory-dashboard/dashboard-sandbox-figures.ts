import { NO_FIGURE } from "@/lib/factory-dashboard/factory-metric-value";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";

/** A sandbox charge, or a dash where it is not known. */
export function sandboxCharge(millicredits: number | null | undefined): string {
  return millicredits === null || millicredits === undefined
    ? NO_FIGURE
    : formatSandboxMillicredits(millicredits);
}

/** Time awake or suspended, or a dash where it is not known. */
export function sandboxMinutes(value: number | null | undefined): string {
  return value === null || value === undefined
    ? NO_FIGURE
    : formatSandboxUsageMinutes(value);
}
