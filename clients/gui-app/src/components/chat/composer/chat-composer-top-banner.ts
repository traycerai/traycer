export type ComposerTopBannerKind =
  | "fallback"
  | "reauth"
  | "fallback-return"
  | "rate-limit"
  | "none";

/**
 * Which single banner the composer shows above itself.
 *
 * The first matching branch wins.
 *
 * **`fallbackVisible` is checked FIRST, above the `profileDisabled`
 * short-circuit.** A profile disabled mid-hold is a plausible sequel to a
 * billing failure, and under the old ordering that would return `"none"` and
 * make a counting-down card vanish while the host was still counting - leaving
 * the user with no way to reach "Don't switch" before the switch fired. A
 * branch added anywhere below that short-circuit can never fire for this case.
 * `ProfileDisabledRecovery` and the send gating are independent of this chain
 * and still render, so nothing about the disabled profile is hidden.
 *
 * **The return banner sits between `reauth` and `rate-limit`,** and absorbs
 * the rate-limit advisory case: when the preferred profile has reset and the
 * current one is also running low, that is one situation and gets one banner,
 * not a collision between two.
 *
 * The return offer carries the displaced advisory only for the same provider
 * and profile. Keep its priority in sync with the account checks in
 * chat/fallback/fallback-return-low-usage.ts.
 */
export function resolveComposerTopBannerKind({
  fallbackVisible,
  profileDisabled,
  reauthVisible,
  fallbackReturnVisible,
  rateLimitVisible,
}: {
  /** A live traversal in `hold` / `choosing` / `switching` - the grace card. */
  readonly fallbackVisible: boolean;
  readonly profileDisabled: boolean;
  readonly reauthVisible: boolean;
  /** A surfaced switch-back offer - `pendingReturn` present BY VALUE. */
  readonly fallbackReturnVisible: boolean;
  readonly rateLimitVisible: boolean;
}): ComposerTopBannerKind {
  if (fallbackVisible) return "fallback";
  if (profileDisabled) return "none";
  if (reauthVisible) return "reauth";
  if (fallbackReturnVisible) return "fallback-return";
  if (rateLimitVisible) return "rate-limit";
  return "none";
}
