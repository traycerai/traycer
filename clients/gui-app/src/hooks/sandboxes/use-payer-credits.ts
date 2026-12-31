import { useEffect, useEffectEvent } from "react";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { readTeamCredits } from "@traycer-clients/shared/environment/team-bundle-balance";
import { teamBundleBalanceMc } from "@/components/hosts/sandbox-create-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxBalanceMc } from "@/lib/sandboxes/sandbox-balance";
import {
  resolveAccountContext,
  type AccountContext,
} from "@/stores/auth/account-context-store";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

interface CreditsAccount {
  readonly payer: AccountContext;
  readonly name: string;
}

export interface CreditsFigure extends CreditsAccount {
  readonly remainingMc: number;
  readonly canBuy: boolean;
}

type CreditsSource = "selected" | "checklist" | "from-checklist";

/** A departed selection reverts to Personal. A staged team can never change payer. */
function resolvePayer(
  user: AuthenticatedUser | null,
  requested: AccountContext | null,
  staged: boolean,
): CreditsAccount | null {
  if (user === null || requested === null) return null;
  const teams = user.teamSubscriptions;
  const payer = staged
    ? requested
    : resolveAccountContext(
        requested,
        new Set(teams.map(({ team }) => team.id)),
      );
  if (payer.type === "PERSONAL") return { payer, name: "Personal" };
  const team = teams.find(({ team }) => team.id === payer.teamId)?.team;
  if (team === undefined || team.slug.trim().length === 0) return null;
  return { payer, name: team.slug };
}

function inFlight(client: QueryClient, queryKey: QueryKey) {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  return query?.state.fetchStatus === "fetching" ? query.promise : undefined;
}

/** One return can fire both events. Wait for pre-return work, then refresh
 * the active query by key so a checklist handoff keeps the same refresh. */
function useRefreshOnReturn(
  active: boolean,
  key: QueryKey,
  rosterKey: QueryKey | null,
) {
  const client = useQueryClient();
  const refresh = useEffectEvent(async () => {
    const payer = inFlight(client, key);
    const roster = rosterKey === null ? undefined : inFlight(client, rosterKey);
    if (payer !== undefined || roster !== undefined)
      await Promise.allSettled([payer, roster]);
    await client.refetchQueries(
      { queryKey: key, exact: true, type: "active" },
      { cancelRefetch: false },
    );
  });
  useEffect(() => {
    if (!active) return;
    let returned = false;
    function leave() {
      returned = false;
    }
    function resume() {
      if (document.visibilityState === "hidden") {
        leave();
        return;
      }
      if (returned) return;
      returned = true;
      void refresh();
    }
    window.addEventListener("blur", leave);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume, true);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume, true);
    };
  }, [active]);
}

function useVerifiedPayer(
  requested: AccountContext | null,
  source: CreditsSource,
  userId: string | null,
  refreshUser: UseQueryResult<AuthenticatedUser | null>["refetch"],
) {
  const auth = useHostBinding()?.auth ?? null;
  const active = requested !== null && userId !== null;
  const teamId = requested?.type === "TEAM" ? requested.teamId : null;
  const staged = source !== "selected";

  // Always resolve the slug against a fresh roster before reading the team.
  // A missing team can mean Personal only on a direct visit.
  async function verify(): Promise<CreditsFigure | null> {
    // A cancelled refetch otherwise resolves with the prior cached roster.
    const result = await refreshUser({
      cancelRefetch: false,
      throwOnError: true,
    }).catch(() => null);
    const user = result?.data ?? null;
    if (
      user === null ||
      user.user.id !== userId ||
      signedInUserId(useAuthStore.getState()) !== userId
    )
      return null;
    const account = resolvePayer(user, requested, staged);
    if (account === null) return null;
    if (account.payer.type === "PERSONAL") return personalFigure(account, user);
    if (auth === null) return null;
    try {
      const summary = await readTeamCredits(auth.environmentCloud(), {
        id: account.payer.teamId,
        slug: account.name,
      });
      if (summary === null) return null;
      return {
        ...account,
        remainingMc: teamBundleBalanceMc(summary.remaining),
        canBuy: summary.isOrgAdmin,
      };
    } catch {
      return null;
    }
  }

  // Getting started hands the entire verification to Credits, including
  // an outstanding read or a failure. No automatic retries of the team GET.
  const options = queryOptions({
    queryKey: sandboxQueryKeys.payerCredits(auth, userId, teamId, staged),
    meta: signInReadMeta(userId, null),
    queryFn: verify,
    enabled: active,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchOnMount: source !== "from-checklist",
    staleTime: 0,
  });
  useRefreshOnReturn(
    active,
    options.queryKey,
    auth === null ? null : authQueryKeys.user(auth),
  );
  return useQuery(options);
}

function personalFigure(
  account: CreditsAccount,
  user: AuthenticatedUser,
): CreditsFigure {
  return { ...account, remainingMc: sandboxBalanceMc(user) ?? 0, canBuy: true };
}

// A claim or a finished turn can independently update the live user record.
function currentFigure(
  user: AuthenticatedUser | null,
  requested: AccountContext | null,
  staged: boolean,
  verified: CreditsFigure | null,
): CreditsFigure | null {
  if (user === null || verified === null) return null;
  const account = resolvePayer(user, requested, staged);
  if (
    account === null ||
    verified.name !== account.name ||
    verified.payer.type !== account.payer.type
  )
    return null;
  return account.payer.type === "PERSONAL"
    ? personalFigure(account, user)
    : verified;
}

export function usePayerCredits(
  requested: AccountContext | null,
  source: CreditsSource,
) {
  const roster = useAuthUser();
  const userId = useAuthStore(signedInUserId);
  const bundle = useVerifiedPayer(requested, source, userId, roster.refetch);
  const active = requested !== null && userId !== null;
  const pending = active && (bundle.isFetching || roster.isFetching);
  const figure =
    active &&
    !pending &&
    roster.isSuccess &&
    bundle.isSuccess &&
    roster.data?.user.id === userId
      ? currentFigure(
          roster.data,
          requested,
          source !== "selected",
          bundle.data,
        )
      : null;
  async function refreshCredits() {
    if (active) await bundle.refetch({ cancelRefetch: false });
    // Offline Settings can ask the session to verify again. Only verification
    // enables the payer query, so Retry here cannot read a team's billing.
    else if (useAuthStore.getState().status === "unverified")
      await roster.refetch({ cancelRefetch: false });
  }
  return { roster, bundle, figure, pending, refreshCredits };
}
