import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The signed-in person's invite link, what it has earned and who joined with
 * it, as authn-v3 answers it (`GET api/user/referrals`). Every amount is the
 * server's. Lenient for the same reason as `credit-offers.ts`.
 */

export type Referral = {
  /** The name the person goes by on Traycer, without the `@`. */
  handle: string;
  /** `CONVERTED` alone has paid, and only that one has earned credits. */
  status: string;
  /** When they joined with the link. ISO 8601, UTC. */
  appliedAt: string;
  creditsGranted: number;
};

export type Referrals = {
  referralLink: string;
  /** What each of the two people gets, in credits. */
  creditsPerReferral: number;
  /** Who invited the signed-in person. */
  referredBy: { handle: string; name: string | null } | null;
  stats: {
    totalReferrals: number;
    convertedReferrals: number;
    creditsEarned: number;
  };
  /** Newest first. */
  referrals: Referral[];
};

export const referralsSchema: z.ZodType<Referrals> = lazySchema(() =>
  z.object({
    referralLink: z.url(),
    creditsPerReferral: z.number(),
    referredBy: z
      .object({ handle: z.string(), name: z.string().nullable() })
      .nullable(),
    stats: z.object({
      totalReferrals: z.number(),
      convertedReferrals: z.number(),
      creditsEarned: z.number(),
    }),
    referrals: z.array(
      z.object({
        handle: z.string(),
        status: z.string(),
        appliedAt: z.iso.datetime(),
        creditsGranted: z.number(),
      }),
    ),
  }),
);
