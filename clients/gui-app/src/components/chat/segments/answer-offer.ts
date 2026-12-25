/** Whether a card offers an answer: the app may still be reading that. */
export type Offer = "ready" | "waiting" | "gone";

/** What a card offers of its adding answers by the person's connector right. */
export const OFFER_BY_RIGHT = {
  may: "ready",
  unread: "waiting",
  may_not: "gone",
} as const satisfies Record<string, Offer>;

/** An answer that waits for a read, and is gone where that doesn't allow it. */
export function offerAfterRead(allowed: boolean, reading: boolean): Offer {
  if (allowed) return "ready";
  return reading ? "waiting" : "gone";
}

/** An answer that needs both: gone without one, waiting for the later one. */
export function offerOfBoth(one: Offer, other: Offer): Offer {
  if (one === "gone" || other === "gone") return "gone";
  return one === "waiting" ? one : other;
}
