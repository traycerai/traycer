import { create } from "zustand";

/**
 * Who wrote a thread's newest message: the person at this window, the bot,
 * someone else in a shared task, or an external sender on a connector.
 */
export type CourierThreadAuthor = "you" | "bot" | "someone" | "external";

/**
 * Another person who wrote in a thread, as the chip draws them. For an
 * external sender `userId` is empty: the name is the sanitized connector
 * label, and the chip must not draw a Traycer avatar for it.
 */
export interface CourierThreadSender {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
}

/** The newest message of a thread, as its chip shows it. */
export interface CourierThreadNewest {
  readonly author: CourierThreadAuthor;
  /**
   * Who wrote it when `author` is `"someone"` or `"external"`; `null`
   * otherwise. An external sender is not a Traycer user.
   */
  readonly sender: CourierThreadSender | null;
  readonly text: string;
  readonly at: number | null;
}

/** What a thread's chip says about the conversation inside it. */
export interface CourierThreadSummary {
  /** `null` while part of the conversation is not loaded here. */
  readonly count: number | null;
  /** `null` for a thread with nothing in it yet. */
  readonly newest: CourierThreadNewest | null;
  /**
   * Whether the thread's transcript has anything in it, drawn here or not:
   * rows the conversation leaves out (another agent's message, the agent's
   * own prose) count, which `count` and `newest` do not.
   */
  readonly hasHistory: boolean;
}

/**
 * A thread by its owner host and chat id: a cross-host clone carries the
 * source's chat id, so the id alone would mix the two.
 */
export interface CourierThreadKey {
  readonly hostId: string | null;
  readonly chatId: string;
}

/**
 * Each thread's summary, as its conversation last drew it in this window. A
 * thread not opened since the window started has none.
 */
interface CourierThreadSummaryState {
  readonly byKey: Readonly<Record<string, CourierThreadSummary>>;
}

const useCourierThreadSummaryStore = create<CourierThreadSummaryState>()(
  () => ({ byKey: {} }),
);

function storeKey(key: CourierThreadKey): string {
  return JSON.stringify([key.hostId, key.chatId]);
}

export function useCourierThreadSummary(
  key: CourierThreadKey,
): CourierThreadSummary | null {
  const id = storeKey(key);
  return useCourierThreadSummaryStore((state) =>
    Object.hasOwn(state.byKey, id) ? state.byKey[id] : null,
  );
}

/** {@link useCourierThreadSummary} as it stands now, for a reader outside render. */
export function readCourierThreadSummary(
  key: CourierThreadKey,
): CourierThreadSummary | null {
  const { byKey } = useCourierThreadSummaryStore.getState();
  const id = storeKey(key);
  return Object.hasOwn(byKey, id) ? byKey[id] : null;
}

export function publishCourierThreadSummary(
  key: CourierThreadKey,
  summary: CourierThreadSummary,
): void {
  const byKey = useCourierThreadSummaryStore.getState().byKey;
  const id = storeKey(key);
  if (Object.hasOwn(byKey, id) && sameSummary(byKey[id], summary)) {
    return;
  }
  useCourierThreadSummaryStore.setState({
    byKey: { ...byKey, [id]: summary },
  });
}

function sameSender(
  a: CourierThreadSender | null,
  b: CourierThreadSender | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.userId === b.userId && a.name === b.name && a.avatarUrl === b.avatarUrl
  );
}

function sameSummary(
  a: CourierThreadSummary,
  b: CourierThreadSummary,
): boolean {
  if (a.count !== b.count || a.hasHistory !== b.hasHistory) return false;
  if (a.newest === null || b.newest === null) return a.newest === b.newest;
  return (
    a.newest.author === b.newest.author &&
    sameSender(a.newest.sender, b.newest.sender) &&
    a.newest.text === b.newest.text &&
    a.newest.at === b.newest.at
  );
}
