// Versioned native-notification activation envelope. Native display paths
// (native OS notifications, not in-app Sonner toasts, which already hold the
// row object) wrap the route payload with feed correlation and origin-host
// context so a click can be acknowledged against the right row and guarded
// against a stale/switched host, without leaking any of that identity into
// analytics or logs.

import {
  chatLinkSchema,
  type ChatLink,
  taskLinkSchema,
  type TaskLink,
} from "@traycer-clients/shared/platform/chat-link";
import {
  addToBotLinkSchema,
  type AddToBotLink,
} from "@traycer-clients/shared/platform/add-to-bot-link";
import {
  parseNotificationPayload,
  type NotificationPayload,
} from "@/lib/notifications/payload";
import type { NotificationChimeEventType } from "@/lib/notifications/notification-chime";
import {
  commentNoticeOf,
  type CommentNotice,
} from "@/lib/notifications/comment-notice";
import {
  parseHostNotificationChatSender,
  parseKnownHostNotificationPayload,
  type HostNotificationChatSender,
} from "@traycer/protocol/host/notifications/payloads";

const ENVELOPE_KIND = "notificationActivation";
const ENVELOPE_VERSION = 1;

export type NotificationActivationEnvelopeFeedSource =
  | "host"
  | "cloud"
  | "app-local"
  | "global";

export interface NotificationActivationEnvelopeFeed {
  readonly source: NotificationActivationEnvelopeFeedSource;
  readonly id: string;
}

export interface NotificationActivationEnvelopeV1 {
  readonly kind: typeof ENVELOPE_KIND;
  readonly version: typeof ENVELOPE_VERSION;
  readonly route: NotificationPayload;
  readonly feed: NotificationActivationEnvelopeFeed;
  readonly chimeEventType: NotificationChimeEventType;
  /** Active host id captured at emission time for a host-sourced row; `null`
   * for app-local/global rows, which carry no host binding. */
  readonly originHostId: string | null;
  /** Who one chat's notification is from, so a relayed toast can draw its
   * mark without the row; `null` for a batch, a row that says nothing, and
   * an envelope from a build before senders. */
  readonly sender: HostNotificationChatSender | null;
  /** What a comment's notification says in the app, so a relayed toast reads
   * as the row does. Absent for a batch and for anything but a comment. */
  readonly comment?: CommentNotice;
  /** The person a push was sent to: the first 16 hex characters of their user
   * id's SHA-256. `null` for a notification the app shows itself, and for a
   * push from before they named one. */
  readonly recipient: string | null;
}

export function buildNotificationActivationEnvelope(input: {
  readonly route: NotificationPayload;
  readonly feed: NotificationActivationEnvelopeFeed;
  readonly chimeEventType: NotificationChimeEventType;
  readonly originHostId: string | null;
  readonly sender: HostNotificationChatSender | null;
  readonly comment?: CommentNotice | null;
}): NotificationActivationEnvelopeV1 {
  return {
    kind: ENVELOPE_KIND,
    version: ENVELOPE_VERSION,
    route: input.route,
    feed: input.feed,
    chimeEventType: input.chimeEventType,
    originHostId: input.originHostId,
    sender: input.sender,
    ...envelopeComment(input.comment ?? null),
    recipient: null,
  };
}

function envelopeComment(
  comment: CommentNotice | null,
): Pick<NotificationActivationEnvelopeV1, "comment"> {
  return comment === null ? {} : { comment };
}

/** The v1 decoder accepts in-flight global activations from older apps.
 * This reconstructs the same shape from an envelope's structured feed field
 * without importing the store layer. The cloud feed id is scoped to
 * `notificationId` alone (server-owned identity) - `originHostId` is not
 * part of it; it stays on the envelope for the focus-bridge's separate
 * origin-availability guard. */
export function feedIdFromEnvelopeFeed(
  feed: NotificationActivationEnvelopeFeed,
): string {
  if (feed.source === "cloud") {
    return `cloud:${encodeURIComponent(feed.id)}`;
  }
  return `${feed.source}:${feed.id}`;
}

export type ParsedNotificationActivationPayload =
  | { readonly kind: "v1"; readonly envelope: NotificationActivationEnvelopeV1 }
  | { readonly kind: "legacy"; readonly payload: NotificationPayload }
  | { readonly kind: "taskLink"; readonly link: TaskLink }
  | { readonly kind: "chatLink"; readonly link: ChatLink }
  | { readonly kind: "connectorLink"; readonly link: AddToBotLink }
  | { readonly kind: "unknown" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function parseEnvelopeFeed(
  value: unknown,
): NotificationActivationEnvelopeFeed | null {
  if (!isRecord(value)) return null;
  const source = value.source;
  if (
    source !== "host" &&
    source !== "cloud" &&
    source !== "app-local" &&
    source !== "global"
  ) {
    return null;
  }
  const id = value.id;
  if (typeof id !== "string" || id.length === 0) return null;
  return { source, id };
}

function parseEnvelopeV1(
  value: Record<string, unknown>,
): NotificationActivationEnvelopeV1 | null {
  if (value.kind !== ENVELOPE_KIND || value.version !== ENVELOPE_VERSION) {
    return null;
  }
  const route = parseNotificationPayload(value.route);
  if (route === null) return null;
  const feed = parseEnvelopeFeed(value.feed);
  if (feed === null) return null;
  const chimeEventType = parseChimeEventType(value.chimeEventType);
  const originHostId = value.originHostId;
  if (originHostId !== null && typeof originHostId !== "string") {
    return null;
  }
  return {
    kind: ENVELOPE_KIND,
    version: ENVELOPE_VERSION,
    route,
    feed,
    chimeEventType,
    originHostId,
    sender: parseHostNotificationChatSender(value),
    ...envelopeComment(
      commentNoticeOf(parseKnownHostNotificationPayload(value.comment)),
    ),
    recipient: typeof value.recipient === "string" ? value.recipient : null,
  };
}

function parseChimeEventType(value: unknown): NotificationChimeEventType {
  // The short-lived per-event chime schema called this lane
  // `collaboration`. Preserve in-flight native notification envelopes created
  // by that version while exposing only the broader `info` identity now.
  if (value === "collaboration") return "info";
  if (
    value === "needs_action" ||
    value === "failure" ||
    value === "done" ||
    value === "info"
  ) {
    return value;
  }
  // Older V1 envelopes did not carry cue identity. Treat their one in-flight
  // relay as the least urgent configured sound while preserving click routing.
  return "done";
}

/**
 * Parses a native-notification click payload. Accepts the versioned V1
 * envelope first (route + feed correlation + nullable origin host), falls
 * back to a legacy raw route payload with no feed identity, then to a link
 * the shell delivers over the same channel, and reports
 * `unknown` for anything unrecognized so the caller can fall back to opening
 * the center rather than silently dropping the click.
 */
export function parseNotificationActivationPayload(
  value: unknown,
): ParsedNotificationActivationPayload {
  if (isRecord(value)) {
    const envelope = parseEnvelopeV1(value);
    if (envelope !== null) return { kind: "v1", envelope };
  }
  const legacy = parseNotificationPayload(value);
  if (legacy !== null) return { kind: "legacy", payload: legacy };
  const task = taskLinkSchema.safeParse(value);
  if (task.success) return { kind: "taskLink", link: task.data };
  const chat = chatLinkSchema.safeParse(value);
  if (chat.success) return { kind: "chatLink", link: chat.data };
  const connector = addToBotLinkSchema.safeParse(value);
  if (connector.success) return { kind: "connectorLink", link: connector.data };
  return { kind: "unknown" };
}
