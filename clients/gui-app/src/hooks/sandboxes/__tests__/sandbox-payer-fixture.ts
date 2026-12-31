import {
  userSubscription,
  userWith,
  teamSubscription,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { onTestFinished } from "vitest";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";

export const ACME_ACCOUNT = { type: "TEAM", teamId: "team-1" } as const;

export function memberWithoutPersonalCredits() {
  return userWith(
    userSubscription({
      totalPlanCredits: 0,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [teamSubscription(100)],
  );
}

export function chooseAcme(): void {
  const { status, shareableTeams } = useAuthStore.getState();
  const { accountContext } = useAccountContextStore.getState();
  onTestFinished(() => {
    useAccountContextStore.setState({ accountContext });
    useAuthStore.setState({ status, shareableTeams });
  });
  useAuthStore.setState({
    status: "signed-in",
    shareableTeams: [
      { teamId: ACME_ACCOUNT.teamId, slug: "Acme", avatarUrl: null },
    ],
  });
  useAccountContextStore.setState({ accountContext: ACME_ACCOUNT });
}
