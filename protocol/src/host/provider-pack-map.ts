import {
  PROVIDER_ID_VALUES,
  type ProviderId,
} from "@traycer/protocol/host/provider-ids";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";

/**
 * Static provider ↔ pack mapping shared by OSS clients, `authn-v3`, and
 * `traycer-host` so Environment `CLI & Args` (`pack_policy`) and
 * `Differs on … ›` (`cli_path` keyed by `<harnessId>` vs `pack_policy` keyed by
 * `<packId>`) resolve with zero host connections (including 0-host teams).
 */

/**
 * Providers that never ship a Traycer-managed binary pack and default to
 * `{ kind: "path" }` when no `cli_path` override is set.
 */
export const PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES = [
  "hermes",
  "commandcode",
  "amp",
  "cursor",
] as const satisfies readonly ProviderId[];

export type ProviderWithoutBundledBinary =
  (typeof PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES)[number];

export type ManagedPackProviderId = Exclude<
  ProviderId,
  ProviderWithoutBundledBinary
>;

export const PROVIDERS_WITHOUT_BUNDLED_BINARY: ReadonlySet<ProviderId> =
  new Set<ProviderId>(PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES);

/**
 * Exhaustive static map from every `ProviderId` in `PROVIDER_ID_VALUES` to its
 * primary managed `packId` (or `null` for `PROVIDERS_WITHOUT_BUNDLED_BINARY`).
 *
 * - OpenCode-family providers (`opencode`, `traycer`, `openrouter`,
 *   `huggingface`) share the `"opencode"` pack (with `"opencode2"` as OpenCode
 *   line 2).
 * - `claude-code` maps to `"claude"`.
 * - `antigravity` maps to `"antigravity-cli"` on Personal / CLI picker surfaces
 *   (and also owns `"antigravity"` on legacy/team ACP surfaces; see
 *   {@link packIdForProviderInEnvironment} and {@link packsForProvider}).
 */
export const PROVIDER_PACK_ID = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
  cursor: null,
  traycer: "opencode",
  grok: "grok",
  qwen: "qwen",
  kiro: "kiro",
  droid: "droid",
  kimi: "kimi",
  copilot: "copilot",
  kilocode: "kilocode",
  openrouter: "opencode",
  amp: null,
  devin: "devin",
  pi: "pi",
  hermes: null,
  omp: "omp",
  huggingface: "opencode",
  reasonix: "reasonix",
  antigravity: "antigravity-cli",
  commandcode: null,
} as const satisfies Readonly<Record<ProviderId, string | null>>;

/**
 * Static map from canonical `harnessId` (`harnessIdOfProvider(providerId)`,
 * e.g. `"claude"` for `"claude-code"`) to its primary managed `packId` (or
 * `null` when the provider has no bundled binary).
 */
export const HARNESS_PACK_ID: Readonly<Record<string, string | null>> =
  Object.freeze(
    Object.fromEntries(
      PROVIDER_ID_VALUES.map((providerId) => [
        harnessIdOfProvider(providerId),
        PROVIDER_PACK_ID[providerId],
      ]),
    ),
  );

/**
 * Every managed pack owned by `providerId` across lines and runtime surfaces.
 */
export function packsForProvider(providerId: ProviderId): readonly string[] {
  if (PROVIDERS_WITHOUT_BUNDLED_BINARY.has(providerId)) {
    return [];
  }
  if (providerId === "antigravity") {
    return ["antigravity", "antigravity-cli"];
  }
  if (
    providerId === "opencode" ||
    providerId === "traycer" ||
    providerId === "openrouter" ||
    providerId === "huggingface"
  ) {
    return ["opencode", "opencode2"];
  }
  const primary = PROVIDER_PACK_ID[providerId];
  return primary === null ? [] : [primary];
}

/** Primary `packId` for `providerId`, or `null` when unmanaged. */
export function packIdForProvider(providerId: ProviderId): string | null {
  return PROVIDER_PACK_ID[providerId];
}

/**
 * Environment-kind-aware `packId` for `providerId`: on Team environments,
 * Antigravity runs its legacy `"antigravity"` pack rather than
 * `"antigravity-cli"`.
 */
export function packIdForProviderInEnvironment(
  providerId: ProviderId,
  environmentKind: "personal" | "team",
): string | null {
  if (providerId === "antigravity" && environmentKind === "team") {
    return "antigravity";
  }
  return PROVIDER_PACK_ID[providerId];
}

/** Primary `packId` for canonical `harnessId`, or `null` if unmanaged/unknown. */
export function packIdForHarness(harnessId: string): string | null {
  return Object.hasOwn(HARNESS_PACK_ID, harnessId)
    ? (HARNESS_PACK_ID[harnessId] ?? null)
    : null;
}

const PACK_TO_PROVIDER_IDS: ReadonlyMap<string, readonly ProviderId[]> =
  (() => {
    const byPack = new Map<string, ProviderId[]>();
    for (const providerId of PROVIDER_ID_VALUES) {
      for (const packId of packsForProvider(providerId)) {
        const existing = byPack.get(packId);
        if (existing !== undefined) {
          existing.push(providerId);
        } else {
          byPack.set(packId, [providerId]);
        }
      }
    }
    const frozen = new Map<string, readonly ProviderId[]>();
    for (const [packId, list] of byPack) {
      frozen.set(packId, Object.freeze([...list]));
    }
    return frozen;
  })();

const PACK_TO_HARNESS_IDS: ReadonlyMap<string, readonly string[]> = (() => {
  const frozen = new Map<string, readonly string[]>();
  for (const [packId, providerIds] of PACK_TO_PROVIDER_IDS) {
    frozen.set(
      packId,
      Object.freeze(providerIds.map((id) => harnessIdOfProvider(id))),
    );
  }
  return frozen;
})();

/** Static record of every known `packId` to the `harnessId[]` sharing that pack. */
export const PACK_HARNESS_IDS: Readonly<Record<string, readonly string[]>> =
  Object.freeze(Object.fromEntries(PACK_TO_HARNESS_IDS));

/**
 * All `ProviderId`s served by `packId` (e.g. `"opencode"` →
 * `["opencode", "traycer", "openrouter", "huggingface"]`). Empty for unknown
 * pack IDs.
 */
export function providerIdsForPack(packId: string): readonly ProviderId[] {
  return PACK_TO_PROVIDER_IDS.get(packId) ?? [];
}

/**
 * All canonical `harnessId`s served by `packId` (used to reconcile `pack_policy`
 * keyed by `packId` with per-host `cli_path` overrides keyed by `harnessId`).
 * Empty for unknown pack IDs.
 */
export function harnessIdsForPack(packId: string): readonly string[] {
  return PACK_TO_HARNESS_IDS.get(packId) ?? [];
}
