import type { AccountContext } from "@traycer/protocol/common/schemas";
import { hostedSignIn } from "@/lib/auth/hosted-sign-in";
import { appLogger, describeLogError } from "@/lib/logger";

/**
 * The origin of a web address, or `null` for one that has none: a scheme with
 * an opaque origin (`URL.origin` is then the STRING "null"), or no address.
 */
export function webOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      appLogger.warn("[auth] address has a non-web scheme", {
        scheme: parsed.protocol,
      });
      return null;
    }
    return parsed.origin;
  } catch (error) {
    appLogger.warn("[auth] address has no parseable origin", {
      error: describeLogError(error),
    });
    return null;
  }
}

/**
 * The platform (cloud UI) origin this build is actually pointed at, taken from
 * the shell's `signInUrl`.
 *
 * `signInUrl` is the right source because it is ALREADY the platform origin on
 * every shell: desktop composes it from `config.cloudUiBaseUrl`, and the mobile
 * entry from the baked `cloudUiBaseUrl` too. Nothing is inferred, so there is
 * no deployment this can be wrong about.
 *
 * It is explicitly NOT derived from `authnBaseUrl`. That derivation worked by
 * rewriting an `authn.` hostname label into `platform.`, which silently has no
 * answer for a loopback or LAN-IP backend — the physical-phone dev lane bakes
 * exactly those (`clients/mobile/scripts/dev-ios-device.ts`) — and a fallback
 * there means guessing a DIFFERENT DEPLOYMENT than the one that issued the
 * data being encoded.
 *
 * `null` for a sign-in URL that is not a web address: a caller that trusts it
 * composes `<origin>/link?code=<live>`, so no answer is better than a wrong one.
 */
export function platformOriginFromSignInUrl(signInUrl: string): string | null {
  return webOriginOf(signInUrl);
}

/** Where a user with no configured platform origin is sent. */
const PRODUCTION_PLATFORM_URL = "https://traycer.ai";

/**
 * The platform origin for NAVIGATION — the Billing page jump and anything else
 * that just opens a page.
 *
 * This one may fall back to production, and the distinction from
 * `platformOriginFromSignInUrl` is the whole point: sending a person to the
 * production dashboard when their shell reported an unusable sign-in URL costs
 * them a wrong page they can see and leave. Sending DATA to the wrong
 * deployment is a different class of mistake, so anything carrying a value —
 * the link-login QR above all — must use the strict function and render
 * nothing rather than address the wrong origin.
 */
export function resolvePlatformBaseUrl(signInUrl: string): string {
  return platformOriginFromSignInUrl(signInUrl) ?? PRODUCTION_PLATFORM_URL;
}

/**
 * The page that offers the desktop app. A shell with no sign-in address gets
 * the production page.
 */
export function downloadPageUrl(signInUrl: string | undefined): string {
  const origin =
    signInUrl === undefined || signInUrl.length === 0
      ? PRODUCTION_PLATFORM_URL
      : resolvePlatformBaseUrl(signInUrl);
  return `${origin}/download`;
}

/** Only the website on its own address has the account pages beside it. Its sign-in URL still names the public site. */
export function dashboardUrl(signInUrl: string, path: string): string {
  const base = hostedSignIn()
    ? window.location.origin
    : resolvePlatformBaseUrl(signInUrl);
  return `${base}/dashboard${path}`;
}

/** Only a credit top-up should offer a return to the waiting composer. */
export function addCreditsUrl(billingUrl: string): string {
  return `${billingUrl}?from=${hostedSignIn() ? "web" : "app"}`;
}

/** The fields of a team the Billing path needs: which team, and its URL slug. */
export interface BillingTeam {
  readonly teamId: string;
  readonly slug: string;
}

/** Path relative to the dashboard, with the team slug encoded as one segment. */
export function billingPathFor(slug: string | null): string {
  return slug !== null
    ? `/team/${encodeURIComponent(slug)}/billing`
    : "/billing";
}

/** A stale team selection falls back to Personal, as it does in the account picker. */
export function resolvePlatformBillingUrl(
  signInUrl: string,
  accountContext: AccountContext,
  teams: ReadonlyArray<BillingTeam>,
): string {
  const team =
    accountContext.type === "TEAM"
      ? teams.find((entry) => entry.teamId === accountContext.teamId)
      : undefined;
  return dashboardUrl(signInUrl, billingPathFor(team?.slug || null));
}
