import { useCallback, useSyncExternalStore } from "react";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import {
  buyingOfferOf,
  showsPlans,
  type BuyingOffer,
} from "@/lib/buying/buying-offer";
import { useOpenLink, type LinkClickEvent } from "@/lib/links/open-link";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/** What this app may show where more credit would help. Follows the store. */
export function useBuyingOffer(): BuyingOffer {
  const runnerHost = useRunnerHostOrNull();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const following = runnerHost?.appStorefront?.subscribe(onChange);
      return () => following?.dispose();
    },
    [runnerHost],
  );
  return useSyncExternalStore(subscribe, () => buyingOfferOf(runnerHost));
}

/**
 * Opens a page of the website where the person buys. It asks again at the
 * press: the store can have changed since the button was drawn.
 */
export function useOpenBillingPage(): (
  url: string,
  event: LinkClickEvent | null,
) => void {
  const runnerHost = useRunnerHostOrNull();
  const openLink = useOpenLink();
  return useCallback(
    (url, event) => {
      if (buyingOfferOf(runnerHost) !== "link") return;
      // The link seam says what failed.
      void openLink(url, "account", event).catch(ignoreError);
    },
    [runnerHost, openLink],
  );
}

/**
 * Opens the website's page of a plan, for the apps that show plans. Says
 * whether it opened.
 */
export function useOpenPlanPage(): (
  url: string,
  event: LinkClickEvent | null,
) => Promise<boolean> {
  const openLink = useOpenLink();
  return useCallback(
    (url, event) =>
      showsPlans()
        ? openLink(url, "account", event).then(
            () => true,
            // The link seam says what failed.
            () => false,
          )
        : Promise.resolve(false),
    [openLink],
  );
}
