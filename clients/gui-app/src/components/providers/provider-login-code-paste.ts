import type {
  ProviderId,
  ProviderLoginCapability,
} from "@traycer/protocol/host/provider-schemas";

/** The attempt marker belongs to Antigravity; other providers use the provider-wide capability. */
export function providerLoginAcceptsCode(
  providerId: ProviderId,
  capability: ProviderLoginCapability | null,
  acceptsCode: boolean | null | undefined,
): boolean {
  const providerSupportsPaste = (capability?.codePaste ?? null) !== null;
  if (providerId !== "antigravity") return providerSupportsPaste;
  if (typeof acceptsCode === "boolean") return acceptsCode;
  return false;
}
