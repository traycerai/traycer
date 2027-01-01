import { negotiatedVersionMeetsRequirement } from "@traycer-clients/shared/host-transport/host-messenger";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";

// environment.status@1.1 introduced planes. Older or unadvertised methods
// provide no cohort or date. The picker may show a disabled update row.
// A null handshake means support is still unknown.
export const STATUS_PLANES_REQUIRED_HOST_VERSION = {
  method: "environment.status",
  version: { major: 1, minor: 1 },
} as const;

export function statusPlanesSupported(
  negotiated: NegotiatedMethodVersion,
): boolean {
  if (negotiated === null || negotiated === false) return false;
  return negotiatedVersionMeetsRequirement(
    negotiated,
    STATUS_PLANES_REQUIRED_HOST_VERSION,
  );
}
