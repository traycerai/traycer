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
       * Dim a retained reading after a transient response or thrown refetch.
       * An authoritative unavailable response replaces the reading outright.
       */
      readonly degraded: boolean;
      /**
       * Use specific copy for a transient response. Fresh readings and
       * thrown refetches without a wire reason carry null.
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
  // TanStack keeps successful data when a refetch throws. Prefer retained
  // readings to the query error, as in the header popover.
  const data = resolveRetainedProviderRateLimits(envelope);
  if (data !== null) {
    // If the resolved data itself is unavailable, there is no reading to
    // dim or timestamp.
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
  // With no reading or error, keep the card loading during delayed
  // collection so it doesn't go blank while waiting for the host's answer.
  if (props.isFetching) return { kind: "loading" };
  return { kind: "empty" };
}

/**
 * Loading and error lines count as content for the surrounding frame.
 */
export function hasProviderRateLimitContent(
  props: ProviderRateLimitQueryState,
): boolean {
  return resolveProviderRateLimitViewState(props).kind !== "empty";
}

// Require a label for every wire reason so users never see raw identifiers.
// Share helpers here to keep the views component-only for React Fast Refresh.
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
  // A timeout, failed 401 refresh, unseeded 429 or empty response can
  // recover on a poll after the host's failure delay. Avoid implying a
  // permanent account problem.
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
 * The header shows skeletons for cold reads, retry for failed reads without
 * data, and a mapped message for unavailable responses. Dim a retained
 * reading when the latest refresh failed.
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
       * A transient wire reason explains the dimmed reading. When only the
       * background refetch threw, use a generic message.
       */
      readonly degradedReason: RateLimitUnavailableReason | null;
    };

export function resolvePopoverProviderRateLimitState(
  props: ProviderRateLimitQueryState,
): PopoverProviderRateLimitState {
  const envelope = props.envelope ?? null;
  if (envelope === null || envelope.latest === null) {
    // Ephemeral process queries rely on fetchProviderRateLimits, so their
    // disabled observers can be pending before the first fetch. A delayed
    // collection keeps the fetch open. Show retry only on an explicit error
    // once the query is neither pending nor fetching.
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
    // An authoritative reason or a transient one without a retained reading
    // leaves nothing to dim.
    return {
      kind: "unavailable",
      provider: data.provider,
      reason: data.reason,
      chatCredential: data.chatCredential ?? null,
    };
  }
  // Both a transient response and a thrown refetch can leave usable data.
  // Only the former supplies a wire reason.
  const reason = envelopeDegradedReason(envelope);
  return {
    kind: "ready",
    data,
    degraded: props.isError || reason !== null,
    degradedReason: reason,
  };
}

/**
 * Display fallback for unmapped enum tokens. Lowercase each word's tail
 * so uppercase subscription statuses and lowercase provider tokens agree.
 */
export function titleCaseFromToken(value: string): string {
  return value
    .split("_")
    .filter((word) => word.length > 0)
    .map((word) => `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`)
    .join(" ");
}

/**
 * The popover omits the plan chip when no tier name is available.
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
    // These readings have no plan name. Cursor can report a credit allowance.
    case "openrouter":
    case "kilocode":
    case "huggingface":
    case "cursor":
    case "kimi":
      return null;
  }
}
