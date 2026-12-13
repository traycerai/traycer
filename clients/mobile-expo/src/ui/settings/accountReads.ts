import { validateAuthTokenIdentityAccessOnceAbortable } from "@traycer-clients/shared/auth/auth-validation";
import { listCreditOffersViaHttp } from "@traycer-clients/shared/auth/credit-offers";
import { listUserSessionsViaHttp } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";

export interface AccountReads {
  readonly sessions: () => Promise<readonly UserSessionListItem[]>;
  readonly user: () => Promise<AuthenticatedUser>;
  readonly offers: () => Promise<readonly CreditOffer[]>;
}

export function createAccountReads(
  authnBaseUrl: string,
  token: string,
  signal: AbortSignal,
): AccountReads {
  return {
    async sessions() {
      const result = await listUserSessionsViaHttp(authnBaseUrl, token, signal);
      if (result.kind !== "ok" || signal.aborted)
        throw new Error("Couldn't load sessions.");
      return result.response.sessions;
    },
    async user() {
      const result = await validateAuthTokenIdentityAccessOnceAbortable({
        authnBaseUrl,
        token,
        signal,
      });
      if (result.kind !== "valid" || signal.aborted)
        throw new Error("Couldn't load account.");
      return result.user;
    },
    async offers() {
      const result = await listCreditOffersViaHttp(authnBaseUrl, token, signal);
      if (result.kind !== "ok" || signal.aborted)
        throw new Error("Couldn't load credit offers.");
      return result.offers;
    },
  };
}
