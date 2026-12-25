import type { FactoryDashboardV2 } from "@traycer/protocol/host/factory-dashboard";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import type { AskForm } from "./form";
import type { DashboardWrites } from "./writes";

/**
 * How the form reaches an agent. By `request` there are previews to keep and
 * changes to undo too. A computer from before requests has the words put in
 * the agent's chat as a `draft`, for Work, the one tab an agent can change
 * there. `null` for one who may not ask.
 */
export type AsksBy = "request" | "draft" | null;

/** What everything about a change to the open tab reads. */
export interface ChangeSurface {
  readonly dashboard: FactoryDashboardV2;
  readonly open: DashboardRowTab;
  readonly form: AskForm;
  readonly writes: DashboardWrites;
  readonly asksBy: AsksBy;
  readonly windowDays: number;
  /** The person may change a chart on their own. */
  readonly canEdit: boolean;
}
