import {
  creditTransactionsPageSchema,
  type CreditTransactionsPage,
} from "@traycer/protocol/auth/credit-transactions";
import { requestAuthnJson } from "./authn-json-request";

/**
 * The signed-in person's credit transactions, a page at a time. Like the
 * credit offers client, every refusal is a result kind, never a throw and
 * never a sign-out.
 */

const CREDIT_TRANSACTIONS_PATH = "api/user/usage-logs";
const PAGE_ROWS = 50;

export interface CreditTransactionsRequest {
  /** ISO 8601. */
  readonly from: string;
  /** ISO 8601; null reads up to now, as the server refuses a later moment. */
  readonly to: string | null;
  /** The page before's `nextCursor`; null for the newest. */
  readonly cursor: string | null;
}

export type ListCreditTransactionsFetchResult =
  | { readonly kind: "ok"; readonly page: CreditTransactionsPage }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export async function listCreditTransactionsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  request: CreditTransactionsRequest,
  signal: AbortSignal | null,
): Promise<ListCreditTransactionsFetchResult> {
  const query = new URLSearchParams({
    limit: String(PAGE_ROWS),
    from: request.from,
  });
  if (request.to !== null) query.set("to", request.to);
  if (request.cursor !== null) query.set("cursor", request.cursor);
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: `${CREDIT_TRANSACTIONS_PATH}?${query.toString()}`,
    method: "GET",
    body: null,
    bearerToken,
    signal,
  });
  if (answer?.status === 401 || answer?.status === 403)
    return { kind: "unauthorized" };
  const parsed =
    answer?.status === 200
      ? creditTransactionsPageSchema.safeParse(answer.body)
      : null;
  return parsed?.success === true
    ? { kind: "ok", page: parsed.data }
    : { kind: "network-error" };
}
