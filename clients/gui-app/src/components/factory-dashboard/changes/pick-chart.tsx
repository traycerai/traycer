import { use, type ReactNode } from "react";
import { ChartChangesContext } from "@/components/factory-dashboard/changes/chart-changes-context";

/** Lies over a chart or a table while one is being picked to change. */
export function PickChart(props: {
  readonly widgetId: string;
  readonly title: string;
}): ReactNode {
  const picking = use(ChartChangesContext)?.picking ?? null;
  if (picking === null) return null;
  return (
    <button
      type="button"
      aria-label={`Change ${props.title}`}
      aria-pressed={picking.widgetId === props.widgetId}
      className="absolute -inset-1 z-10 cursor-pointer rounded-xl border border-dashed border-foreground/30 outline-none hover:border-foreground/60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-2 aria-pressed:border-solid aria-pressed:border-foreground"
      data-testid={`dashboard-pick-${props.widgetId}`}
      data-usage-export-exclude=""
      onClick={() => picking.onPick(props.widgetId, props.title)}
    />
  );
}
