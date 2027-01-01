import { useEffect, useRef } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import type { BillingPortalRequest } from "@traycer/protocol/auth/billing-plan";
import type { OpenBillingPortalFetchResult } from "@traycer-clients/shared/auth/billing-plan";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useAuthService } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import { isWebApp } from "@/lib/mobile-app";
import { authMutationKeys } from "@/lib/query-keys";

export type BillingPortalPage = BillingPortalRequest["page"];

export type BillingPortalOutcome =
  | "opened"
  /** The page left the account before the answer, which then opens nothing. */
  | "left"
  | Exclude<OpenBillingPortalFetchResult["kind"], "ok">;

interface PortalPress {
  readonly page: BillingPortalPage;
  readonly signal: AbortSignal;
}

/**
 * Opens an account's invoices or saved card at Stripe: in this tab on the
 * website, in the browser from the app. One press at a time. Mount it per
 * account, because a press ends with the component that made it. Only the
 * outcome is kept: the address is a way in to Stripe.
 */
export function useAuthOpenBillingPortal(
  account: string,
  onNoAccess: () => void,
): {
  readonly open: (page: BillingPortalPage) => void;
  readonly portal: UseMutationResult<BillingPortalOutcome, Error, PortalPress>;
} {
  const auth = useAuthService();
  const openLink = useOpenLink();
  const pressed = useRef<AbortController | null>(null);
  useEffect(() => () => pressed.current?.abort(), []);

  const portal = useMutation<BillingPortalOutcome, Error, PortalPress>({
    mutationKey: authMutationKeys.openBillingPortal(),
    mutationFn: async ({ page, signal }) => {
      const result = await auth.openBillingPortal({ account, page }, signal);
      if (signal.aborted) return "left";
      if (result.kind !== "ok") return result.kind;
      if (isWebApp()) window.location.assign(result.url);
      // A link that does not open says so itself.
      else await openLink(result.url, "account", null).catch(ignoreError);
      return "opened";
    },
    onSuccess: (outcome) => {
      if (outcome === "no-access") onNoAccess();
    },
    onSettled: () => {
      pressed.current = null;
    },
  });

  return {
    open: (page) => {
      // Two clicks can come before the first one's pending state is drawn.
      if (pressed.current !== null) return;
      const press = new AbortController();
      pressed.current = press;
      portal.mutate({ page, signal: press.signal });
    },
    portal,
  };
}
