import { sandboxOsSchema } from "@traycer/protocol/host/sandbox-control";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import type {
  ChatNotificationPayload,
  NotificationPayload,
  SandboxSetupNotificationPayload,
} from "@/lib/notifications/payload";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";

/** A tapped system notification: where it leads, and which notice it is. */
export interface PushTap {
  readonly payload: NotificationPayload;
  readonly entryId: string | null;
  readonly originHostId: string | null;
}

type Fields = Readonly<Record<string, unknown>>;

function fieldsOf(value: unknown): Fields {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}
const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

function setupOf(route: Fields): SandboxSetupNotificationPayload | null {
  const environmentId = text(route.environmentId);
  const os = sandboxOsSchema.safeParse(route.os);
  const anchor = os.success
    ? sandboxSetupBuildAnchor(os.data)
    : text(route.anchor);
  return route.kind === "sandboxSetup" && environmentId && anchor
    ? { kind: "sandboxSetup", environmentId, anchor }
    : null;
}

function chatOf(
  route: Fields,
  epicId: string,
  chatId: string,
): ChatNotificationPayload {
  const requestId = text(route.requestId);
  const requestBlockId = text(route.requestBlockId);
  const ifGone = setupOf(fieldsOf(route.ifGone));
  return {
    kind: "chat",
    epicId,
    chatId,
    ...(requestId ? { requestId } : {}),
    ...(requestBlockId ? { requestBlockId } : {}),
    ...(ifGone ? { ifGone } : {}),
  };
}

function payloadOf(route: Fields): NotificationPayload | null {
  if (route.kind === "sandboxSetup") return setupOf(route);
  const epicId = text(route.epicId);
  if (!epicId) return null;
  if (route.kind === "epic") return { kind: "epic", epicId };
  const sessionId = text(route.sessionId);
  const tabId = text(route.tabId);
  if (route.kind === "browserSession")
    return sessionId && tabId
      ? {
          kind: "browserSession",
          epicId,
          sessionId,
          tabId,
          requestingChatId: undefined,
        }
      : null;
  const named = text(route.chatId);
  if (!named) return null;
  const chatId = cloudChatIdOf(named);
  switch (route.kind) {
    case "chat":
      return chatOf(route, epicId, chatId);
    case "approval":
      return {
        kind: "approval",
        epicId,
        chatId,
        approvalId: text(route.approvalId) ?? undefined,
        sessionId: undefined,
        artifactId: undefined,
      };
    case "interview":
      return {
        kind: "interview",
        epicId,
        chatId,
        interviewBlockId: text(route.interviewBlockId) ?? undefined,
      };
    case "feedbackDraft": {
      const blockId = text(route.blockId);
      return blockId
        ? { kind: "feedbackDraft", epicId, chatId, blockId }
        : null;
    }
    default:
      return null;
  }
}

/** Reads what the phone shell makes of a tap. Null when it names no place. */
export function parsePushTap(tap: unknown): PushTap | null {
  const { route, feed, originHostId } = fieldsOf(tap);
  const payload = payloadOf(fieldsOf(route));
  return (
    payload && {
      payload,
      entryId: text(fieldsOf(feed).id),
      originHostId: text(originHostId),
    }
  );
}
