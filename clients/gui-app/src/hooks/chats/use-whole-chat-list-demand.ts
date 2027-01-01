import { useLayoutEffect, useSyncExternalStore } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

export interface WholeChatListDemand {
  readonly read: () => number;
  readonly subscribe: (notify: () => void) => () => void;
  readonly readAnsweredAt: () => number;
  readonly subscribeAnsweredAt: (notify: () => void) => () => void;
  readonly noteAnsweredAt: (requestedAt: number) => void;
  readonly acquire: () => () => void;
  readonly confirm: () => () => void;
  readonly confirmationOpen: () => boolean;
}

const bySession = new WeakMap<StoreApi<OpenEpicState>, WholeChatListDemand>();
const noDemand: WholeChatListDemand = {
  read: () => 0,
  subscribe: () => () => undefined,
  readAnsweredAt: () => 0,
  subscribeAnsweredAt: () => () => undefined,
  noteAnsweredAt: () => undefined,
  acquire: () => () => undefined,
  confirm: () => () => undefined,
  confirmationOpen: () => false,
};

/** The epoch changes at each edge. An odd epoch means a view needs the whole list. */
export function wholeChatListDemand(
  session: StoreApi<OpenEpicState> | null,
): WholeChatListDemand {
  if (session === null) return noDemand;
  const existing = bySession.get(session);
  if (existing !== undefined) return existing;
  const epoch = createStore<number>()(() => 0);
  const lastAnswer = createStore<number>()(() => 0);
  let readers = 0;
  let confirmations = 0;
  const demand: WholeChatListDemand = {
    read: epoch.getState,
    subscribe: epoch.subscribe,
    readAnsweredAt: lastAnswer.getState,
    subscribeAnsweredAt: lastAnswer.subscribe,
    noteAnsweredAt: lastAnswer.setState,
    confirmationOpen: () => confirmations > 0,
    confirm() {
      confirmations += 1;
      const release = demand.acquire();
      return () => {
        confirmations -= 1;
        release();
      };
    },
    acquire() {
      readers += 1;
      if (readers === 1) epoch.setState((value) => value + 1);
      return () => {
        readers -= 1;
        if (readers === 0) epoch.setState((value) => value + 1);
      };
    },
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
