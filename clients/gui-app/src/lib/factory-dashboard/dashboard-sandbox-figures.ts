import { NO_FIGURE } from "@/lib/factory-dashboard/factory-metric-value";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import type { TaskSandboxView } from "@/hooks/usage-analytics/use-task-sandbox-view";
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

export const SANDBOX_USAGE_UNAVAILABLE = "Sandbox usage unavailable.";

/** Why the total is missing or not the whole of it; `null` when it is whole. */
export function sandboxTotalNote(view: TaskSandboxView): string | null {
  if (view.unavailable && !view.loading) return SANDBOX_USAGE_UNAVAILABLE;
  return view.catchingUp ? "Sandbox charges are still catching up." : null;
}
