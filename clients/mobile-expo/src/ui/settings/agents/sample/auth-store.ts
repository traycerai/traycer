import { createStore, useStore, type StoreApi } from "zustand";
import {
  useAuthStore as account,
  type AuthState,
} from "@/stores/auth/auth-store";
import { onSampleOpen, sampleIsOpen } from "./mode";
import { sampleAuth } from "./person";

export * from "@/stores/auth/auth-store";

let made: StoreApi<AuthState> | null = null;
const sample = () =>
  (made ??= createStore<AuthState>()(() => ({
    ...account.getInitialState(),
    ...sampleAuth(),
  })));

const shown = () => (sampleIsOpen() ? sample() : account);
const hidden = () => (sampleIsOpen() ? account : sample());

const store: StoreApi<AuthState> = {
  getState: () => shown().getState(),
  getInitialState: () => shown().getInitialState(),
  // The sample's person is fixed, and the sign-in is not the sample's to change.
  setState: () => undefined,
  subscribe(listener) {
    const stops = [
      account.subscribe((state, previous) => {
        if (!sampleIsOpen()) listener(state, previous);
      }),
      onSampleOpen(() => listener(shown().getState(), hidden().getState())),
    ];
    return () => stops.forEach((stop) => stop());
  },
};

/**
 * The sign-in as the reference's pages read it: the sample's person while the
 * sample's Settings is open, and the app's own sign-in otherwise. A listener
 * hears the change from one to the other as a change of account.
 */
export const useAuthStore = new Proxy(account, {
  apply: (_, __, [selector]) => useStore(store, selector),
  get: (_, name) => Reflect.get(store, name),
});
