import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";

export const ANTIGRAVITY_USAGE_REQUIREMENT = {
  method: "host.getRateLimitUsage",
  version: { major: 6, minor: 1 },
} as const;

export function supportsAntigravityUsage(
  version: NegotiatedMethodVersion,
): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === 6 &&
    version.minor >= 1
  );
}
