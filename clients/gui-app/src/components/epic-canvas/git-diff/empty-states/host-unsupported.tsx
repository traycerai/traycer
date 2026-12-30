import { AlertCircle } from "lucide-react";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useHostEntryResolution } from "@/components/settings/host-scope/use-settings-host-entry";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";

function UpdateHostButton({ hostId }: { readonly hostId: string }) {
  const { openSettings } = useSystemTabModalActions();
  const { outcome } = useHostEntryResolution(hostId);
  return (
    <Button
      variant="outline"
      size="sm"
      className="w-fit"
      disabled={outcome === null}
      onClick={() => {
        // An unplaced host would send Updates to the previous selection.
        const target =
          outcome?.kind === "complete" ? outcome.host.hostId : null;
        openSettings({
          section: "host",
          resetToGeneral: false,
          tab: target === null ? null : "updates",
          draft: null,
          hostId: target,
        });
      }}
    >
      Update Traycer Host
    </Button>
  );
}

export function HostUnsupported(props: {
  readonly reason: string;
  readonly hostId: string | null;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-stretch bg-background p-4">
      <div
        role="alert"
        className="flex flex-col gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-destructive"
      >
        <div className="flex gap-3">
          <AlertCircle className="mt-0.5 size-5 shrink-0" />
          <div className="flex-1">
            <h2 className="font-semibold">Git panel unavailable</h2>
            <p className="mt-2 text-sm">{props.reason}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {props.hostId === null ? null : (
            <UpdateHostButton hostId={props.hostId} />
          )}
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Git panel unavailable",
              message: "The Git panel is not supported by the current host.",
              code: null,
              source: "Git changes",
            })}
            presentation="text"
            className={undefined}
          />
        </div>
      </div>
    </div>
  );
}
