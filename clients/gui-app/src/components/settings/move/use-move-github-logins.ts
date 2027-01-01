import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useMemo } from "react";
import { useEnvironmentMcpServersQuery } from "@/hooks/environment/team/use-mcp-servers";

// Use the same read as Connectors, including when the destination is read-only.
// The review can already render without these names.
export function useMoveGithubLogins(
  sourceId: string | null,
  destinationId: string | null,
): ReadonlyMap<string, string> {
  const source = useEnvironmentMcpServersQuery(sourceId, false).data;
  const destination = useEnvironmentMcpServersQuery(
    destinationId === sourceId ? null : destinationId,
    false,
  ).data;
  return useMemo(() => {
    const logins = new Map<string, string>();
    for (const servers of [source, destination]) {
      for (const { managedGithub } of servers ?? []) {
        if (managedGithub)
          logins.set(managedGithub.nativeKey, managedGithub.accountLogin);
      }
    }
    return logins;
  }, [source, destination]);
}

export function usePersonalMoveGithubLogins(
  enabled: boolean,
): ReadonlyMap<string, string> {
  const personal = usePersonalEnvironment(enabled);
  return useMoveGithubLogins(personal.environmentId, null);
}
