import {
  userSubscription,
  userWith,
  teamSubscription,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { expect, vi, onTestFinished } from "vitest";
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

export async function expectAcmeCreate(
  surfaceKey: string,
  taskId: string,
): Promise<void> {
  const { harness } =
    await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
  const { runStagedSandbox } = await vi.importActual<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >("@/lib/sandboxes/staged-sandbox-run");
  const { auth, directory, deps } = harness(
    { createSandbox: () => ({ kind: "network-error", detail: "offline" }) },
    true,
    1_000_000,
  );
  try {
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId, resume: false },
      {
        ...deps,
        userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      },
    );
    expect(auth.requests.map((request) => request.accountContext)).toEqual([
      ACME_ACCOUNT,
    ]);
  } finally {
    directory.dispose();
  }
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
