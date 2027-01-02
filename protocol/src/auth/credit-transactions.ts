import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The credit transactions of the signed-in person, newest first, as authn-v3
 * lists them (`GET api/user/usage-logs`). What each was for, what paid and how
 * much come in the server's words and figures; a client only formats them.
 *
 * Lenient for the same reason as `credit-offers.ts`: unknown keys are
 * stripped, a status this client does not know is one without an amount, and a
 * source of a kind it does not know may be named with a price.
 */

/** One source's share of a transaction, in credits. */
type CreditTransactionSource = {
  /** `plan`, `bonus` or `bundle`. */
  kind: string;
  /** A bundle's own name, which can hold a price. */
  label: string;
  amount: number;
};

export type CreditTransaction = {
  id: string;
  /** When it was posted. ISO 8601, UTC. */
  createdAt: string;
  name: string;
  /** What the person asked for, where the server keeps it. */
  userQuery: string | null;
  /** `SUCCESS` alone has an amount and sources to show. */
  status: string;
  amount: number;
  sources: CreditTransactionSource[];
};

export type CreditTransactionsPage = {
  logs: CreditTransaction[];
  pagination: {
    /** Null on the last page. */
    nextCursor: string | null;
  };
};

export const creditTransactionsPageSchema: z.ZodType<CreditTransactionsPage> =
  lazySchema(() =>
    z.object({
      logs: z.array(
        z.object({
          id: z.string(),
          createdAt: z.iso.datetime(),
          name: z.string(),
          userQuery: z.string().nullable(),
          status: z.string(),
          amount: z.number(),
          sources: z.array(
            z.object({
              kind: z.string(),
              label: z.string(),
              amount: z.number(),
            }),
          ),
        }),
      ),
      pagination: z.object({ nextCursor: z.string().nullable() }),
    }),
  );
