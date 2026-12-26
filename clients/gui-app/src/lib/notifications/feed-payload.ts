import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { weakMapMemoize } from "reselect";
import {
  parseKnownHostNotificationPayloadForKind,
  parseHostNotificationChatSender,
  parseHostOperationCommonPayload,
  type HostNotificationCloudEntryV216,
  type HostNotificationKnownPayload,
} from "@traycer/protocol/host/notifications/contracts";

// Marker overlays replace the entry but retain its immutable wire payload.
// A payload can only be used under the kind it was validated against.
const validate = weakMapMemoize(
  (
    payload: HostNotificationCloudEntryV216["payload"],
    kind: HostNotificationCloudEntryV216["kind"],
  ) => {
    const parsed = parseKnownHostNotificationPayloadForKind(kind, payload);
    // Host and cloud rows are routed directly from this validated payload.
    const known =
      parsed &&
      "chatId" in parsed &&
      typeof parsed.chatId === "string" &&
      !("surface" in parsed && parsed.surface === "terminal")
        ? { ...parsed, chatId: cloudChatIdOf(parsed.chatId) }
        : parsed;
    const sender =
      known === null || known.kind === "epic"
        ? null
        : parseHostNotificationChatSender(payload);
    // Presentation reads the raw sender. Navigation uses only a sender that
    // the parsed payload keeps. Payload schemas leave that field opaque.
    const chatSender = known !== null && "sender" in known ? sender : null;
    // Future operations can carry common copy even when the kind-specific
    // payload is unknown.
    const common =
      kind === "host.operation.finished"
        ? parseHostOperationCommonPayload(payload)
        : null;
    return { known, sender, chatSender, common };
  },
);

export function validatedFeedPayload(entry: HostNotificationCloudEntryV216) {
  return validate(entry.payload, entry.kind);
}

/** Whether the row is a reply its sender marked as one the person can skip. */
export function isSkippableReply(
  known: HostNotificationKnownPayload | null,
): boolean {
  return known?.kind === "chat" && known.personReply?.reading === "skippable";
}

export function knownFeedPayload(
  entry: HostNotificationCloudEntryV216,
): HostNotificationKnownPayload | null {
  return validatedFeedPayload(entry).known;
}
