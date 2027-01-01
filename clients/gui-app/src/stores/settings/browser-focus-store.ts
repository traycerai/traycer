import { create } from "zustand";

/**
 * ImportLoginsRow owns its dialog locally. Other surfaces can request
 * it here. Closing the dialog or disabling import consumes the request.
 *
 * Session-local on purpose: an intent is about the click that armed it, and a
 * relaunch should never find a dialog waiting to open.
 */
interface BrowserFocusState {
  readonly openImportLogins: boolean;
  readonly requestImportLogins: () => void;
  readonly consumeImportLogins: () => void;
}

export const useBrowserFocusStore = create<BrowserFocusState>((set) => ({
  openImportLogins: false,
  requestImportLogins: () => set({ openImportLogins: true }),
  consumeImportLogins: () => set({ openImportLogins: false }),
}));
