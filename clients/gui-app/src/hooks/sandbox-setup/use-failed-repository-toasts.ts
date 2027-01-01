import { useEffect } from "react";
import { toast } from "sonner";
import type { SandboxSetupFailedRepository } from "@traycer/protocol/host/sandbox-setup";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { tellFailedRepositoryOnce } from "@/stores/sandboxes/failed-repositories-told-store";

function failedRepositoryText({
  repository: { repo },
  reason,
}: SandboxSetupFailedRepository): string {
  switch (reason) {
    case "reconnect-needed":
      return `Couldn't download ${repo}. Reconnect GitHub in Settings.`;
    case "access-needed":
      return `Couldn't download ${repo}. Traycer doesn't have access to it on GitHub.`;
    case "conflict":
      return `Couldn't download ${repo}. A different folder is already in its place.`;
    case "interrupted":
      return `Couldn't download ${repo} from GitHub.`;
  }
}

/** What each sandbox last listed. Toasts outlive the chat that raised them. */
const listedByHost = new Map<string, ReadonlySet<string>>();

/**
 * Every chat on a sandbox hears the same failures, and hears them again when it
 * is opened or reconnects. Several can come at once, and the stack shows only
 * the front one, so each stays until it is closed or its cause is gone. Without
 * a list, as when this task is out of reach, nothing is known to be gone.
 */
export function useFailedRepositoryToasts(
  hostId: string,
  failures: readonly SandboxSetupFailedRepository[] | undefined,
): void {
  const { userId } = useSandboxSetupIdentity();
  useEffect(() => {
    if (userId === null || failures === undefined) return;
    const listed = new Set(failures.map(({ failureId }) => failureId));
    for (const failureId of listedByHost.get(hostId) ?? [])
      if (!listed.has(failureId)) toast.dismiss(failureId);
    listedByHost.set(hostId, listed);
    for (const failure of failures) {
      const { failureId } = failure;
      tellFailedRepositoryOnce(userId, failureId, () => {
        // The repository can have been downloaded before this window's turn.
        if (listedByHost.get(hostId)?.has(failureId) !== true) return;
        toast.error(failedRepositoryText(failure), {
          id: failureId,
          duration: Infinity,
        });
      });
    }
  }, [failures, hostId, userId]);
}
