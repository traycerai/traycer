import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentInvitationsQuery } from "@/hooks/environment/use-environment-invitations";
import { useConfigurationSource } from "./configuration-source";
import { useListedTeam } from "./use-listed-team";

/**
 * The picker and its pages name the same account-scoped configuration: a
 * team by its label, and the person's own configuration as "Personal", as
 * the dropdown names it. A pick no membership carries has no name here —
 * `useInvitedTeamName` is the one place that looks further, and only where a
 * missing name costs something.
 */
export function usePickedTeamLabel(environmentId: string): string | null {
  const query = useEnvironmentListQuery(true);
  const entry = query.data?.environments.find(
    (row) => row.environmentId === environmentId,
  );
  if (entry === undefined) return null;
  return entry.ownerKind === "user" ? "Personal" : entry.label;
}

/** In place of a picked team's name, where that can't be read. */
export const TEAM_UNAVAILABLE = "Unavailable";

/** A picked team as the picker names it. */
type PickedTeamLabel =
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "loading" }
  /** The list answered without the team, or could not be read. */
  | { readonly kind: "unavailable" };

/**
 * What the picker says for a team pick, `null` for none. Billing, Usage and the
 * Environments page keep a pick whose team is gone, and the picker says so; the
 * other Environment pages move it to Personal.
 */
export function usePickedTeam(
  environmentId: string | null,
): PickedTeamLabel | null {
  const team = useListedTeam(
    environmentId === null ? null : { teamId: null, environmentId },
    null,
  );
  switch (team?.state) {
    case undefined:
      return null;
    case "listed":
      return { kind: "named", name: team.row.label };
    case "loading":
    case "off":
      return { kind: "loading" };
    case "missing":
    case "failed":
      return { kind: "unavailable" };
  }
}

/**
 * The name a team that has only INVITED the person goes by: it is in no
 * membership list, so without this the picker's trigger has nothing to draw
 * for a pick made before a removal and re-invitation, and sits on a spinner.
 *
 * It is a hook of its own, and the trigger mounts it only on the render where
 * the membership list came back without a name, because the read behind it is
 * account-wide. Mounted beside every label instead, it would put that request
 * on essentially every Settings visit, for everyone, invited or not.
 */
export function useInvitedTeamName(environmentId: string): string | null {
  const invitations = useEnvironmentInvitationsQuery();
  return (
    invitations.data?.invitations.find(
      (invitation) => invitation.environmentId === environmentId,
    )?.teamName ?? null
  );
}

/**
 * The name a cloud-read page calls its configuration: "Personal" from the
 * source itself, or the team's label once the membership list names it.
 */
export function useConfigurationName(): string {
  const source = useConfigurationSource();
  const teamLabel = usePickedTeamLabel(
    source.kind === "pool" ? source.environmentId : "",
  );
  if (source.kind === "pool" && source.configuration === "personal")
    return "Personal";
  return teamLabel ?? "this team";
}

/** The account's team route key; never substitute its environment id in a command. */
export function usePickedTeamHandle(environmentId: string): string | null {
  const query = useEnvironmentListQuery(true);
  return (
    query.data?.environments.find(
      (row) =>
        row.environmentId === environmentId && row.ownerKind === "organization",
    )?.providerHandle ?? null
  );
}
