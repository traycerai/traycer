import {
  billingPlanResponseSchema,
  billingPortalResponseSchema,
  type BillingPlanResponse,
  type BillingPortalRequest,
} from "@traycer/protocol/auth/billing-plan";
import { requestAuthnJson } from "./authn-json-request";

/**
 * An account's plan, next bill and payment state, and the address of the
 * Stripe page with its invoices or saved card. Like the credit offers client,
 * every refusal is a result kind, never a throw and never a sign-out.
 */

const BILLING_PATH = "api/v3/billing";

export type ReadBillingPlanFetchResult =
  | { readonly kind: "ok"; readonly plan: BillingPlanResponse }
  /** A server that does not have this read yet. */
  | { readonly kind: "unsupported" }
  /** The person is not in this team. */
  | { readonly kind: "no-access" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type OpenBillingPortalFetchResult =
  | { readonly kind: "ok"; readonly url: string }
  /** Stripe has nothing of this account yet. */
  | { readonly kind: "nothing-yet" }
  /** The person is not in this team, or no longer its admin. */
  | { readonly kind: "no-access" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/** authn says it of a team the person is not in; its other 404s carry no code. */
function isTeamNotFound(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === "team_not_found"
  );
}

/** `account` is `personal` or a team id. */
export async function readBillingPlanViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  account: string,
  signal: AbortSignal | null,
): Promise<ReadBillingPlanFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: `${BILLING_PATH}/plan?account=${encodeURIComponent(account)}`,
    method: "GET",
    body: null,
    bearerToken,
    signal,
  });
  switch (answer?.status) {
    case 200: {
      const parsed = billingPlanResponseSchema.safeParse(answer.body);
      return parsed.success
        ? { kind: "ok", plan: parsed.data }
        : { kind: "network-error" };
    }
    case 401:
    case 403:
      return { kind: "unauthorized" };
    case 404:
      return {
        kind: isTeamNotFound(answer.body) ? "no-access" : "unsupported",
      };
    default:
      return { kind: "network-error" };
  }
}

/** The address holds the person's way in to Stripe: open it, never keep it. */
export async function openBillingPortalViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  request: BillingPortalRequest,
  signal: AbortSignal | null,
): Promise<OpenBillingPortalFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: `${BILLING_PATH}/portal`,
    method: "POST",
    body: JSON.stringify(request),
    bearerToken,
    signal,
  });
  switch (answer?.status) {
    case 200: {
      const parsed = billingPortalResponseSchema.safeParse(answer.body);
      return parsed.success && isWebAddress(parsed.data.url)
        ? { kind: "ok", url: parsed.data.url }
        : { kind: "network-error" };
    }
    case 401:
      return { kind: "unauthorized" };
    case 403:
      return { kind: "no-access" };
    case 404:
      return {
        kind: isTeamNotFound(answer.body) ? "no-access" : "nothing-yet",
      };
    default:
      return { kind: "network-error" };
  }
}

function isWebAddress(url: string): boolean {
  return ["https:", "http:"].includes(new URL(url).protocol);
}
