// The desktop entry's first import, ahead of the app (`./index.ts`): it must
// reach no persisted store, so it re-exports only what runs before the app
// loads: the preference storage, the undelivered and landing sends' ports,
// the import of what an earlier build kept in Local Storage, and the keeper
// of text typed while the window starts.
export {
  importLegacyLocalStorage,
  type LegacyImportBridge,
} from "@/lib/persist/desktop-draft-import";
export { readProvisionalSessionSnapshot } from "@/lib/auth/provisional-session-snapshot";
export {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  subscribeAccountPreferences,
  type DesktopPreferenceBridge,
} from "@/lib/persist/preference-storage";
export {
  installDesktopLandingSends,
  type LandingSendsBridge,
} from "@/lib/persist/landing-sends-port";
export {
  installDesktopUndeliveredSends,
  type UndeliveredSendsBridge,
} from "@/lib/persist/undelivered-sends-port";
export { keepStartupKeys } from "@/lib/composer/startup-keys";
