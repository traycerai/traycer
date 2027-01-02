import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { projectShareableTeams } from "@/hooks/epic/use-epic-shareable-teams";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentInvitationsListResponse } from "@traycer/protocol/host/environment/contracts";
import type { BillingPortalRequest } from "@traycer/protocol/auth/billing-plan";
import type {
  OpenBillingPortalFetchResult,
  ReadBillingPlanFetchResult,
} from "@traycer-clients/shared/auth/billing-plan";
import type {
  ClaimCreditOfferFetchResult,
  ListCreditOffersFetchResult,
} from "@traycer-clients/shared/auth/credit-offers";
import type {
  CreditTransactionsRequest,
  ListCreditTransactionsFetchResult,
} from "@traycer-clients/shared/auth/credit-transactions";
import type { ReadReferralsFetchResult } from "@traycer-clients/shared/auth/referrals";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

export class CreditsAuthFixture {
  readonly fetchAuthenticatedUser =
    vi.fn<() => Promise<AuthenticatedUser | null>>();
  readonly listCreditOffers =
    vi.fn<(signal: AbortSignal) => Promise<ListCreditOffersFetchResult>>();
  readonly claimCreditOffer =
    vi.fn<(campaignId: string) => Promise<ClaimCreditOfferFetchResult>>();
  readonly listCreditTransactions =
    vi.fn<
      (
        request: CreditTransactionsRequest,
        signal: AbortSignal,
      ) => Promise<ListCreditTransactionsFetchResult>
    >();
  readonly readReferrals =
    vi.fn<(signal: AbortSignal) => Promise<ReadReferralsFetchResult>>();
  /** No invitation waits for the person. */
  readonly listEnvironmentInvitations = vi.fn<
    () => Promise<EnvironmentInvitationsListResponse>
  >(() => Promise.resolve({ invitations: [] }));
  /** A server without the plan read, until a test gives it a plan. */
  readonly readBillingPlan = vi.fn<
    (
      account: string,
      signal: AbortSignal,
    ) => Promise<ReadBillingPlanFetchResult>
  >(() => Promise.resolve({ kind: "unsupported" }));
  readonly openBillingPortal =
    vi.fn<
      (
        request: BillingPortalRequest,
        signal: AbortSignal,
      ) => Promise<OpenBillingPortalFetchResult>
    >();
  /** The sign-in a press is made on; another one ends it. */
  signIn: object = {};
  readonly teamTransport = vi.fn<EnvironmentCloud["transport"]>();
  /** The environment list's two reads, apart from the team credit reads. */
  readonly listEnvironments =
    vi.fn<() => Promise<EnvironmentDirectoryResult>>();
  readonly summaryTransport = vi.fn<EnvironmentCloud["transport"]>();

  chosenSignIn(): object {
    return this.signIn;
  }

  signInCurrent(chosen: object): boolean {
    return chosen === this.signIn;
  }

  async revalidateCurrentContextAfterInvalidation(): Promise<{
    readonly kind: "valid";
    readonly user: AuthenticatedUser;
  } | null> {
    const user = await this.fetchAuthenticatedUser();
    if (user === null) return null;

    const current = useAuthStore.getState();
    if (
      current.status === "signed-in" &&
      current.profile?.userId === user.user.id
    ) {
      const nextTeams = projectShareableTeams(user);
      const teamsUnchanged =
        current.shareableTeams.length === nextTeams.length &&
        nextTeams.every((next) => {
          const previous = current.shareableTeams.find(
            (team) => team.teamId === next.teamId,
          );
          return (
            previous?.slug === next.slug &&
            previous.avatarUrl === next.avatarUrl
          );
        });
      if (!teamsUnchanged) useAuthStore.setState({ shareableTeams: nextTeams });
    }

    return { kind: "valid", user };
  }

  environmentCloud(): EnvironmentCloud {
    return {
      authnBaseUrl: "https://traycer.test",
      bearer: { kind: "cloud", getBearerToken: () => "local" },
      transport: (request) =>
        request.url.endsWith("/settings-summary")
          ? this.summaryTransport(request)
          : this.teamTransport(request),
      onOriginSignIn: () => true,
    };
  }
}

export const CREDITS_INITIAL_SHAREABLE_TEAMS = [
  { teamId: "team-1", slug: "acme", avatarUrl: null },
] as const;

export const creditsAuth = new CreditsAuthFixture();
let activeCreditsAuth = creditsAuth;

export function useCreditsAuthFixture(): CreditsAuthFixture {
  return activeCreditsAuth;
}

export function selectCreditsAuthFixture(auth: CreditsAuthFixture): void {
  activeCreditsAuth = auth;
}

export function makeCreditsQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 60_000,
        queryKeyHashFn: hashAppQueryKey,
      },
      mutations: { retry: false },
    },
  });
}
