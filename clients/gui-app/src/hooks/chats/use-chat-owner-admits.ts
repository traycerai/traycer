import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether a chat's host takes messages from the signed-in person: in their own
 * chat, and in every chat of a team they are in. `false` until the list of
 * their teams has answered. The host still decides on each message.
 */
export function useChatOwnerAdmits(
  ownerUserId: string | undefined,
  enabled: boolean | "retained",
): boolean {
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  // The message box waits for this answer, so a reopened chat reads at once.
  const teams = useEnvironmentListQuery(
    enabled === "retained" ? true : enabled && "at-once",
  ).data?.environments;
  if (viewer === null || ownerUserId === undefined) return false;
  return (
    ownerUserId === viewer ||
    teams?.some(
      (environment) =>
        environment.ownerKind === "organization" &&
        environment.environmentId === ownerUserId,
    ) === true
  );
}
