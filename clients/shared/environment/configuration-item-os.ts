// Authn stores an all-OS row as `any` and answers `os: null` for a kind with
// no per-OS rows. A per-OS kind's all-OS bucket stays `any` on the wire.
// Readers treat null and `any` as the same row; the items ingress rewrites
// null to `any` so a query consumer sees one token.
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentConfigurationItemsResponse } from "@traycer/protocol/host/environment/configuration-contracts";

/** True for the all-OS bucket, whether the wire said null or `any`. */
export function isAllOs(
  os: EnvironmentOs | null | undefined,
): os is null | undefined | "any" {
  return os == null || os === "any";
}

/** The client's all-OS token. A missing os is the all-OS bucket. */
export function configurationItemOs(
  os: EnvironmentOs | null | undefined,
): EnvironmentOs {
  return os ?? "any";
}

/** Equal, or both the all-OS bucket. A concrete OS never matches another. */
export function sameConfigurationOs(
  left: EnvironmentOs | null | undefined,
  right: EnvironmentOs | null | undefined,
): boolean {
  return left === right || (isAllOs(left) && isAllOs(right));
}

/**
 * Rewrites a non-per-OS row's null `os` to `any` once, where items enter
 * the client. A response that already uses `any` is returned as it arrived.
 */
export function normaliseConfigurationItemsResponse(
  response: EnvironmentConfigurationItemsResponse,
): EnvironmentConfigurationItemsResponse {
  if (!response.items.some((item) => item.os === null)) return response;
  return {
    items: response.items.map((item) =>
      item.os === null ? { ...item, os: "any" } : item,
    ),
  };
}
