import { signInAddress } from "@traycer-clients/shared/auth/web-session/sign-in-address";
import type { ITokenStore } from "@traycer-clients/shared/platform/runner-host";
import { cleanUpAfterSignOut } from "@/lib/auth/web-sign-out-cleanup";
import { leavingDraftsSettled } from "@/lib/persist/draft-owner";
import { leavePageOnPurpose } from "@/lib/windows/browser-unload-protection";

let hosted = false;

/**
 * PRODUCT signal: "does this page share its address with the sign-in page?"
 * True only for the website on its own address, where signing in is a visit to
 * `/login` and the two pages share one stored sign-in. Set once by that
 * bundle's entry before the first render. A contributor's copy of the website
 * has no `/login` beside it and signs in with a device code, as every other
 * shell does.
 */
export function setHostedSignIn(value: boolean): void {
  hosted = value;
}

export function hostedSignIn(): boolean {
  return hosted;
}

/**
 * Removes the signed-out person's app data from this browser and leaves for
 * the sign-in page, which comes back to this address.
 *
 * Only an empty store may leave: `/login` sends a stored sign-in straight back
 * here, so anything else would loop. The store is read again at the end, because another
 * tab can sign in at any moment, and that sign-in opens this page by itself.
 */
export async function goToSignIn(tokenStore: ITokenStore): Promise<void> {
  if ((await tokenStore.get()) !== null) return;
  await cleanUpAfterSignOut(tokenStore);
  // What was typed here and is not saved yet would go with the page.
  await leavingDraftsSettled();
  if ((await tokenStore.get()) !== null) return;
  leavePageOnPurpose(signInAddress(window.location));
}

/**
 * For a stored sign-in that does not open the app: drops it and starts over.
 * Only the one stored now, with any renewal of it: a new sign-in that another
 * tab saves meanwhile stays.
 */
export async function signInAgain(tokenStore: ITokenStore): Promise<void> {
  const held = await tokenStore.get();
  await tokenStore.delete(held?.token ?? null);
  await goToSignIn(tokenStore);
}
