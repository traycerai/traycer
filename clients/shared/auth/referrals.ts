import {
  referralsSchema,
  type Referrals,
} from "@traycer/protocol/auth/referrals";
import { requestAuthnJson } from "./authn-json-request";

/**
 * The signed-in person's invite link and who joined with it. Like the credit
 * offers client, every refusal is a result kind, never a throw and never a
 * sign-out.
 */

const REFERRALS_PATH = "api/user/referrals";

export type ReadReferralsFetchResult =
  | { readonly kind: "ok"; readonly referrals: Referrals }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export async function readReferralsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signal: AbortSignal | null,
): Promise<ReadReferralsFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: REFERRALS_PATH,
    method: "GET",
    body: null,
    bearerToken,
    signal,
  });
  if (answer?.status === 401 || answer?.status === 403)
    return { kind: "unauthorized" };
  const parsed =
    answer?.status === 200 ? referralsSchema.safeParse(answer.body) : null;
  return parsed?.success === true
    ? { kind: "ok", referrals: parsed.data }
    : { kind: "network-error" };
}
