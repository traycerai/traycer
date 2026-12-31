import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  ClaimCreditOfferFetchResult,
  ListCreditOffersFetchResult,
} from "@traycer-clients/shared/auth/credit-offers";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

export class CreditsAuthFixture {
  readonly fetchAuthenticatedUser =
    vi.fn<() => Promise<AuthenticatedUser | null>>();
  readonly listCreditOffers =
    vi.fn<(signal: AbortSignal) => Promise<ListCreditOffersFetchResult>>();
  readonly claimCreditOffer =
    vi.fn<(campaignId: string) => Promise<ClaimCreditOfferFetchResult>>();
  readonly teamTransport = vi.fn<EnvironmentCloud["transport"]>();

  environmentCloud(): EnvironmentCloud {
    return {
      authnBaseUrl: "https://traycer.test",
      bearer: { kind: "cloud", getBearerToken: () => "local" },
      transport: this.teamTransport,
      onOriginSignIn: () => true,
    };
  }
}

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
