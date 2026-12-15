import { weakMapMemoize } from "reselect";
import {
  parseKnownHostNotificationPayloadForKind,
  parseHostNotificationChatSender,
  type HostNotificationCloudEntryV210,
  type HostNotificationKnownPayload,
} from "@traycer/protocol/host/notifications/contracts";

// Marker overlays replace the entry but retain its immutable wire payload.
// A payload can only be used under the kind it was validated against.
const validate = weakMapMemoize(
  (
    payload: HostNotificationCloudEntryV210["payload"],
    kind: HostNotificationCloudEntryV210["kind"],
  ) => {
    const known = parseKnownHostNotificationPayloadForKind(kind, payload);
    const sender =
      known === null || known.kind === "epic"
        ? null
        : parseHostNotificationChatSender(payload);
    // Presentation reads the raw sender. Navigation uses only a sender that
    // the parsed payload keeps. Payload schemas leave that field opaque.
    const chatSender = known !== null && "sender" in known ? sender : null;
    return { known, sender, chatSender };
  },
);

export function validatedFeedPayload(entry: HostNotificationCloudEntryV210) {
  return validate(entry.payload, entry.kind);
}

export function knownFeedPayload(
  entry: HostNotificationCloudEntryV210,
): HostNotificationKnownPayload | null {
  return validatedFeedPayload(entry).known;
}
