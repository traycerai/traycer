import { hostChoiceOwner } from "@/components/settings/host-scope/host-choice-consequence";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";

/**
 * Whose sandboxes and computers a task uses: a person's task the person's own,
 * a team's task that team's. `teamId` is the owning team, `null` for a person.
 */
export type TaskSandboxScope =
  /** No task yet: it takes the owner of the host it starts on. */
  | { readonly kind: "any" }
  /** The task's access list is being read. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly teamId: string | null }
  /** The access list cannot be read; `teamId` is the owner a task list names. */
  | { readonly kind: "unknown"; readonly teamId: string | null };

/** The team that owns the task; `null` when a person does. */
export function owningTeamIdOf(view: EpicCollaboratorsView): string | null {
  const { ownerTeam } = view;
  if (ownerTeam?.role === "owner") return ownerTeam.teamId;
  // A team's task created on a person's own computer has no environment row:
  // the team is its one owner, and no person is.
  if (view.directUsers.some((user) => user.role === "owner")) return null;
  return view.teams.find((team) => team.role === "owner")?.teamId ?? null;
}

/** Whether a new sandbox in `configuration` may be offered for the task. */
export function scopeTakesConfiguration(
  scope: TaskSandboxScope,
  configuration: StageConfiguration,
): boolean {
  if (scope.kind === "any") return true;
  if (scope.kind === "pending") return false;
  return (
    scope.teamId ===
    (configuration.kind === "personal" ? null : configuration.teamId)
  );
}

/** Whether the task may use `host`: one of its owner's. */
export function scopeTakesHost(
  scope: TaskSandboxScope,
  host: HostScopeOption,
): boolean {
  // A pick stands once made, so none is offered before the owner is read.
  if (scope.kind === "pending") return false;
  if (scope.kind !== "known") return true;
  const owner = hostChoiceOwner(host);
  switch (owner.kind) {
    case "team":
      return owner.id === null || owner.id === scope.teamId;
    case "user":
      return scope.teamId === null;
    case "unknown":
      return true;
  }
}
