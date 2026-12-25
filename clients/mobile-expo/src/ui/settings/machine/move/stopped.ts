import { useState } from "react";
import {
  MOVE_DIAGNOSTICS_FILE_NAME,
  moveDiagnosticsExport,
} from "@/components/settings/move/move-diagnostics-export";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { shareText } from "../../../../native/files";
import { toast } from "../../../shell/toast";
import { rpc, type Remote } from "../../controls";
import { useShareDiagnostics } from "../details";
import { sayFailed } from "../hosts/failed";
import type { Answer } from "../hosts/live";

/** What a stopped move offers: Retry, and its diagnostics to share. */
export function useStoppedMove({
  remote,
  subject,
  reread,
}: {
  remote: Remote | null;
  /** The computer's own configuration, whose diagnostics cover the move. */
  subject: DetailsSubject | null;
  reread: () => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const details = useShareDiagnostics();
  const serves = (
    method: "environment.setup.retry" | "environment.setup.attempts",
  ) => remote !== null && remote.unaryVersion(method) !== null;

  const retry = async (from: Remote) => {
    setRetrying(true);
    try {
      await rpc(from, "environment.setup.retry", {});
      await reread();
    } catch (error) {
      sayFailed(error, "Couldn't retry the move.");
    } finally {
      setRetrying(false);
    }
  };
  const shareMove = async (
    from: Remote,
    status: Answer<"environment.status">,
  ) => {
    setExporting(true);
    try {
      const attempts = serves("environment.setup.attempts")
        ? (await rpc(from, "environment.setup.attempts", {})).attempts
        : null;
      await shareText({
        name: MOVE_DIAGNOSTICS_FILE_NAME,
        text: JSON.stringify(
          moveDiagnosticsExport(status, attempts, Date.now()),
          null,
          2,
        ),
      });
    } catch (error) {
      if (error instanceof Error)
        toast({ message: error.message, tone: "error" });
    } finally {
      setExporting(false);
    }
  };
  return {
    retrying,
    retry:
      remote !== null && serves("environment.setup.retry")
        ? () => void retry(remote)
        : null,
    exporting: exporting || details.sharing,
    share: (status: Answer<"environment.status">, title: string) => {
      if (subject !== null) void details.share(subject, title);
      else if (remote !== null) void shareMove(remote, status);
    },
  };
}
