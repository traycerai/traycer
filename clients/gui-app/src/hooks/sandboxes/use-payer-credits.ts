import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { readTeamCredits } from "@traycer-clients/shared/environment/team-bundle-balance";
import { teamBundleBalanceMc } from "@/components/hosts/sandbox-create-model";
import { useAuthUserWhen } from "@/hooks/auth/use-auth-user-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxBalanceMc } from "@/lib/sandboxes/sandbox-balance";
import type { AccountContext } from "@/stores/auth/account-context-store";
import {
  signedInUserId,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";

export interface CreditsFigure {
  readonly payer: AccountContext;
  readonly name: string;
  readonly remainingMc: number;
  readonly canBuy: boolean;
}

interface Payer {
  readonly auth: AuthService | null;
  readonly userId: string | null;
  readonly teamId: string | null;
  readonly slug: string | null;
  readonly staged: boolean;
}

interface Verification extends Payer {
  readonly id: string;
}

// Only the step and its destination (including promotion to a tab) share
// a visit. No balances or roles live here. Those belong to Query.
export type CreditsVisit = StoreApi<Verification>;

function liveSlug(state: AuthState, teamId: string | null) {
  return (
    state.shareableTeams.find((team) => team.teamId === teamId)?.slug ?? null
  );
}

function samePayer(a: Payer, b: Payer) {
  return (
    a.auth === b.auth &&
    a.userId === b.userId &&
    a.teamId === b.teamId &&
    a.slug === b.slug &&
    a.staged === b.staged
  );
}

function restart(visit: CreditsVisit) {
  visit.setState({ id: crypto.randomUUID() });
}

function useVisit(payer: Payer, handoff: CreditsVisit | undefined) {
  const [local] = useState(() =>
    createStore<Verification>(() => ({
      ...payer,
      id: crypto.randomUUID(),
    })),
  );
  const visit = handoff ?? local;
  const verification = useStore(visit);
  const matches = samePayer(verification, payer);
  // Do not subscribe to the previous selection's result, even for one render.
  useLayoutEffect(() => {
    if (!samePayer(visit.getState(), payer))
      visit.setState({ ...payer, id: crypto.randomUUID() });
  }, [visit, payer]);
  return { visit, verification, matches };
}

function useRefreshOnReturn(visit: CreditsVisit, active: boolean) {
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
      restart(visit);
    }
    window.addEventListener("blur", leave);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume, true);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume, true);
    };
  }, [active, visit]);
}

function matchesRoster(check: Verification, user: AuthenticatedUser) {
  if (user.user.id !== check.userId) return false;
  const team = user.teamSubscriptions.find(
    (item) => item.team.id === check.teamId,
  );
  return (team?.team.slug ?? null) === check.slug;
}

function personalFigure(user: AuthenticatedUser): CreditsFigure {
  return {
    payer: { type: "PERSONAL" },
    name: "Personal",
    remainingMc: sandboxBalanceMc(user) ?? 0,
    canBuy: true,
  };
}

async function verify(
  client: QueryClient,
  visit: CreditsVisit,
  check: Verification,
): Promise<CreditsFigure | null> {
  const { auth, userId, teamId, slug, staged } = check;
  if (auth === null || userId === null) return null;
  // An ordinary fetch can join another caller's pre-payment read, even
  // when the user query looks idle. Ask for a read after this visit began.
  const result = await auth.revalidateCurrentContextAfterInvalidation();
  const state = useAuthStore.getState();
  if (
    result?.kind !== "valid" ||
    visit.getState() !== check ||
    signedInUserId(state) !== userId ||
    liveSlug(state, teamId) !== slug ||
    !matchesRoster(check, result.user)
  )
    return null;

  // Publish the exact verified response. Invalidating instead would start
  // another request and lose the service's ordering guarantee.
  client.setQueryData(authQueryKeys.user(auth), result.user);
  if (teamId === null) return personalFigure(result.user);
  if (slug === null) return staged ? null : personalFigure(result.user);
  if (slug.trim().length === 0) return null;
  const summary = await readTeamCredits(auth.environmentCloud(), {
    id: teamId,
    slug,
  });
  if (summary === null) return null;
  return {
    payer: { type: "TEAM", teamId },
    name: slug,
    remainingMc: teamBundleBalanceMc(summary.remaining),
    canBuy: summary.isOrgAdmin,
  };
}

export function usePayerCredits(
  requested: AccountContext | null,
  source: "selected" | "staged",
  handoff: CreditsVisit | undefined,
) {
  const client = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore(signedInUserId);
  const teamId = requested?.type === "TEAM" ? requested.teamId : null;
  const slug = useAuthStore((state) => liveSlug(state, teamId));
  const staged = requested !== null && source === "staged";
  const payer = useMemo(
    () => ({ auth, userId, teamId, slug, staged }),
    [auth, userId, teamId, slug, staged],
  );
  const { visit, verification, matches } = useVisit(payer, handoff);
  const active = requested !== null && auth !== null && userId !== null;
  useRefreshOnReturn(visit, active);
  const read = () => verify(client, visit, verification).catch(() => null);
  const options = queryOptions({
    queryKey: sandboxQueryKeys.payerCredits(verification),
    meta: signInReadMeta(userId, null),
    queryFn: read,
    enabled: active && matches,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    staleTime: Infinity,
  });
  const bundle = useQuery(options);
  // Keep observing the shared user after verification. An incidental
  // background refresh must not close the offer terms or reset focus.
  const pending = active && (!matches || bundle.isFetching);
  const verified = active && !pending ? (bundle.data ?? null) : null;
  const roster = useAuthUserWhen(verified !== null);
  const figure = currentFigure(
    verification,
    verified,
    roster.isSuccess ? roster.data : null,
  );

  async function refreshCredits() {
    if (active) restart(visit);
    else if (useAuthStore.getState().status === "unverified")
      await roster.refetch({ cancelRefetch: false });
  }
  return { roster, bundle, figure, pending, refreshCredits, visit };
}

function currentFigure(
  check: Verification,
  verified: CreditsFigure | null,
  user: AuthenticatedUser | null,
): CreditsFigure | null {
  if (verified === null || user === null || !matchesRoster(check, user))
    return null;
  return verified.payer.type === "PERSONAL" ? personalFigure(user) : verified;
}
