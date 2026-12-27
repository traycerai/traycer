import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
} from "@traycer-clients/shared/platform/connector-return";
import { sha256Utf8Hex } from "@traycer/protocol/environment/canonical-sha256";
import { scopedPersistKey } from "@/lib/persist";

/**
 * Older desktop and mobile stores reject their whole list on an unknown
 * field. Keep this optional display hint apart from the private record.
 * One opaque marker per row, with no verifier, bot details or return data.
 * A missing or replaced marker means only the attempt itself can finish it.
 */
export function firstConnectMarker(
  record: ConnectorAttemptRecord,
  scope: ConnectorAttemptScope,
) {
  const { environmentId, selection, attemptId } = record;
  const key = scopedPersistKey(
    "connector-first-connect",
    sha256Utf8Hex(
      JSON.stringify([
        scope.userId,
        scope.familyId,
        environmentId,
        selection.catalogueId,
      ]),
    ),
  );
  const value = sha256Utf8Hex(attemptId);
  return {
    remember() {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // This window still knows what was pressed.
      }
    },
    matches() {
      try {
        return window.localStorage.getItem(key) === value;
      } catch {
        return false;
      }
    },
    forget() {
      try {
        if (window.localStorage.getItem(key) === value)
          window.localStorage.removeItem(key);
      } catch {
        // The next press has its own attempt id.
      }
    },
  };
}
