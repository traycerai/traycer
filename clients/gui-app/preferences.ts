// The desktop entry's first import, ahead of the app (`./index.ts`): it must
// reach no persisted store, so it re-exports the preference storage only.
export {
  openDesktopPreferences,
  type DesktopPreferenceBridge,
} from "@/lib/persist/preference-storage";
export {
  installDesktopUndeliveredSends,
  type UndeliveredSendsBridge,
} from "@/lib/persist/undelivered-sends-port";
