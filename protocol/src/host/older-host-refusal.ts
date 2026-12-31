import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  STATUS_ONLY_FLOOR_MANIFEST,
  STATUS_ONLY_METHOD,
} from "@traycer/protocol/host/status-only-floor";

const OLDER_HOST_REASON =
  "That computer runs an older Traycer. Update Traycer there to use it from here.";

/**
 * A host refusal as the person should read it. Hosts up to 1.5.4 require every
 * name of the frozen floor from a client, so they refuse one built from this
 * tree with the list of those names and the advice to update the client. This
 * side has moved past that floor: the host is the leg to update. Only such a
 * host asks for those names; any other refusal is returned as it came.
 */
export function readHostRefusal(details: FatalErrorDetails): FatalErrorDetails {
  if (details.code !== "INCOMPATIBLE") return details;
  const asksForOldFloor = (details.incompatibleMethods ?? []).some(
    ({ method, blocking }) =>
      blocking === "client-missing-method" &&
      method !== STATUS_ONLY_METHOD &&
      Object.hasOwn(STATUS_ONLY_FLOOR_MANIFEST, method),
  );
  if (!asksForOldFloor) return details;
  return {
    ...details,
    reason: OLDER_HOST_REASON,
    upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
  };
}
