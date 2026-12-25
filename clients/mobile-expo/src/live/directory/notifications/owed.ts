import {
  cloudNotificationFeedId,
  selectCloudServingKey,
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import { sendOwedRead } from "./actions";
import { noticeSession } from "./session";

/** Null while the account's feed cannot take a read. */
function servingKey(state: CloudNotificationsState): string | null {
  const session = noticeSession.get();
  return session?.mode === "cloud" && session.remote.userId === state.accountId
    ? selectCloudServingKey(state)
    : null;
}

/**
 * Sends the reads the account's feed could not take at the time: a push tapped
 * before its row arrived, or a row read while offline. The reference's
 * `useOccurrenceReadDelivery`.
 */
export function deliverOwedReads(): () => void {
  let key: string | null = null;

  function deliver(): void {
    const store = useCloudNotificationsStore.getState();
    const next = servingKey(store);
    if (next !== key) {
      key = next;
      store.observeOccurrenceDelivery(next);
    }
    const session = noticeSession.get();
    if (next === null || session === null) return;
    const foreign: string[] = [];
    const held = useCloudNotificationsStore.getState();
    for (const [entryId, read] of Object.entries(held.occurrenceReads)) {
      if (read === undefined) continue;
      if (read.accountId !== null && read.accountId !== held.accountId) {
        foreign.push(entryId);
        continue;
      }
      // A read tapped before sign-in settled is this account's only once its
      // feed holds the row.
      if (
        read.accountId === null &&
        held.rows[cloudNotificationFeedId(entryId)] === undefined
      )
        continue;
      const attempt = held.beginOccurrenceReadAttempt(entryId);
      if (attempt === null) continue;
      void sendOwedRead(session, entryId).then((applied) =>
        useCloudNotificationsStore
          .getState()
          .finishOccurrenceReadAttempt({ entryId, attempt, applied }),
      );
    }
    if (foreign.length > 0) held.dropOccurrenceReads(foreign);
  }

  const stops = [
    noticeSession.subscribe(deliver),
    useCloudNotificationsStore.subscribe((state, last) => {
      if (
        state.occurrenceReads !== last.occurrenceReads ||
        state.rows !== last.rows ||
        servingKey(state) !== key
      )
        deliver();
    }),
  ];
  deliver();
  return () => {
    for (const stop of stops) stop();
    useCloudNotificationsStore.getState().observeOccurrenceDelivery(null);
  };
}
