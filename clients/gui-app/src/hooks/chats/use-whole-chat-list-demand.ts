import { useLayoutEffect, useSyncExternalStore } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { nextRecordObservation } from "@/lib/chats/record-stream-coverage";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

export interface ChatPublicationCandidate {
  readonly chatId: string;
  readonly hostId: string;
}

export interface WholeChatListDemand {
  readonly read: () => number;
  readonly subscribe: (notify: () => void) => () => void;
  readonly captureSnapshot: (
    after: number,
    capture: (
      requestedAt: number,
      candidates: readonly ChatPublicationCandidate[],
    ) => void,
  ) => () => void;
  readonly finishSnapshot: (
    requestedAt: number,
    answerSequence: number,
    readCandidates: () => readonly ChatPublicationCandidate[],
  ) => void;
  readonly needsSnapshot: () => boolean;
  readonly acquire: () => () => void;
  readonly confirm: (after: number) => () => void;
  readonly answeredAfter: (after: number, projectedAnswer: number) => boolean;
  readonly confirmationOpen: () => boolean;
}

const bySession = new WeakMap<StoreApi<OpenEpicState>, WholeChatListDemand>();
const noDemand: WholeChatListDemand = {
  read: () => 0,
  subscribe: () => () => undefined,
  captureSnapshot: () => () => undefined,
  finishSnapshot: () => undefined,
  needsSnapshot: () => false,
  acquire: () => () => undefined,
  confirm: () => () => undefined,
  confirmationOpen: () => false,
  answeredAfter: () => false,
};

/** The epoch changes at each edge. An odd epoch means a view needs the whole list. */
export function wholeChatListDemand(
  session: StoreApi<OpenEpicState> | null,
): WholeChatListDemand {
  if (session === null) return noDemand;
  const existing = bySession.get(session);
  if (existing !== undefined) return existing;
  const epoch = createStore<number>()(() => 0);
  const captures = new Set<{
    readonly after: number;
    readonly note: (
      requestedAt: number,
      candidates: readonly ChatPublicationCandidate[],
    ) => void;
    readonly stop: () => void;
  }>();
  const readers = new Set<{ readonly after: number }>();
  let lastWholeRequest = 0;
  let lastWholeAnswer = 0;
  let confirmations = 0;
  const acquireAfter = (after: number): (() => void) => {
    const reader = { after };
    readers.add(reader);
    if (readers.size === 1) epoch.setState((value) => value + 1);
    return () => {
      if (readers.delete(reader) && readers.size === 0) {
        epoch.setState((value) => value + 1);
      }
    };
  };
  const demand: WholeChatListDemand = {
    read: epoch.getState,
    subscribe: epoch.subscribe,
    captureSnapshot(after, note) {
      const release = acquireAfter(after);
      const capture = {
        after,
        note,
        stop: () => {
          if (captures.delete(capture)) release();
        },
      };
      captures.add(capture);
      return capture.stop;
    },
    finishSnapshot(requestedAt, answerSequence, readCandidates) {
      lastWholeRequest = Math.max(lastWholeRequest, requestedAt);
      lastWholeAnswer = answerSequence;
      const ready = [...captures].filter(({ after }) => requestedAt > after);
      if (ready.length === 0) return;
      const candidates = readCandidates();
      for (const capture of ready) {
        capture.note(requestedAt, candidates);
        capture.stop();
      }
    },
    confirmationOpen: () => confirmations > 0,
    answeredAfter: (after, projectedAnswer) =>
      lastWholeRequest > after && projectedAnswer >= lastWholeAnswer,
    confirm(after) {
      confirmations += 1;
      const release = acquireAfter(after);
      return () => {
        confirmations -= 1;
        release();
      };
    },
    needsSnapshot() {
      for (const { after } of readers) {
        if (after > lastWholeRequest) return true;
      }
      return false;
    },
    acquire: () => acquireAfter(nextRecordObservation()),
  };
  bySession.set(session, demand);
  return demand;
}

export function useWholeChatListDemandEpoch(
  demand: WholeChatListDemand,
): number {
  return useSyncExternalStore(demand.subscribe, demand.read, demand.read);
}

/** Hold the whole inventory while this view is mounted and needs it. */
export function useRequireWholeChatList(enabled: boolean): void {
  const store = useMaybeOpenEpicHandle()?.store ?? null;
  useRequireWholeChatListFor(store, enabled);
}

export function useRequireWholeChatListFor(
  store: StoreApi<OpenEpicState> | null,
  enabled: boolean,
): void {
  useLayoutEffect(() => {
    if (enabled) return wholeChatListDemand(store).acquire();
  }, [store, enabled]);
}

export function hasWholeChatList(state: OpenEpicState): boolean {
  return (
    state.chatRecordListAuthoritative &&
    state.chatRecordListCycle === state.statusCycle &&
    !state.chatRecordListFailed
  );
}
