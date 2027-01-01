import { useEffect, useId, useState } from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import type {
  TraycerRemoved,
  TraycerUninstallResult,
} from "@traycer-clients/shared/platform/runner-host";
import { useRunnerHostInstalledRecordQuery } from "@/hooks/runner/use-runner-host-installed-record-query";
import { useRunnerHostRemovalStateQuery } from "@/hooks/runner/use-runner-host-removal-state-query";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useLocalHostForegroundRun } from "@/hooks/host/use-local-host-foreground-run";
import { useRunnerUninstallTraycer } from "@/hooks/runner/use-runner-uninstall-traycer-mutation";
import { HOST_FOREGROUND_REMOVE_TRAYCER_REASON } from "@/lib/host/host-lifecycle-copy";

export interface TraycerRemoval {
  readonly uninstall: UseMutationResult<TraycerUninstallResult, Error, void>;
  /**
   * What the last removal that RAN left; a `declined` one removed nothing. A
   * retry keeps it while it runs, and when it fails or is declined.
   */
  readonly removed: TraycerRemoved | null;
  /**
   * THIS machine's host was started in a terminal: removing Traycer would stop
   * a run this app did not start, and the CLI refuses it. Withheld with the
   * reason on every control that removes: the one that asks, its confirm (a
   * run that began under an open dialog) and the incomplete state's retry.
   */
  readonly blockedReason: string | null;
  readonly reasonId: string;
  readonly canEdit: boolean;
  readonly canEditNow: () => boolean;
}

// Reopening after a crash carries no proof of which steps finished.
const interruptedRemoval: TraycerRemoved = {
  kind: "incomplete",
  removedHost: false,
  deregisteredService: false,
  removedLoginItem: false,
  serviceRegistrationRetained: null,
  serviceWarning: null,
};

// The desktop saves a removal as complete only once the host is gone.
const finishedRemoval: TraycerRemoved = {
  kind: "removed",
  removedHost: true,
  deregisteredService: true,
  removedLoginItem: true,
  serviceRegistrationRetained: false,
  serviceWarning: null,
};

/** What the saved state says of a removal this view did not run. */
function useSavedRemoval(enabled: boolean): TraycerRemoved | null {
  const saved = useRunnerHostRemovalStateQuery({ enabled }).data;
  const finished =
    saved?.removedByUser === true && saved.removalIncomplete !== true;
  // A host installed from a terminal leaves the saved state as it was.
  const installed = useRunnerHostInstalledRecordQuery({
    enabled: enabled && finished,
  }).data;
  if (saved?.removalIncomplete) return interruptedRemoval;
  return finished && installed === null ? finishedRemoval : null;
}

/** Uninstalling Traycer from this computer, over the local CLI bridge. */
export function useTraycerRemoval(canEdit: boolean): TraycerRemoval {
  const canEditNow = useLiveFlag(canEdit);
  const uninstall = useRunnerUninstallTraycer();
  const saved = useSavedRemoval(canEdit);
  const blockedReason = useLocalHostForegroundRun()
    ? HOST_FOREGROUND_REMOVE_TRAYCER_REASON
    : null;
  const [removed, setRemoved] = useState<TraycerRemoved | null>(null);
  // Adjusted during render: the mutation forgets its answer when a retry starts.
  if (
    uninstall.isSuccess &&
    uninstall.data.kind !== "declined" &&
    uninstall.data !== removed
  ) {
    setRemoved(uninstall.data);
  }
  return {
    uninstall,
    removed: removed ?? saved,
    blockedReason,
    reasonId: useId(),
    canEdit,
    canEditNow,
  };
}

/**
 * An open confirm for a verb the person may no longer use. Closed for good,
 * not only hidden, so it never comes back by itself with the permission.
 */
export function useRemovalConfirmOpen(
  open: boolean,
  allowed: boolean,
  onOpenChange: (open: boolean) => void,
): boolean {
  const withdrawn = open && !allowed;
  useEffect(() => {
    if (withdrawn) onOpenChange(false);
  }, [withdrawn, onOpenChange]);
  return open && allowed;
}
