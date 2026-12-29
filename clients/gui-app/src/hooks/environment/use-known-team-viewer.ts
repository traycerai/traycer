import { configurationRoleOf } from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";

/**
 * Whether the person is known to be a viewer of the team the environment
 * belongs to: false for Personal, while the list is not read or failed, and
 * for a team the list could not place, which it gives as a viewer's without a
 * handle. `useCanEditConfiguration` answers something else: it is also false in
 * a person's own Personal while the app's window runs on a team's computer.
 */
export function useKnownTeamViewer(environmentId: string | null): boolean {
  return useKnownViewerTeams(environmentId !== null).has(environmentId);
}

/** The environments of the teams that {@link useKnownTeamViewer} is true of. */
export function useKnownViewerTeams(
  enabled: boolean,
): ReadonlySet<string | null> {
  const environments = useEnvironmentListQuery(enabled);
  if (environments.isError) return new Set();
  return new Set(
    environments.data?.environments
      .filter(
        (environment) =>
          environment.ownerKind === "organization" &&
          environment.providerHandle !== null &&
          configurationRoleOf(environment) === "viewer",
      )
      .map(({ environmentId }) => environmentId),
  );
}
