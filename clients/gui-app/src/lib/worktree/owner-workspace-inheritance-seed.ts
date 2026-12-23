import type {
  WorktreeBinding,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  buildForkWorkspaceSeed,
  type ForkWorkspaceSeed,
} from "@/lib/worktree/fork-workspace-seed";

export function buildOwnerWorkspaceInheritanceSeed(input: {
  readonly binding: WorktreeBinding | null;
  readonly stagedIntent: WorktreeIntent | null;
  readonly hostId: string | null;
}): ForkWorkspaceSeed | null {
  const stagedIntent =
    input.binding === null || input.binding.entries.length === 0
      ? null
      : input.stagedIntent;
  const bindingSeed = buildForkWorkspaceSeed({
    binding: input.binding,
    stagedIntent,
    hostId: input.hostId,
  });
  return bindingSeed.intent === null ? null : bindingSeed;
}
