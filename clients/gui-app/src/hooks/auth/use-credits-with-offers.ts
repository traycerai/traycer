import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  disagreesWithOffers,
  readBalanceUntil,
} from "@traycer/protocol/auth/credit-left";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { useEffect, useState } from "react";
import { useSampledNow } from "@/lib/relative-time";

/**
 * Reads the user record again each time the offers were read, and a few times
 * more while its credit left disagrees with them. Answers whether it is still
 * waiting for that. A new run, or leaving the view, ends the one before.
 */
export function useCreditsWithOffers(args: {
  readonly user: AuthenticatedUser | null;
  readonly offers: ReadonlyArray<CreditOffer>;
  /** 0 before the first read, and while the account shown has no offers. */
  readonly offersReadAt: number;
  /** The user query's own `refetch`, which stays the same between renders. */
  readonly refetchUser: () => Promise<{
    readonly data: AuthenticatedUser | null | undefined;
  }>;
}): boolean {
  const { user, offers, offersReadAt, refetchUser } = args;
  const now = useSampledNow();
  const [doneFor, setDoneFor] = useState(0);
  useEffect(() => {
    if (offersReadAt === 0) return;
    const run = new AbortController();
    void readBalanceUntil(
      refetchUser,
      ({ data }) => !disagreesWithOffers(data ?? undefined, offers, Date.now()),
      run.signal,
    ).then(() => {
      if (!run.signal.aborted) setDoneFor(offersReadAt);
    });
    return () => run.abort();
  }, [offers, offersReadAt, refetchUser]);
  return (
    doneFor !== offersReadAt &&
    disagreesWithOffers(user ?? undefined, offers, now)
  );
}
