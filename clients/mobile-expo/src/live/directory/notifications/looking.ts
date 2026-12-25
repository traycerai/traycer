import {
  notificationEntityFromPayload,
  notificationEntityMatchesPresence,
} from "@/lib/notifications";
import { canMarkNotificationEntityRead } from "@/lib/notifications/notification-feed-mode";
import {
  notificationEntitiesMatch,
  notificationEntityFromHostEntry,
} from "@/lib/notifications/notification-entity";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import type { HostNotificationsFeedFrame } from "@/stores/notifications/host-notifications-store";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";
import { call } from "../rpc";
import { readCloudEntity } from "./actions";
import {
  readFocusedHostNotificationPresence,
  subscribeHostNotificationPresence,
} from "./presence";
import { noticeSession, onHostFeedFrame, type NoticeSession } from "./session";

interface Scope {
  readonly originHostId: string | null;
  readonly entity: HostNotificationsEntityRef;
}

function lookedAt(): Scope | null {
  const focused = readFocusedHostNotificationPresence();
  if (focused === null || focused.entity.epicId === undefined) return null;
  const { epicId, chatId } = focused.entity;
  return {
    originHostId: focused.originHostId,
    entity: chatId === undefined ? { epicId } : { epicId, chatId },
  };
}

function sameScope(left: Scope | null, right: Scope | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.originHostId === right.originHostId &&
    notificationEntitiesMatch(left.entity, right.entity)
  );
}

/**
 * Marks what the person opens as read, on this computer, in the account's feed
 * and among this phone's own notices, as the reference does for the window in
 * focus.
 */
export function watchLooking(): () => void {
  let active: Scope | null = null;
  /** The computer could not take the read yet. */
  let withheld = false;

  function readOnHost(
    session: NoticeSession,
    entity: HostNotificationsEntityRef,
  ): void {
    if (
      session.settling ||
      !canMarkNotificationEntityRead(session.remote.hostId)
    ) {
      withheld = true;
      return;
    }
    // The feed's own stream carries the change back, so a failure only leaves
    // the row unread.
    void call(
      session.remote,
      "host.notifications.markRead",
      { kind: "entity", entity },
      null,
    ).catch(() => undefined);
  }

  function consume(
    scope: Scope,
    localEntity: HostNotificationsEntityRef,
  ): void {
    useAppLocalNotificationsStore
      .getState()
      .markEntityAsRead(scope.originHostId, localEntity, Date.now());
    const session = noticeSession.get();
    if (session === null) return;
    if (
      scope.originHostId === null ||
      scope.originHostId === session.remote.hostId
    )
      readOnHost(session, scope.entity);
    if (session.mode === "cloud")
      readCloudEntity(session, scope.originHostId, scope.entity);
  }

  function look(): void {
    const next = lookedAt();
    if (sameScope(next, active)) return;
    active = next;
    if (next !== null) consume(next, next.entity);
  }

  function onSession(): void {
    const session = noticeSession.get();
    if (session === null) {
      active = null;
      return;
    }
    look();
    if (
      !withheld ||
      active === null ||
      session.settling ||
      !canMarkNotificationEntityRead(session.remote.hostId)
    )
      return;
    withheld = false;
    consume(active, active.entity);
  }

  /** A turn that ends in the chat on screen is read as it arrives. */
  function onFrame(frame: HostNotificationsFeedFrame): void {
    if (frame.kind !== "upserted" || active === null) return;
    const { severity } = frame.entry;
    if (severity !== "done" && severity !== "failure") return;
    const session = noticeSession.get();
    const entity = notificationEntityFromHostEntry(frame.entry);
    if (session === null || entity === null) return;
    const { hostId } = session.remote;
    if (active.originHostId !== null && active.originHostId !== hostId) return;
    if (!notificationEntityMatchesPresence(entity, active.entity)) return;
    consume({ originHostId: hostId, entity }, active.entity);
  }

  const stops = [
    noticeSession.subscribe(onSession),
    subscribeHostNotificationPresence(look),
    onHostFeedFrame(onFrame),
    useCloudNotificationsStore.subscribe((state, last) => {
      const session = noticeSession.get();
      if (state.rows === last.rows || active === null || session === null)
        return;
      if (session.mode === "cloud")
        readCloudEntity(session, active.originHostId, active.entity);
    }),
    useAppLocalNotificationsStore.subscribe((state, last) => {
      const scope = active;
      if (scope === null || state.byId === last.byId) return;
      const arrived = Object.values(state.byId).some((entry) => {
        const before = Object.hasOwn(last.byId, entry.id)
          ? last.byId[entry.id]
          : null;
        if (entry.readAt !== null || before?.readAt === null) return false;
        const entity = notificationEntityFromPayload(entry.payload);
        return (
          (entry.originHostId ?? null) === scope.originHostId &&
          entity !== null &&
          notificationEntityMatchesPresence(entity, scope.entity)
        );
      });
      if (arrived) consume(scope, scope.entity);
    }),
  ];
  onSession();
  return () => {
    for (const stop of stops) stop();
  };
}
