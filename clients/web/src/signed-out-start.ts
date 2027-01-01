import { APP_DATA_PERSON_KEY } from "@traycer-clients/shared/auth/web-session/app-data-person";
import { removeWebConnectorAttempts } from "@traycer-clients/shared/auth/web-session/connector-attempts";
import {
  parseWebSessionRecord,
  WEB_SESSION_KEY,
} from "@traycer-clients/shared/auth/web-session/record";
import { signInAddress } from "@traycer-clients/shared/auth/web-session/sign-in-address";
import { removeWebAppHint } from "@traycer-clients/shared/auth/web-session/web-app-hint";

/**
 * The sign-in address to go to instead of loading the app, or `null` to load
 * it. Only when nobody is signed in for sure and nothing is left to clean up:
 * in every other case the app finds out itself, and it can say more than a
 * redirect.
 */
export function signInInsteadOfApp(webAppOrigin: string | null): string | null {
  // Only the website's own address has the sign-in page beside it.
  if (location.origin !== webAppOrigin) return null;
  try {
    if (!isSignInSlotEmpty()) return null;
    removeWebConnectorAttempts(null);
    if (localStorage.getItem(APP_DATA_PERSON_KEY) !== null) return null;
    // Or the website would send this person here again.
    removeWebAppHint();
    return signInAddress(location);
  } catch {
    // Storage is blocked, or a newer build wrote the sign-in.
    return null;
  }
}

/** Unlike `readWebSessionRecord`, a value it cannot make out is not empty. */
function isSignInSlotEmpty(): boolean {
  const raw = localStorage.getItem(WEB_SESSION_KEY);
  if (raw === null) return true;
  const record = parseWebSessionRecord(raw);
  return record !== null && record.session === null;
}
