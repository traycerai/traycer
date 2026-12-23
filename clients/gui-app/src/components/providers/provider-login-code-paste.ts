import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type {
  ProviderId,
  ProviderLoginCapability,
} from "@traycer/protocol/host/provider-schemas";

/** The attempt marker belongs to Antigravity; older hosts only have a provider-wide capability. */
export function providerLoginAcceptsCode(
  providerId: ProviderId,
  capability: ProviderLoginCapability | null,
  acceptsCode: boolean | null | undefined,
  version: SchemaVersion | null,
): boolean {
  const providerSupportsPaste = (capability?.codePaste ?? null) !== null;
  if (providerId !== "antigravity") return providerSupportsPaste;
  if (typeof acceptsCode === "boolean") return acceptsCode;
  if (version?.major === 1 && version.minor < 7) return providerSupportsPaste;
  return false;
}
