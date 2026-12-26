import { ArchivedNotificationChatsContext } from "@/stores/notifications/archived-notification-chats";
import { createContext, useCallback, useContext, useMemo } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";
import {
  hasUnreadNonTerminalFailure,
  terminalFailureTone,
} from "@/components/notifications/notification-indicator-tones";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useArrangementValue } from "@/lib/layout-overrides";
import {
  useAppLocalNotificationsStore,
  type AppLocalNotificationsState,
} from "@/stores/notifications/app-local-notifications-store";
import {
  chatFailureKey,
  notificationIndicatorStateOf,
  selectUnreadLocalChatFailures,
  selectUnreadLocalFailures,
  type NotificationIndicatorState,
  type SurfaceNotificationIndicators,
  type UnreadLocalFailures,
} from "@/stores/notifications/notification-indicator-state";

const EMPTY_INDICATORS: SurfaceNotificationIndicators = {
  epics: {},
  chats: {},
};

/**
 * A provider's indicator map, held in a store rather than as the context value.
 * The store's identity never changes, so a new answer reaches only the readers
 * whose selection changed: a 2,000-chat sidebar re-renders the rows whose
 * indicator an answer altered, not every row.
 */
export type NotificationIndicatorsStore =
  StoreApi<SurfaceNotificationIndicators>;

export function createNotificationIndicatorsStore(
  indicators: SurfaceNotificationIndicators,
): NotificationIndicatorsStore {
  return createStore<SurfaceNotificationIndicators>()(() => indicators);
}

export const NotificationIndicatorsContext =
  createContext<NotificationIndicatorsStore>(
    createNotificationIndicatorsStore(EMPTY_INDICATORS),
  );

/** The whole map, for a reader that folds all of it (a provider layer, a
 * strip's sections); it re-renders on every change. */
export function useNotificationIndicatorsSnapshot(): SurfaceNotificationIndicators {
  return useStore(useContext(NotificationIndicatorsContext));
}

/** A value derived from the map; the reader re-renders only when `equal`
 * says the derived value changed. */
export function useNotificationIndicatorsSelector<T>(
  selector: (indicators: SurfaceNotificationIndicators) => T,
  equal: (left: T, right: T) => boolean,
): T {
  return useStoreWithEqualityFn(
    useContext(NotificationIndicatorsContext),
    selector,
    equal,
  );
}

export function useSurfaceNotificationIndicatorState(
  entity: HostNotificationsEntityRef,
  originHostId: string | null,
): NotificationIndicatorState {
  const { epicId, chatId } = entity;
  const archived = useContext(ArchivedNotificationChatsContext);
  const highlightUnread = useArrangementValue("highlightUnread");
  // This entity's unread app-local failures alone, not every app-local row:
  // a terminal closing elsewhere re-renders no other row.
  const selectLocalFailures = useCallback(
    (state: AppLocalNotificationsState) =>
      selectUnreadLocalFailures(
        { byId: state.byId, archived },
        entityRefOf(epicId, chatId),
        originHostId,
      ),
    [epicId, chatId, originHostId, archived],
  );
  const localFailures = useAppLocalNotificationsStore(
    useShallow(selectLocalFailures),
  );
  const select = useCallback(
    (indicators: SurfaceNotificationIndicators): NotificationIndicatorState =>
      notificationIndicatorStateOf(
        localFailures,
        entityRefOf(epicId, chatId),
        originHostId,
        { indicators, highlightUnread },
      ),
    [localFailures, epicId, chatId, originHostId, highlightUnread],
  );
  return useNotificationIndicatorsSelector(select, sameIndicatorState);
}

/** A chat, read under the host it is served from. */
export interface ChatFailureEntity {
  readonly epicId: string;
  readonly chatId: string;
  readonly originHostId: string;
}

const chatFailuresCache = new WeakMap<
  ReadonlyArray<ChatFailureEntity>,
  WeakMap<
    NotificationIndicatorsStore,
    {
      readonly byLocal: WeakMap<
        object,
        WeakMap<SurfaceNotificationIndicators, ReadonlyMap<string, boolean>>
      >;
      last: ReadonlyMap<string, boolean> | null;
    }
  >
>();
const EMPTY_CHAT_FAILURES: ReadonlyMap<string, boolean> = new Map();

/**
 * Whether each of `entities` shows the classic per-chat failure: what
 * {@link useSurfaceNotificationIndicatorState} reads for that chat under its
 * host (the host's unread turn failure, cleared when read or by a newer
 * success, or the chat's unread app-local failure), wherever a chat's icon
 * draws the failure tone. Keyed by `chatFailureKey`; an answer equal to the
 * last is the same map, so a change to any other entity re-renders nothing.
 */
export function useChatFailures(
  entities: ReadonlyArray<ChatFailureEntity>,
): ReadonlyMap<string, boolean> {
  const held = useStableValue(entities, sameEntities);
  const store = useContext(NotificationIndicatorsContext);
  // The selector shares its answer across consumers of the same snapshot.
  const selectLocalFailures = useCallback(
    (state: AppLocalNotificationsState) =>
      selectUnreadLocalChatFailures(state, held),
    [held],
  );
  const localFailures = useAppLocalNotificationsStore(selectLocalFailures);
  const select = useCallback(
    (
      indicators: SurfaceNotificationIndicators,
    ): ReadonlyMap<string, boolean> => {
      if (held.length === 0) return EMPTY_CHAT_FAILURES;
      let byStore = chatFailuresCache.get(held);
      if (byStore === undefined) {
        byStore = new WeakMap();
        chatFailuresCache.set(held, byStore);
      }
      let scope = byStore.get(store);
      if (scope === undefined) {
        scope = { byLocal: new WeakMap(), last: null };
        byStore.set(store, scope);
      }
      let byIndicators = scope.byLocal.get(localFailures);
      if (byIndicators === undefined) {
        byIndicators = new WeakMap();
        scope.byLocal.set(localFailures, byIndicators);
      }
      const cached = byIndicators.get(indicators);
      if (cached !== undefined) return cached;
      const failures = chatFailuresIn(held, localFailures, indicators);
      const stable =
        scope.last !== null && sameFailures(scope.last, failures)
          ? scope.last
          : failures;
      byIndicators.set(indicators, stable);
      scope.last = stable;
      return stable;
    },
    [held, localFailures, store],
  );
  return useNotificationIndicatorsSelector(select, sameFailures);
}

/**
 * {@link useChatFailures}, read from `indicators` rather than from the
 * indicators provided above: for a surface that folds its own per-host
 * answers for `entities` without providing them to everything below it.
 */
export function useChatFailuresIn(
  entities: ReadonlyArray<ChatFailureEntity>,
  indicators: SurfaceNotificationIndicators,
): ReadonlyMap<string, boolean> {
  const held = useStableValue(entities, sameEntities);
  const selectLocalFailures = useCallback(
    (state: AppLocalNotificationsState) =>
      selectUnreadLocalChatFailures(state, held),
    [held],
  );
  const localFailures = useAppLocalNotificationsStore(selectLocalFailures);
  const failures = useMemo(
    () =>
      held.length === 0
        ? EMPTY_CHAT_FAILURES
        : chatFailuresIn(held, localFailures, indicators),
    [held, localFailures, indicators],
  );
  return useStableValue(failures, sameFailures);
}

/** No app-local failure: a reply is the host's alone. */
const NO_LOCAL_FAILURES: UnreadLocalFailures = {
  terminal: false,
  nonTerminal: false,
};

/**
 * Whether an entity holds a message a bot sent the person that they have not
 * read and that stands out: its `unreadDone` under `originHostId`, the same value
 * {@link useSurfaceNotificationIndicatorState} reads for it. A reader selects
 * this one boolean, so it re-renders only when it changes and reads no
 * app-local notice: a reply is the host's alone.
 */
export function useUnreadReply(
  entity: HostNotificationsEntityRef,
  originHostId: string | null,
): boolean {
  const { epicId, chatId } = entity;
  const highlightUnread = useArrangementValue("highlightUnread");
  const select = useCallback(
    (indicators: SurfaceNotificationIndicators): boolean =>
      notificationIndicatorStateOf(
        NO_LOCAL_FAILURES,
        entityRefOf(epicId, chatId),
        originHostId,
        { indicators, highlightUnread },
      ).unreadDone,
    [epicId, chatId, originHostId, highlightUnread],
  );
  return useNotificationIndicatorsSelector(select, Object.is);
}

/**
 * Whether each of `entities` holds a message a bot sent the person that they
 * have not read and that stands out: the chat's `unreadDone` under its host, as
 * {@link useUnreadReply} reads it. Keyed by `chatFailureKey`; an answer equal
 * to the last is the same map.
 */
export function useChatUnreadReplies(
  entities: ReadonlyArray<ChatFailureEntity>,
): ReadonlyMap<string, boolean> {
  const held = useStableValue(entities, sameEntities);
  const highlightUnread = useArrangementValue("highlightUnread");
  const select = useCallback(
    (
      indicators: SurfaceNotificationIndicators,
    ): ReadonlyMap<string, boolean> => {
      if (held.length === 0) return EMPTY_CHAT_FAILURES;
      const unread = new Map<string, boolean>();
      for (const entity of held) {
        const state = notificationIndicatorStateOf(
          NO_LOCAL_FAILURES,
          { epicId: entity.epicId, chatId: entity.chatId },
          entity.originHostId,
          { indicators, highlightUnread },
        );
        unread.set(
          chatFailureKey(entity.originHostId, entity.chatId),
          state.unreadDone,
        );
      }
      return unread;
    },
    [held, highlightUnread],
  );
  return useNotificationIndicatorsSelector(select, sameFailures);
}

/** Each of `entities`' failure tone, by `chatFailureKey`. */
function chatFailuresIn(
  entities: ReadonlyArray<ChatFailureEntity>,
  localFailures: ReadonlyArray<UnreadLocalFailures>,
  indicators: SurfaceNotificationIndicators,
): Map<string, boolean> {
  const failures = new Map<string, boolean>();
  entities.forEach((entity, index) => {
    const local = localFailures.at(index);
    if (local === undefined) return;
    const state = notificationIndicatorStateOf(
      local,
      { epicId: entity.epicId, chatId: entity.chatId },
      entity.originHostId,
      {
        indicators,
        // A failure reads the same under either setting.
        highlightUnread: "all",
      },
    );
    failures.set(
      chatFailureKey(entity.originHostId, entity.chatId),
      showsFailureTone(state),
    );
  });
  return failures;
}

/**
 * Whether a chat's icon draws the failure tone, in either place it does: an
 * unread failure that is not a terminal outcome (first, as attention), or an
 * unread terminal one, the host's failed turn (last).
 */
function showsFailureTone(state: NotificationIndicatorState): boolean {
  return (
    hasUnreadNonTerminalFailure(state) ||
    terminalFailureTone(state, "gui") !== null
  );
}

function sameEntities(
  left: ReadonlyArray<ChatFailureEntity>,
  right: ReadonlyArray<ChatFailureEntity>,
): boolean {
  return (
    left.length === right.length &&
    left.every((entity, index) => {
      const other = right.at(index);
      return (
        other !== undefined &&
        entity.epicId === other.epicId &&
        entity.chatId === other.chatId &&
        entity.originHostId === other.originHostId
      );
    })
  );
}

function sameFailures(
  left: ReadonlyMap<string, boolean>,
  right: ReadonlyMap<string, boolean>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, failed] of left) {
    if (right.get(key) !== failed) return false;
  }
  return true;
}

function entityRefOf(
  epicId: string,
  chatId: string | undefined,
): HostNotificationsEntityRef {
  return chatId === undefined ? { epicId } : { epicId, chatId };
}

export function sameIndicatorState(
  left: NotificationIndicatorState,
  right: NotificationIndicatorState,
): boolean {
  return (
    left.unreadFailure === right.unreadFailure &&
    left.unreadNonTerminalFailure === right.unreadNonTerminalFailure &&
    left.unreadTerminalFailure === right.unreadTerminalFailure &&
    left.pendingApproval === right.pendingApproval &&
    left.pendingInterview === right.pendingInterview &&
    left.unreadDone === right.unreadDone
  );
}
