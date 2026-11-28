import { create } from "zustand";

/** The newest message of a thread, as its chip shows it. */
export interface CourierThreadNewest {
  /** Whether the person sent it. */
  readonly mine: boolean;
  readonly text: string;
  readonly at: number | null;
}

/** What a thread's chip says about the conversation inside it. */
export interface CourierThreadSummary {
  readonly count: number;
  readonly newest: CourierThreadNewest | null;
}

/**
 * Each thread's summary by chat id, as its conversation last drew it in this
 * window. A thread not opened since the window started has none.
 */
interface CourierThreadSummaryState {
  readonly byChatId: Readonly<Record<string, CourierThreadSummary>>;
}

const useCourierThreadSummaryStore = create<CourierThreadSummaryState>()(
  () => ({ byChatId: {} }),
);

export function useCourierThreadSummary(
  chatId: string,
): CourierThreadSummary | null {
  return useCourierThreadSummaryStore((state) =>
    Object.hasOwn(state.byChatId, chatId) ? state.byChatId[chatId] : null,
  );
}

export function publishCourierThreadSummary(
  chatId: string,
  summary: CourierThreadSummary,
): void {
  const byChatId = useCourierThreadSummaryStore.getState().byChatId;
  if (
    Object.hasOwn(byChatId, chatId) &&
    sameSummary(byChatId[chatId], summary)
  ) {
    return;
  }
  useCourierThreadSummaryStore.setState({
    byChatId: { ...byChatId, [chatId]: summary },
  });
}

function sameSummary(
  a: CourierThreadSummary,
  b: CourierThreadSummary,
): boolean {
  if (a.count !== b.count) return false;
  if (a.newest === null || b.newest === null) return a.newest === b.newest;
  return (
    a.newest.mine === b.newest.mine &&
    a.newest.text === b.newest.text &&
    a.newest.at === b.newest.at
  );
}
