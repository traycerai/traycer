import {
  useSandboxSetupBuilds,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import {
  useIsRunningSetupSandbox,
  useRunningSetupSandboxes,
  useSetupSandboxHere,
} from "@/hooks/sandbox-setup/use-sandbox-setup-sandboxes";
import type {
  SandboxSetupOs,
  SandboxSetupVersion,
} from "./sandbox-setup-account";
import {
  sandboxSetupUsualBuild,
  sandboxSetupUsualWords,
  type SandboxSetupBuildRun,
} from "./sandbox-setup-image-status";
import {
  sandboxSetupHasPackages,
  sandboxSetupRunningChanges,
  sandboxSetupRunningWords,
  type SandboxSetupRunningChanges,
  type SandboxSetupToolsCard,
} from "./sandbox-setup-tool-changes";

/** What saving a proposal sets off. */
export interface SandboxSetupSaveFacts {
  readonly os: SandboxSetupOs;
  /** Whether the viewer saves it, rather than sending it to someone who can. */
  readonly saves: boolean;
  /** `null` when no image has been built to go by. */
  readonly usual: SandboxSetupBuildRun | null;
  /** How many sandboxes it reaches; `null` when that is not known. */
  readonly running: number | null;
  /** Words for the one the proposal was written on, while it is running. */
  readonly writtenOn: string | null;
  readonly changes: SandboxSetupRunningChanges;
  readonly packages: boolean;
}

export interface SandboxSetupRunningChangesInput {
  readonly environmentId: string;
  readonly setup: SandboxSetupVersion | null;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
}

/** What `setup` does to running sandboxes: unknown until both are read. */
export function useSandboxSetupRunningChanges(
  input: SandboxSetupRunningChangesInput,
): SandboxSetupRunningChanges {
  const { environmentId, setup, inUseId } = input;
  const inUse = useSandboxSetupVersion(environmentId, inUseId).data?.version;
  if (setup === null) return { kind: "unknown" };
  let inUseCard: SandboxSetupToolsCard | null | undefined;
  if (inUseId === null) inUseCard = null;
  else if (inUse !== undefined && "content" in inUse)
    inUseCard = inUse.content.card;
  return sandboxSetupRunningChanges(setup.content.card, inUseCard);
}

export function useSandboxSetupSaveFacts(input: {
  readonly environmentId: string;
  readonly os: SandboxSetupOs;
  readonly proposed: SandboxSetupVersion | null;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
  readonly saves: boolean;
  /** Who sent it to the viewer; `null` for a proposal nobody sent them. */
  readonly receivedFrom: string | null;
}): SandboxSetupSaveFacts | null {
  const { environmentId, os, proposed, inUseId, receivedFrom } = input;
  const sourceHostId = proposed?.sourceHostId ?? null;
  const builds = useSandboxSetupBuilds(
    environmentId,
    os !== "macos" && proposed !== null,
  );
  const changes = useSandboxSetupRunningChanges({
    environmentId,
    setup: proposed,
    inUseId,
  });
  const running = useRunningSetupSandboxes({ environmentId, os }) ?? null;
  const here = useSetupSandboxHere({ environmentId, os });
  const theirs = useIsRunningSetupSandbox(
    { environmentId, os },
    receivedFrom === null ? null : sourceHostId,
  );
  if (proposed === null) return null;
  let writtenOn: string | null = null;
  if (theirs) writtenOn = `${receivedFrom}'s`;
  else if (receivedFrom === null && here !== null && here === sourceHostId)
    writtenOn = "this one";
  return {
    os,
    saves: input.saves,
    usual: sandboxSetupUsualBuild(builds.data ?? [], os),
    running,
    writtenOn,
    changes,
    packages: sandboxSetupHasPackages(proposed.content.card),
  };
}

/** What saving costs, in one line. */
export function sandboxSetupSaveCost(facts: SandboxSetupSaveFacts): string {
  if (facts.os === "macos") return "Saving is free.";
  const image =
    facts.usual === null
      ? "Builds an image."
      : `Builds an image: ${sandboxSetupUsualWords(facts.usual)}.`;
  const running = sandboxSetupRunningWords(facts.changes);
  return facts.running === 0 || running === null
    ? image
    : `${image} Running sandboxes then ${running}.`;
}
