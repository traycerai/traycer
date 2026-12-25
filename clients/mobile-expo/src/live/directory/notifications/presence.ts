import type {
  HostNotificationsPresenceEntity,
  HostNotificationsSubscribeClientFrame,
} from "@traycer/protocol/host/notifications/contracts";
import { appPresence } from "../../presence";

/**
 * What the person has in front of them on this phone. It stands in for the
 * reference's `lib/notifications/notification-presence`, which reads the
 * desktop's canvas and window focus.
 */
export interface Look {
  /** Null for a task-level screen, which belongs to no one computer. */
  readonly originHostId: string | null;
  readonly epicId: string;
  /** Null while no chat is on screen, or its newest messages are not. */
  readonly chatId: string | null;
}

export interface HostNotificationPresenceInput {
  readonly windowId: string;
  readonly now: () => number;
}

export type HostNotificationPresenceFrame = Extract<
  HostNotificationsSubscribeClientFrame,
  { readonly kind: "presence" }
>;

export interface FocusedHostNotificationPresence {
  readonly originHostId: string | null;
  readonly entity: HostNotificationsPresenceEntity;
}

const looks: Look[] = [];
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Says a screen is showing `look` until the returned end. The newest screen
 * wins, so a chat pushed over a task speaks for both.
 */
export function lookAt(look: Look): () => void {
  looks.push(look);
  changed();
  return () => {
    const at = looks.indexOf(look);
    if (at === -1) return;
    looks.splice(at, 1);
    changed();
  };
}

function shown(): FocusedHostNotificationPresence | null {
  const look = looks.at(-1);
  if (look === undefined) return null;
  return {
    originHostId: look.originHostId,
    entity:
      look.chatId === null
        ? { epicId: look.epicId }
        : { epicId: look.epicId, chatId: look.chatId },
  };
}

export function isDocumentFocused(): boolean {
  return appPresence.get();
}

export function readFocusedHostNotificationPresence(): FocusedHostNotificationPresence | null {
  return isDocumentFocused() ? shown() : null;
}

export function readFocusedHostNotificationPresenceEntity(): HostNotificationsPresenceEntity | null {
  return readFocusedHostNotificationPresence()?.entity ?? null;
}

export function readHostNotificationPresenceFrame(
  input: HostNotificationPresenceInput,
): HostNotificationPresenceFrame {
  return {
    kind: "presence",
    hasBinaryPayload: false,
    windowId: input.windowId,
    focused: isDocumentFocused(),
    entity: shown()?.entity ?? null,
    at: input.now(),
  };
}

export function subscribeHostNotificationPresence(
  listener: () => void,
): () => void {
  const entry = () => listener();
  listeners.add(entry);
  const stop = appPresence.subscribe(entry);
  return () => {
    listeners.delete(entry);
    stop();
  };
}
