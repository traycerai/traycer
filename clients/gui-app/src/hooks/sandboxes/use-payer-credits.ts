import { useCallback, useEffect, useEffectEvent } from "react";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { readTeamCredits } from "@traycer-clients/shared/environment/team-bundle-balance";
import { teamBundleBalanceMc } from "@/components/hosts/sandbox-create-model";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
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

function creditFigure(
  user: AuthenticatedUser | null,
  account: CreditsAccount | null,
  summary:
    | { readonly remaining: number; readonly isOrgAdmin: boolean }
    | null
    | undefined,
): CreditsFigure | null {
  if (account === null) return null;
  if (account.payer.type === "PERSONAL")
    return {
      ...account,
      remainingMc: sandboxBalanceMc(user) ?? 0,
      canBuy: true,
    };
  if (summary === null || summary === undefined) return null;
  return {
    ...account,
    remainingMc: teamBundleBalanceMc(summary.remaining),
    canBuy: summary.isOrgAdmin,
  };
}

type CreditsSource = "selected" | "checklist" | "from-checklist";

/** A departed selection reverts to Personal. A staged team can never change payer. */
function resolvePayer(
  user: AuthenticatedUser | null,
  requested: AccountContext | null,
  source: CreditsSource,
): CreditsAccount | null {
  if (user === null || requested === null) return null;
  const teams = user.teamSubscriptions;
  const payer =
    source === "selected"
      ? resolveAccountContext(
          requested,
          new Set(teams.map(({ team }) => team.id)),
        )
      : requested;
  if (payer.type === "PERSONAL") return { payer, name: "Personal" };
  const team = teams.find(({ team }) => team.id === payer.teamId)?.team;
  if (team === undefined || team.slug.trim().length === 0) return null;
  return { payer, name: team.slug };
}

function useTeamCredits(
  userId: string | null,
  account: CreditsAccount | null,
  source: CreditsSource,
) {
  const teamId = account?.payer.type === "TEAM" ? account.payer.teamId : null;
  const slug = account?.name ?? null;
  const auth = useHostBinding()?.auth ?? null;
  const readable = auth !== null && teamId !== null && slug !== null;
  const options = queryOptions({
    queryKey: sandboxQueryKeys.teamCredits(auth, userId, teamId, slug),
    meta: signInReadMeta(userId, null),
    // The organization read can also fill missing billing details. Treat a
    // failed read as unknown until a visit, focus or explicit refresh.
    queryFn: async () => {
      if (auth === null || teamId === null || slug === null) return null;
      try {
        return await readTeamCredits(auth.environmentCloud(), {
          id: teamId,
          slug,
        });
      } catch {
        return null;
      }
    },
    retry: false,
    refetchOnReconnect: false,
    enabled: readable,
    refetchOnWindowFocus: false,
    // A step hands its result (including a failed read) to its destination.
    refetchOnMount: source !== "from-checklist",
    staleTime: 0,
  });
  const bundle = useQuery(options);
  return { bundle, readable };
}

export function usePayerCredits(
  requested: AccountContext | null,
  source: CreditsSource,
) {
  const roster = useAuthUser();
  const userId = useAuthStore(signedInUserId);
  const user =
    userId !== null && roster.data?.user.id === userId ? roster.data : null;
  const account = resolvePayer(user, requested, source);
  const { bundle, readable } = useTeamCredits(userId, account, source);
  const { refetch: refreshUser } = roster;
  const { refetch: refreshTeam } = bundle;
  const refreshCredits = useCallback(async () => {
    await Promise.all([
      refreshUser({ cancelRefetch: false }),
      readable ? refreshTeam({ cancelRefetch: false }) : null,
    ]);
  }, [refreshUser, refreshTeam, readable]);

  const active = requested !== null && userId !== null;
  const refreshCachedRoster = useEffectEvent(() => {
    if (roster.isSuccess && !roster.isFetching && !roster.isStale)
      void refreshUser({ cancelRefetch: false });
  });
  useEffect(() => {
    if (active && source !== "from-checklist") refreshCachedRoster();
  }, [active, source, userId]);
  useEffect(() => {
    if (!active) return;
    function refresh() {
      if (document.visibilityState !== "hidden") void refreshCredits();
    }
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, refreshCredits]);
  const pending =
    roster.isPending || (!roster.isError && readable && bundle.isPending);
  const figure = roster.isError
    ? null
    : creditFigure(user, account, bundle.data);
  return { roster, bundle, figure, pending, refreshCredits };
}
