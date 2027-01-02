import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { getRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import { getMobileAppPlatform, isMobileApp } from "@/lib/mobile-app";

/**
 * What a place where more credit would help may show in this app:
 *
 * - `link`: its button, which opens the website.
 * - `words`: that credit can be added on the website, with nothing to press.
 * - `nothing`: that credit has run out, and nothing about buying.
 *
 * The app stores decide it. Who in a team may buy is another question
 * (`useOffersAddCredits`), and both must say yes.
 */
export type BuyingOffer = "link" | "words" | "nothing";

/** Apple lets an app lead to the seller's own website in this store alone. */
const US_STORE = "USA";

/** What `words` says. */
export const ADD_CREDIT_ON_WEBSITE = "You can add credit on our website.";

/** The one decision, from what the app is and where its phone buys. */
export function buyingOfferOf(
  runnerHost: Pick<IRunnerHost, "appStorefront"> | null,
): BuyingOffer {
  if (!isMobileApp()) return "link";
  if (getMobileAppPlatform() === "android") return "words";
  return runnerHost?.appStorefront?.country() === US_STORE ? "link" : "nothing";
}

/**
 * The offer at this moment, for a sentence said once (a toast, an error). A
 * component asks `useBuyingOffer`, which follows a change of the store.
 */
export function currentBuyingOffer(): BuyingOffer {
  return buyingOfferOf(getRunnerHostSnapshot());
}

/**
 * Whether plans, their prices and the pages that manage them are shown. No
 * installed app shows them, whatever its store.
 */
export function showsPlans(): boolean {
  return !isMobileApp();
}

/**
 * How much credit is missing, which is how much to buy: no amount where
 * nothing about buying is said.
 */
export function shownShortfallMc(
  shortfallMc: number | null,
  offer: BuyingOffer,
): number | null {
  return offer === "nothing" ? null : shortfallMc;
}

/**
 * `cause`, then what can be done about it as far as `offer` lets this app say.
 * `remedy` tells the person to buy, and is `null` where a button does.
 */
export function creditLine(
  cause: string,
  remedy: string | null,
  offer: BuyingOffer,
): string {
  switch (offer) {
    case "link":
      return remedy === null ? cause : `${cause} ${remedy}`;
    case "words":
      return `${cause} ${ADD_CREDIT_ON_WEBSITE}`;
    case "nothing":
      return cause;
  }
}
