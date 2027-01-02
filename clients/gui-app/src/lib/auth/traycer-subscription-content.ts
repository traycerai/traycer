/**
 * Host/query-free logic for the signed-in user's Traycer subscription + credits,
 * shared by the Settings › Providers › Traycer card
 * (`traycer-subscription-section.tsx`) and the header rate-limit popover's
 * "Traycer" tab (`rate-limit-popover.tsx`) - mirroring how
 * `provider-rate-limit-content.ts` serves both the Settings card and the popover
 * for the host-RPC providers. Pure functions only: the subscription itself comes
 * from `useAuthUser`, and the selected account from `useAccountContextStore`, in
 * the callers.
 */
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type {
  AuthenticatedUser,
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
  SubscriptionStatus,
  TraycerTeamSubscription,
  TraycerUserSubscription,
} from "@traycer/protocol/auth";
import type { CreditLeftPart } from "@traycer/protocol/auth/credit-left";
import { titleCaseFromToken } from "@/lib/provider-rate-limit-content";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";

/** The account-scoped subscription arms the account-context store can select between. */
export type TraycerSubscription =
  | TraycerUserSubscription
  | TraycerTeamSubscription;

export const PERSONAL_VALUE = "personal";
export const TEAM_VALUE_PREFIX = "team:";

export function isPaid(status: SubscriptionStatus): boolean {
  return status !== "FREE" && status !== "PENDING";
}

// V3 plans bill against credits by status. Ported from an internal shared
// package's `isCreditBasedPricing` (clients can't import that package). Which
// view a subscription renders is `usesCreditView`'s call, not this one's.
const CREDIT_BASED_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
  "FREE",
  "LITE_V3",
  "PRO_V3",
  "ULTRA_1X_V3",
  "ULTRA_2X_V3",
  "ULTRA_3X_V3",
  "ULTRA_4X_V3",
  "ULTRA_5X_V3",
  "BYOA_V3",
]);

export function isCreditBasedPricing(status: SubscriptionStatus): boolean {
  return CREDIT_BASED_STATUSES.has(status);
}

/**
 * Whether a subscription renders the credit breakdown rather than the
 * rate-limit view: a credit-based status, or any plan the server reports plan
 * credits for. Legacy / v2 plans gain plan credits when the server moves them
 * to credits, so this follows `totalPlanCredits` with no client clock.
 */
export function usesCreditView(subscription: TraycerSubscription): boolean {
  return (
    isCreditBasedPricing(subscription.subscriptionStatus) ||
    (subscription.totalPlanCredits ?? 0) > 0
  );
}

// A trailing `_V2`/`_V3` is an internal pricing-generation tag, not part of
// the plan's own identity - Cloud UI's own Settings pages never show it
// (billing-overview.tsx renders the Stripe product's bare name, e.g. "Ultra",
// never "Ultra V3"). Stripped before title-casing so `ULTRA_5X_V3` reads as
// "Ultra 5x", not "Ultra 5x V3". `_LEGACY` isn't stripped - unlike `_V2`/`_V3`,
// it isn't a pricing-generation tag on an otherwise-equivalent tier.
const VERSION_SUFFIX_PATTERN = /_V\d+$/;

// Partial makes missing labels explicit. For a status added by a newer
// backend, subscriptionPlanLabel falls back to title case.
const PLAN_LABELS: Partial<Record<SubscriptionStatus, string>> = {
  FREE: "BYOA",
  PENDING: "BYOA",
  BYOA_V3: "Sync",
  LITE_V3: "Lite",
  LITE_V2: "Lite (Legacy)",
  LITE: "Lite (Legacy)",
  PRO_V3: "Pro",
  PRO_V2: "Pro (Legacy)",
  PRO: "Pro (Legacy)",
  PRO_LEGACY: "Pro (Legacy)",
  PRO_PLUS: "Pro+ (Legacy)",
  PRO_PLUS_V2: "Pro+",
  ULTRA_1X_V3: "Ultra",
  ULTRA_2X_V3: "Ultra+",
  ULTRA_3X_V3: "Ultra+",
  ULTRA_4X_V3: "Ultra+",
  ULTRA_5X_V3: "Ultra+",
};

/**
 * The Traycer plan/tier label for the selected account (as for
 * Codex/Claude, shown where the provider reports one) - the header
 * popover's "Traycer" tab shows this as a chip next to the name, same as
 * `resolveProviderPlanLabel` does for the host-RPC providers.
 */
export function subscriptionPlanLabel(status: SubscriptionStatus): string {
  return (
    PLAN_LABELS[status] ??
    titleCaseFromToken(String(status).replace(VERSION_SUFFIX_PATTERN, ""))
  );
}

/**
 * Whether the Traycer rail tab should appear at all: the resolved account is on
 * a paid plan, or holds an active credit bundle. Free/pending accounts with no
 * bundle have nothing worth a dedicated tab.
 */
export function isTraycerEligible(subscription: TraycerSubscription): boolean {
  return (
    isPaid(subscription.subscriptionStatus) ||
    subscription.hasActiveBundle === true
  );
}

// Mirrors the extension's `formatRechargeRate`: minutes under a day, else days.
export function formatRechargeRate(rechargeRateSeconds: number): string | null {
  if (rechargeRateSeconds <= 0) return null;
  const SECONDS_PER_DAY = 86_400;
  const SECONDS_PER_MINUTE = 60;
  if (rechargeRateSeconds < SECONDS_PER_DAY) {
    const minutes = Math.round(rechargeRateSeconds / SECONDS_PER_MINUTE);
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  const days = Math.round(rechargeRateSeconds / SECONDS_PER_DAY);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export function selectSubscription(
  user: AuthenticatedUser | null,
  resolved: AccountContext,
  teams: readonly TraycerTeamSubscription[],
): TraycerSubscription | null {
  if (user === null) return null;
  if (resolved.type === "PERSONAL") return user.userSubscription;
  return teams.find((t) => t.team.id === resolved.teamId) ?? null;
}

/**
 * What the selected account has left, as the server computed it: all of the
 * personal account's credit, or the reader's own share of a team's.
 */
export type AccountCreditLeft =
  | {
      readonly kind: "personal";
      readonly creditLeft: AuthenticatedUserCreditLeft;
    }
  | {
      readonly kind: "member";
      readonly teamName: string;
      readonly creditLeft: AuthenticatedUserTeamCreditLeft;
    };

/** Null when the server did not say: an older one, or offers it could not read. */
export function selectCreditLeft(
  user: AuthenticatedUser | null,
  resolved: AccountContext,
): AccountCreditLeft | null {
  if (user === null) return null;
  if (resolved.type === "PERSONAL") {
    return user.creditLeft === undefined
      ? null
      : { kind: "personal", creditLeft: user.creditLeft };
  }
  const team = user.teamSubscriptions.find(
    (t) => t.team.id === resolved.teamId,
  );
  const creditLeft = user.teamCreditLeft?.find(
    (t) => t.teamId === resolved.teamId,
  );
  return team === undefined || creditLeft === undefined
    ? null
    : { kind: "member", teamName: team.team.slug, creditLeft };
}

/** What the record could not read: the reader's share, or the team's account. */
export type UnreadTeamCredit = "share" | "account";

/**
 * What the server could not read of a team's credit, `null` when nothing is
 * missing. It leaves a team out of `teamCreditLeft` when its read failed, and
 * also when there is nothing to read: a team with no billing account, or a seat
 * awaiting payment.
 */
export function unreadTeamCredit(
  user: AuthenticatedUser,
  teamId: string,
): UnreadTeamCredit | null {
  const team = user.teamSubscriptions.find((t) => t.team.id === teamId);
  if (team === undefined) return null;
  const left = user.teamCreditLeft?.find((t) => t.teamId === teamId);
  if (left !== undefined) return left.account === undefined ? "account" : null;
  return team.customerId === "" || team.seatAwaitingPayment === true
    ? null
    : "share";
}

export function accountContextValue(context: AccountContext): string {
  return context.type === "PERSONAL"
    ? PERSONAL_VALUE
    : `${TEAM_VALUE_PREFIX}${context.teamId}`;
}

export function parseAccountContextValue(value: string): AccountContext {
  return value.startsWith(TEAM_VALUE_PREFIX)
    ? { type: "TEAM", teamId: value.slice(TEAM_VALUE_PREFIX.length) }
    : { type: "PERSONAL" };
}

// Artifact token counts aren't dollars - integers as-is, fractional usage to
// 3dp, mirroring the extension's `${consumed.toFixed(3)} / ${totalTokens}`.
export function formatArtifactTokens(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

// Dollar credits use two decimal places.
export function formatCredits(value: number): string {
  return `$${value.toFixed(2)}`;
}

// The same amount with no currency, for the installed mobile app. App Store
// review guideline 3.1.1 forbids an app from presenting a subscription that
// cannot be bought through Apple, and a dollar figure is the part that reads
// as a price rather than as consumption - so the phone states the usage in
// bare credits and the caller labels the unit. Desktop and the browser keep
// `formatCredits`; picking between the two is the view's job
// (`traycer-subscription-views.tsx`), which is where the build signal lives.
export function formatCreditsPlain(value: number): string {
  return value.toFixed(2);
}

/** Dollars on desktop and in the browser; bare credits in the installed app. */
export function formatCreditAmount(
  credits: number,
  installedApp: boolean,
): string {
  return installedApp
    ? `${formatCreditsPlain(credits)} credits`
    : formatCredits(credits);
}

/**
 * {@link formatCreditAmount} for one transaction, to the thousandth of a credit
 * the account is charged by: two decimals would show most of them as nothing.
 * `toFixed` rounds as the website's own list does, and an amount too small for
 * it is never shown as zero.
 */
export function formatTransactionAmount(
  credits: number,
  installedApp: boolean,
): string {
  const millicredits = Math.round(Number(credits.toFixed(3)) * 1000);
  const amount =
    millicredits === 0 && credits !== 0
      ? `${credits < 0 ? "-" : ""}<$0.001`
      : formatSandboxMillicredits(millicredits);
  return installedApp ? `${amount.replace("$", "")} credits` : amount;
}

/** Any number may be a price: no list holds every currency's name. */
const MAY_NAME_A_PRICE = /[\p{Sc}\p{N}]/u;

/**
 * An offer's name or description as this app may show it: null for one that may
 * name a price in the installed app, which shows none (`formatCreditsPlain`).
 */
export function offerWords(
  words: string | null,
  installedApp: boolean,
): string | null {
  return words !== null && installedApp && MAY_NAME_A_PRICE.test(words)
    ? null
    : words;
}

/** The same for one part of what an account has left. People name bundles. */
export function creditPartName(
  part: CreditLeftPart,
  installedApp: boolean,
): string | null {
  return installedApp && part.source === "bundle"
    ? null
    : offerWords(part.name, installedApp);
}

// Local mirror of the extension's `getCreditBreakdown` (the helper lives in
// an internal shared package, which clients can't import). Three buckets -
// Plan, Bonus, Bundle - tracked as consumed/total, matching the extension's
// wording.
export interface CreditBreakdown {
  readonly planTotal: number;
  readonly planConsumed: number;
  readonly bonusTotal: number;
  readonly bonusConsumed: number;
  readonly bundleTotal: number;
  readonly bundleConsumed: number;
  readonly totalAvailable: number;
  readonly totalConsumed: number;
}

export function creditBreakdown(
  subscription: TraycerSubscription,
): CreditBreakdown {
  const credit = subscription.credit;
  const planTotal = subscription.totalPlanCredits ?? 0;
  const planRemaining = Math.max(
    0,
    planTotal - (credit?.consumedFromPlan ?? 0),
  );
  const planConsumed = Math.max(0, planTotal - planRemaining);
  const bonusTotal = credit?.bonusCredits ?? 0;
  const bonusConsumed = credit?.consumedFromBonus ?? 0;
  const bundleTotal = subscription.bundleSummary?.bundleTotal ?? 0;
  const bundleRemaining = subscription.bundleSummary?.bundleRemaining ?? 0;
  const bundleConsumed = Math.max(0, bundleTotal - bundleRemaining);
  return {
    planTotal,
    planConsumed,
    bonusTotal,
    bonusConsumed,
    bundleTotal,
    bundleConsumed,
    totalAvailable: planTotal + bonusTotal + bundleTotal,
    totalConsumed: planConsumed + bonusConsumed + bundleConsumed,
  };
}

/**
 * The popover Traycer block's display state - the same cold/error shape the
 * host-RPC providers use (`resolvePopoverProviderRateLimitState`), but keyed
 * off the identity query (`useAuthUser`) rather than a per-provider host pull:
 *
 * - `cold`: no user loaded yet and no failure -> skeleton.
 * - `error`: no user loaded and the fetch failed -> retry message.
 * - `empty`: the user loaded but the selected account has no subscription.
 * - `ready`: a subscription is present; it stays when the latest refetch failed.
 *
 * The aperture usage query (`useHostRateLimitUsageQuery`) is deliberately NOT an
 * input here: it's best-effort supplementary data for rate-limit-based plans
 * only, and its own failure surfaces inline as "usage unavailable" rather than
 * blocking the whole tab.
 */
export type TraycerSubscriptionState =
  | { readonly kind: "cold" }
  | { readonly kind: "error" }
  | { readonly kind: "empty" }
  | {
      readonly kind: "ready";
      readonly subscription: TraycerSubscription;
    };

export function resolveTraycerSubscriptionState(args: {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly subscription: TraycerSubscription | null;
}): TraycerSubscriptionState {
  if (args.subscription !== null) {
    return { kind: "ready", subscription: args.subscription };
  }
  if (args.isError) return { kind: "error" };
  if (args.isPending) return { kind: "cold" };
  return { kind: "empty" };
}
