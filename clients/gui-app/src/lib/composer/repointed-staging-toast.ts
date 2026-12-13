import { toast } from "sonner";

// Worktree and branch choices belong to the original computer. Only a
// reset of those choices calls for a warning before the next send.
export function toastRepointedStagingReset(hostLabel: string): void {
  toast.info(
    `Worktree and branch choices were reset for ${hostLabel} — check the folder before sending.`,
  );
}
