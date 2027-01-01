import { GUI_HARNESS_BY_PROVIDER_ID } from "@traycer-clients/shared/providers/provider-harness-ids";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

export interface OrderedProvider {
  readonly providerId: ProviderId;
  readonly harnessId: GuiHarnessId;
}

const PROVIDER_ID_ORDER = [
  "codex",
  "claude-code",
  "antigravity",
  "opencode",
  "traycer",
  "openrouter",
  "huggingface",
  "droid",
  "cursor",
  "copilot",
  "grok",
  "kiro",
  "kilocode",
  "kimi",
  "qwen",
  "amp",
  "devin",
  "pi",
  "hermes",
  "omp",
  "reasonix",
  "commandcode",
] as const satisfies ReadonlyArray<ProviderId>;

type MissingProviderIdFromOrder = Exclude<
  ProviderId,
  (typeof PROVIDER_ID_ORDER)[number]
>;

type ExhaustiveOrderedProviders = [MissingProviderIdFromOrder] extends [never]
  ? ReadonlyArray<OrderedProvider>
  : readonly [
      "Missing ProviderId in PROVIDER_ID_ORDER",
      MissingProviderIdFromOrder,
    ];

export const ORDERED_PROVIDERS: ExhaustiveOrderedProviders =
  PROVIDER_ID_ORDER.map((providerId) => ({
    providerId,
    harnessId: GUI_HARNESS_BY_PROVIDER_ID[providerId],
  }));

/**
 * `ORDERED_PROVIDERS` split into two groups - effectively enabled first, the
 * rest after - each keeping its `ORDERED_PROVIDERS` relative order.
 *
 * Keep disabled providers visible for sign-in. Stable ordering within
 * each group prevents visual churn as enablement settles.
 */
export function orderProvidersByEnablement(
  isEnabled: (providerId: ProviderId) => boolean,
): ReadonlyArray<OrderedProvider> {
  return [
    ...ORDERED_PROVIDERS.filter((provider) => isEnabled(provider.providerId)),
    ...ORDERED_PROVIDERS.filter((provider) => !isEnabled(provider.providerId)),
  ];
}

const DEFAULT_PROVIDER_ID_ORDER = PROVIDER_ID_ORDER;
const DEFAULT_GUI_HARNESS_ORDER = ORDERED_PROVIDERS.map(
  (provider) => provider.harnessId,
);

const UNKNOWN_PROVIDER_RANK = Number.MAX_SAFE_INTEGER;

export function providerIdToGuiHarnessId(providerId: ProviderId): GuiHarnessId {
  return GUI_HARNESS_BY_PROVIDER_ID[providerId];
}

/**
 * Map harnesses to providers for profiles and usage, including Traycer
 * Inference. Use `providerCliIdForHarness` for external CLI login checks.
 */
export function guiHarnessIdToProviderId(
  harnessId: GuiHarnessId,
): ProviderId | null {
  return (
    ORDERED_PROVIDERS.find((provider) => provider.harnessId === harnessId)
      ?.providerId ?? null
  );
}

/**
 * Keep CLI exceptions explicit so the two mappings share one provider list.
 */
const HARNESS_IDS_WITHOUT_PROVIDER_CLI: ReadonlySet<GuiHarnessId> = new Set([
  "traycer",
]);

/**
 * Provider-CLI-scoped projection of `guiHarnessIdToProviderId`: identical
 * except it returns `null` for `HARNESS_IDS_WITHOUT_PROVIDER_CLI` members.
 * Use this when checking, seeding or migrating logins so providers without
 * a CLI bypass login checks.
 */
export function providerCliIdForHarness(
  harnessId: GuiHarnessId,
): ProviderId | null {
  if (HARNESS_IDS_WITHOUT_PROVIDER_CLI.has(harnessId)) return null;
  return guiHarnessIdToProviderId(harnessId);
}

export function providerDisplayName(providerId: ProviderId): string {
  if (providerId === "traycer") return "Traycer Inference";
  return PROVIDER_DISPLAY_NAMES[providerId];
}

export function providerOrderRank(providerId: ProviderId): number {
  return rankInOrder(DEFAULT_PROVIDER_ID_ORDER, providerId);
}

export function sortGuiHarnessesByProviderOrder<
  T extends { readonly id: GuiHarnessId },
>(harnesses: ReadonlyArray<T>): ReadonlyArray<T> {
  return stableSortByRank(harnesses, (harness) =>
    rankInOrder(DEFAULT_GUI_HARNESS_ORDER, harness.id),
  );
}

export function sortProviderStatesByProviderOrder<
  T extends { readonly providerId: ProviderId },
>(providers: ReadonlyArray<T>): ReadonlyArray<T> {
  return stableSortByRank(providers, (provider) =>
    rankInOrder(DEFAULT_PROVIDER_ID_ORDER, provider.providerId),
  );
}

function rankInOrder<T extends string>(
  order: ReadonlyArray<T>,
  value: T,
): number {
  const index = order.indexOf(value);
  return index === -1 ? UNKNOWN_PROVIDER_RANK : index;
}

function stableSortByRank<T>(
  items: ReadonlyArray<T>,
  rank: (item: T) => number,
): ReadonlyArray<T> {
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .toSorted((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}
