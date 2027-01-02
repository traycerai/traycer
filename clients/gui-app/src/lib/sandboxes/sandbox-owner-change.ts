import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostOwnerAtPress,
  readHostOwner,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** The team a sandbox was chosen as; `null` for a person's own. */
function chosenTeamId(configuration: StageConfiguration): string | null {
  return configuration.kind === "team" && configuration.paysForOwn !== true
    ? configuration.teamId
    : null;
}

/**
 * Whether the sandbox a message waits for now belongs to another team than it
 * was chosen under. The stage keeps that choice from the press, before the
 * sandbox exists. A sandbox changes owner only by going to a team, so any
 * other answer, or none, is not a change.
 */
export function stagedSandboxOwnerChanged(
  stage: Pick<StagedSandbox, "createdHostId" | "target"> | null,
): boolean {
  if (stage === null || stage.createdHostId === null) return false;
  const now = readHostOwner(stage.createdHostId);
  return (
    now?.kind === "team" && now.id !== chosenTeamId(stage.target.configuration)
  );
}

/** The owner a message delivered from `stage` was pressed under. */
export function stagedSandboxOwner(
  stage: Pick<StagedSandbox, "createdHostId" | "target"> | null,
  userId: string | null,
): HostOwnerRead | null {
  if (stage === null || stage.createdHostId === null) return null;
  const now = hostOwnerAtPress(stage.createdHostId);
  if (now !== null && !stagedSandboxOwnerChanged(stage)) return now;
  const teamId = chosenTeamId(stage.target.configuration);
  if (teamId !== null) return { kind: "team", id: teamId };
  return userId === null ? null : { kind: "user", id: userId };
}

/** `stage` named under its sandbox's new team, for the draft to keep; `null` when that team has no name here. */
export function stageUnderNewOwner(stage: StagedSandbox): StagedSandbox | null {
  const { createdHostId } = stage;
  const entry =
    createdHostId === null ? null : readHostDirectoryEntry(createdHostId);
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) return null;
  const teamId = entry.owner?.id ?? entry.sandbox?.ownerTeamId ?? null;
  const teamName =
    (entry.owner?.kind === "team" ? entry.owner.name : null) ??
    entry.sandbox?.ownerTeamName ??
    null;
  if (teamId === null || teamName === null) return null;
  return {
    ...stage,
    target: {
      ...stage.target,
      configuration: { kind: "team", teamId, teamName },
    },
  };
}
