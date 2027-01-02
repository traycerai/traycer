import { useCallback, type ReactNode } from "react";
import { ConfigurationReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useTeamEnvironment } from "@/hooks/sandboxes/use-team-environment-query";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";

/**
 * Settings › Sandboxes while the picked team's own reads have not named it:
 * nothing of another configuration stands in for it.
 */
export function SandboxesUnreadTeam(props: {
  readonly pick: EnvironmentPick;
}): ReactNode {
  const { pick } = props;
  const list = useEnvironmentListQuery(false);
  const teamId =
    list.data?.environments.find(
      (entry) =>
        pick.kind === "team" && entry.environmentId === pick.environmentId,
    )?.ownerId ?? null;
  const user = useAuthUser();
  const environment = useTeamEnvironment(teamId);
  const { refetch: readList } = list;
  const { refetch: readUser } = user;
  const { refetch: readEnvironment } = environment;
  const refetch = useCallback(
    () => Promise.all([readList(), readUser(), readEnvironment()]),
    [readList, readUser, readEnvironment],
  );
  // Once all have answered and the team is still not named, that is a failure
  // whatever they said. The list is read elsewhere, so it can still be to come.
  const reading = list.isPending || user.isFetching || environment.isFetching;
  const read = useBoundedRead({
    isPending: reading,
    isError: !reading,
    refetch,
  });
  return read.failed ? (
    <ConfigurationReadFailed page="sandboxes" onRetry={read.retry} />
  ) : (
    <MutedAgentSpinner />
  );
}
