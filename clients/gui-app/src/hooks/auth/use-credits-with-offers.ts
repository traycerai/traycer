import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  missesClaimedOffer,
  readBalanceUntil,
} from "@traycer/protocol/auth/credit-left";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { useEffect, useState } from "react";
import { useSampledNow } from "@/lib/relative-time";

/**
 * Reads the user record again each time the offers were read, and a few times
 * more while its credit left does not count a claimed offer yet. Answers
 * whether it is still waiting for that.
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
    let current = true;
    void readBalanceUntil(
      refetchUser,
      ({ data }) =>
        !current || !missesClaimedOffer(data ?? undefined, offers, Date.now()),
    ).then(() => {
      if (current) setDoneFor(offersReadAt);
    });
    return () => {
      current = false;
    };
  }, [offers, offersReadAt, refetchUser]);
  return (
    doneFor !== offersReadAt &&
    missesClaimedOffer(user ?? undefined, offers, now)
  );
}
