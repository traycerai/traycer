import { TriangleAlert } from "lucide-react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";

export type SnapshotError = {
  readonly code: string | null;
  readonly message: string;
};

export function GitSnapshotErrorBanner(props: {
  readonly error: SnapshotError;
}) {
  return (
    <div
      role="alert"
      className="mx-2 mt-1.5 flex shrink-0 items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-ui-xs text-warning-foreground"
      data-testid="git-snapshot-error-banner"
    >
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {props.error.message || "Could not refresh git changes"}
      </span>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Could not refresh git changes",
          message: "The Git changes snapshot could not be refreshed.",
          code: props.error.code,
          source: "Git changes",
        })}
        presentation="icon"
        variant="warning-ghost"
        className="-my-1 shrink-0"
      />
    </div>
  );
}
