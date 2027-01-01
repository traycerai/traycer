import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentInvitationsQuery } from "@/hooks/environment/use-environment-invitations";
import { useConfigurationSource } from "./configuration-source";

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

/**
 * What the picker says for a team pick without a name: that the team is not
 * there, once the membership list has answered without it, or `null` while the
 * name may still come. Billing keeps such a pick; every other page moves it.
 */
export function useMissingTeamLabel(environmentId: string): string | null {
  const query = useEnvironmentListQuery(true);
  if (!query.isSuccess || query.isFetching) return null;
  return query.data.environments.some(
    (row) => row.environmentId === environmentId,
  )
    ? null
    : "Unavailable";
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
