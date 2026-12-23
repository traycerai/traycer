import type {
  ProviderRateLimits,
  RateLimitChatCredential,
  RateLimitUnavailableReason,
} from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import type { ProviderRateLimitQueryState } from "@/components/settings/panels/provider-rate-limit-views";
import {
  envelopeDegradedReason,
  resolveRetainedProviderRateLimits,
} from "@/lib/rate-limits/rate-limit-envelope";
import { ownValue } from "@/lib/own-value";
import { providerDisplayName } from "@/lib/provider-ordering";

/** The provider snapshot arms that actually carry usage detail. */
type AvailableProviderRateLimits = Extract<
  ProviderRateLimits,
  { available: true }
>;

/**
 * The loading/error/empty/data branch every rate-limit surface needs.
 * `ProviderRateLimitBody` renders from this, and `hasProviderRateLimitContent`
 * derives its boolean from it, so the two can't drift out of sync the way two
 * independently-written boolean checks could.
 */
export type ProviderRateLimitViewState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "empty" }
  | {
      readonly kind: "data";
      readonly data: ProviderRateLimits;
      /**
       * True when `data` is a retained last-known-good reading shown after the
       * latest poll failed - a transient envelope reason
       * (`usage_fetch_failed`/`timeout`/`connection_failed` retaining a
       * `lastGood`) or a thrown query-level refetch over good data - rather
       * than a fresh reading. The Settings card dims it in place and surfaces a
       * failed-refresh note, the same degraded treatment the header popover
       * gives this state. Always `false` for a fresh reading, and for an
       * authoritative `available: false` reason (which replaces the picture).
       */
      readonly degraded: boolean;
      /**
       * The specific transient reason driving `degraded` when the envelope
       * itself is the cause, so the caller can show that plain-language copy
       * instead of the generic "refresh failed". `null` when not degraded, or
       * degraded only because the query's own last fetch threw (no specific
       * wire reason to report), mirroring
       * `PopoverProviderRateLimitState.degradedReason`.
       */
      readonly degradedReason: RateLimitUnavailableReason | null;
      /**
       * Epoch-ms time of the reading being shown - the ORIGINAL `lastGoodAt`,
       * never the failed attempt's time, so a dimmed reading's "Updated Xm ago"
       * can't read as fresh. `null` only for an authoritative unavailable arm
       * (nothing dated to show).
       */
      readonly lastGoodAt: number | null;
    };

export function resolveProviderRateLimitViewState(
  props: ProviderRateLimitQueryState,
): ProviderRateLimitViewState {
  if (props.isPending && props.isFetching) return { kind: "loading" };
  const envelope = props.envelope ?? null;
  // Retention through a transient failure (`usage_fetch_failed`, `timeout`,
  // `connection_failed`) or a thrown query-level refresh failure resolves to
  // the envelope's last usable reading here, same as the popover. TanStack
  // keeps successful `data` when a background refetch throws, so `isError`
  // must only win when there is no cached snapshot to render. An authoritative
  // reason (`rate_limits_not_available` and friends) still replaces the
  // picture entirely, same as before.
  const data = resolveRetainedProviderRateLimits(envelope);
  if (data !== null) {
    // Degradation and the retained timestamp only apply to an *available*
    // reading. An authoritative `available: false` reason replaces the picture
    // outright (`resolveRetainedProviderRateLimits` already decided nothing is
    // shown dimmed), so it carries no stale treatment and no timestamp.
    const degradedReason = data.available
      ? envelopeDegradedReason(envelope)
      : null;
    return {
      kind: "data",
      data,
      degraded: data.available && (props.isError || degradedReason !== null),
      degradedReason,
      lastGoodAt: data.available ? (envelope?.lastGoodAt ?? null) : null,
    };
  }
  if (props.isError) return { kind: "error" };
  // No reading and no failure to report, but work is in flight - which
  // includes a read still collecting an answer the host kept after we stopped
  // waiting for it (`fetchProviderRateLimits` holds the fetch open for that
  // window). Without this the section fell through to `empty` and rendered a
  // blank card for the whole recovery window, then popped to data. `empty`
  // still covers the genuinely-nothing case, where nothing is fetching.
  if (props.isFetching) return { kind: "loading" };
  return { kind: "empty" };
}

/**
 * Whether `ProviderRateLimitBody` has a reading (or its loading or error line)
 * for `props`, rather than its "No rate limits reported." line. Lets a caller
 * that wraps the body in its own chrome (a border, padding) skip that chrome
 * when there is nothing to report. Kept out of `provider-rate-limit-views.tsx` (a
 * component-only file) since a plain function export there breaks React Fast
 * Refresh's component-boundary detection.
 */
export function hasProviderRateLimitContent(
  props: ProviderRateLimitQueryState,
): boolean {
  return resolveProviderRateLimitViewState(props).kind !== "empty";
}

// Exhaustive set of `reason` codes the host emits (`provider-rate-limits.ts`,
// `rate-limits/{codex,claude,openrouter,kilocode}.ts`, `rate-limits/common.ts`)
// - the wire field is a machine identifier, not display copy.
// `Record<RateLimitUnavailableReason, string>` (not `Record<string, string>`)
// makes this exhaustive at compile time: adding a reason to the protocol's
// closed enum without adding a label here fails the build instead of silently
// showing a raw, underscore-joined reason code. Homed here (a non-component
// module) rather than in `provider-rate-limit-views.tsx` so both the Settings
// card body and the header popover can share it without a plain-function export
// breaking that file's React Fast Refresh component-boundary detection.
const RATE_LIMIT_UNAVAILABLE_REASON_LABELS: Record<
  RateLimitUnavailableReason,
  string
> = {
  cli_not_found: "the CLI isn't installed",
  unsupported_provider: "this provider isn't supported",
  invalid_response: "the provider returned an unexpected response",
  timeout: "the request timed out",
  connection_failed: "couldn't connect to the provider",
  sdk_incompatible: "this SDK version doesn't support usage limits",
  rate_limits_not_available: "not available for this account",
  not_signed_in: "the CLI isn't signed in",
  insufficient_permissions:
    "this account doesn't have permission to view usage",
  // Transient - the CLI's own usage-HTTP fetch failed (timeout, a 401 with a
  // failed refresh, an unseeded 429, an empty body), NOT an account/auth
  // capability problem like `rate_limits_not_available`. Distinct wording is
  // the point: this recovers on its own (the host's post-failure floor plus
  // the next poll), so it must never read like a permanent account issue.
  usage_fetch_failed: "failed to fetch usage",
};

export function formatUnavailableReason(
  reason: RateLimitUnavailableReason,
): string {
  return RATE_LIMIT_UNAVAILABLE_REASON_LABELS[reason];
}

/** One run of a chat-credential notice; `code` runs name a setting or variable. */
export interface ChatCredentialNoticePart {
  readonly text: string;
  readonly code: boolean;
}

const CLOUD_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
};

/** The plan a provider's chats bill when nothing else is configured. */
function planName(provider: ProviderId): string {
  return provider === "claude-code" ? "Claude" : providerDisplayName(provider);
}

/**
 * What every surface says, in place of "Usage limits unavailable", when the
 * host reports that chats on `provider`'s account use a credential other than
 * the plan. Parts rather than a string so a surface that can style the
 * variable name does; `chatCredentialNoticeText` joins them for the ones that
 * cannot.
 */
export function formatChatCredentialNotice(
  provider: ProviderId,
  credential: RateLimitChatCredential,
): ReadonlyArray<ChatCredentialNoticePart> {
  const text = (value: string): ChatCredentialNoticePart => ({
    text: value,
    code: false,
  });
  const code = (value: string): ChatCredentialNoticePart => ({
    text: value,
    code: true,
  });
  const plan = planName(provider);
  const noPlanLimits = `, not your ${plan} plan, so there are no plan limits to show.`;
  switch (credential.kind) {
    case "api-key":
      if (credential.source === "apiKeyHelper") {
        return [
          text("Agents here are billed to the key from your "),
          code("apiKeyHelper"),
          text(noPlanLimits),
        ];
      }
      if (credential.source === "/login managed key") {
        return [
          text(
            `Agents here are billed to your Anthropic Console key${noPlanLimits}`,
          ),
        ];
      }
      return [
        text("Agents here are billed to "),
        code(credential.source),
        text(noPlanLimits),
      ];
    case "token":
      return [
        text("Agents here sign in with "),
        code(credential.source),
        text(` instead of your ${plan} login.`),
      ];
    case "cloud-provider":
      return [
        text(
          `Agents here run on ${ownValue(CLOUD_PROVIDER_NAMES, credential.source) ?? credential.source}, so there are no plan limits to show.`,
        ),
      ];
  }
}

export function chatCredentialNoticeText(
  provider: ProviderId,
  credential: RateLimitChatCredential,
): string {
  return formatChatCredentialNotice(provider, credential)
    .map((part) => part.text)
    .join("");
}

/**
 * The header popover's per-provider display state - richer than
 * `resolveProviderRateLimitViewState` (which the Settings card uses) because
 * this surface distinguishes cold-load from degraded from never-fetched-error,
 * each with its own treatment (skeleton bars / dimmed stale reading
 * / plain-language error + retry):
 *
 * - `cold`: no data has ever arrived and no fetch has failed yet -> skeleton.
 * - `error`: no data has ever arrived and the fetch failed (transport-level,
 *   not a provider `available: false` response) -> generic retry message.
 * - `unavailable`: the pull succeeded but the provider reports it can't surface
 *   usage (CLI missing, wrong account, etc.) -> mapped plain-language message.
 * - `ready`: usable snapshot present. `degraded` is true when the latest poll
 *   failed but a last-known-good reading is still shown (dimmed).
 */
export type PopoverProviderRateLimitState =
  | { readonly kind: "cold" }
  | { readonly kind: "error" }
  | {
      readonly kind: "unavailable";
      readonly provider: ProviderRateLimits["provider"];
      readonly reason: RateLimitUnavailableReason;
      /** The credential chats use instead of the plan, when the host named one. */
      readonly chatCredential: RateLimitChatCredential | null;
    }
  | {
      readonly kind: "ready";
      readonly data: AvailableProviderRateLimits;
      readonly degraded: boolean;
      /**
       * The specific transient reason driving `degraded`, when the envelope
       * itself is the cause (a `lastGood` reading retained across
       * `usage_fetch_failed`/`timeout`/`connection_failed`) - lets the caller
       * show that plain-language message instead of the generic "refresh
       * failed" text. `null` when `degraded` is `false`, or when it's `true`
       * only because the query's own last (background) fetch attempt threw
       * (TanStack retaining old data across a thrown exception) - that case
       * has no specific wire reason to report.
       */
      readonly degradedReason: RateLimitUnavailableReason | null;
    };

export function resolvePopoverProviderRateLimitState(
  props: ProviderRateLimitQueryState,
): PopoverProviderRateLimitState {
  const envelope = props.envelope ?? null;
  if (envelope === null || envelope.latest === null) {
    // Nothing usable yet. `ephemeralProcess` queries are read only by
    // `fetchProviderRateLimits` and are therefore disabled as query observers;
    // before the first fetch starts, they can be pending-but-not-fetching
    // without that representing a failed read. Once a fetch actually fails,
    // TanStack moves the observer out of `isPending` and into `isError`,
    // revealing retryable error content instead of staying hidden in Overview.
    //
    // `isError` is consulted rather than inferred from "idle with no data". A
    // read we stopped waiting for is not an error yet: the fetch stays open
    // through its one delayed collection, so the observer reads as fetching
    // for that window. Inferring a failure from idleness would report one
    // anyway on a COLD read, and then silently succeed when the collection
    // landed. A read that genuinely failed - including one whose collection
    // also went unheard - arrives here with `isError` true and reports.
    return props.isFetching || props.isPending || !props.isError
      ? { kind: "cold" }
      : { kind: "error" };
  }
  const data = resolveRetainedProviderRateLimits(envelope);
  if (data === null) {
    // Unreachable in practice (`envelope.latest !== null` was just checked
    // above, and `resolveRetainedProviderRateLimits` only returns `null` when
    // the envelope or its `latest` is `null`) - kept for type-safety.
    return props.isFetching || props.isPending
      ? { kind: "cold" }
      : { kind: "error" };
  }
  if (!data.available) {
    // Authoritative unavailable reason (`rate_limits_not_available` and
    // friends), or a transient reason with no retained `lastGood` yet -
    // either way `resolveRetainedProviderRateLimits` already decided there's
    // nothing to show dimmed, so this replaces the picture entirely.
    return {
      kind: "unavailable",
      provider: data.provider,
      reason: data.reason,
      chatCredential: data.chatCredential ?? null,
    };
  }
  // A last-known-good snapshot is present, either fresh (`data` came straight
  // from `envelope.latest`) or retained across a transient failure (`data`
  // came from `envelope.lastGood`, in which case `envelopeDegradedReason`
  // below reports which transient reason it's standing in for). `props.isError`
  // covers the other degrade path: the query's own most recent (background)
  // fetch attempt threw (TanStack retaining old data across that exception) -
  // the degraded state, shown dimmed rather than replaced, generic
  // copy since a thrown exception has no specific wire reason to report.
  const reason = envelopeDegradedReason(envelope);
  return {
    kind: "ready",
    data,
    degraded: props.isError || reason !== null,
    degradedReason: reason,
  };
}

/**
 * `SNAKE_CASE`/`snake_case` token → Title Case, for any enum value that isn't
 * in one of the bespoke display-name maps elsewhere (a forward-compat
 * fallback for values a backend adds before those maps update) - used for
 * provider enum tokens (`provider-rate-limit-views.tsx`, which are already
 * lowercase) and, directly from `rate-limit-popover.tsx`, Traycer's own
 * `SubscriptionStatus` (e.g. `"ULTRA_1X_V3"`, upper-case), so the rest of
 * each word is explicitly lower-cased rather than left as-is. Homed here (a
 * non-component module) rather than a component file so callers can share it
 * without a plain-function export breaking that file's React Fast Refresh
 * component-boundary detection.
 */
export function titleCaseFromToken(value: string): string {
  return value
    .split("_")
    .filter((word) => word.length > 0)
    .map((word) => `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`)
    .join(" ");
}

/**
 * A provider's plan/tier label, where one is fetched - the header popover
 * shows this as a chip next to the provider name, where the
 * provider reports one. Codex (`planType`), Claude Code (`subscriptionType`),
 * Grok (`subscriptionTier`) and Antigravity (`planName`) report a plan/tier;
 * OpenRouter, Kilo Code,
 * Hugging Face and Cursor have no analogous field, so they always resolve to
 * `null` and render no chip.
 */
export function resolveProviderPlanLabel(
  data: AvailableProviderRateLimits,
): string | null {
  switch (data.provider) {
    case "codex":
      return data.planType !== null ? titleCaseFromToken(data.planType) : null;
    case "claude-code":
      return data.subscriptionType !== null
        ? titleCaseFromToken(data.subscriptionType)
        : null;
    // Grok reports a branded, display-ready tier token ("SuperGrok",
    // "SuperGrok Heavy"), not a SNAKE_CASE enum - so it's shown verbatim
    // rather than through `titleCaseFromToken`, which would lower-case the
    // intra-word capital ("Supergrok").
    case "grok":
      return data.subscriptionTier;
    case "opencode":
      return "Go";
    // Antigravity's plan is the Cloud Code tier's display name ("Google AI
    // Pro"), already display-ready, so it is shown verbatim.
    case "antigravity":
      return data.planName;
    // None of the credit providers report a tier - Hugging Face's billing-usage
    // endpoint carries no plan field either, and Cursor's current-period usage
    // reports the plan's SIZE (an included-credit allowance) but never its
    // NAME - so all four render no chip. Kimi's usage endpoint carries no plan
    // field either.
    case "openrouter":
    case "kilocode":
    case "huggingface":
    case "cursor":
    case "kimi":
      return null;
  }
}
