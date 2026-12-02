// The desktop entry's first import, ahead of the app (`./index.ts`): it must
// reach no persisted store, so it re-exports only what runs before the app
// loads: the preference storage, the undelivered and landing sends' ports, and
// the fold of the Local Storage drafts the open imports.
export {
  foldDraftsForDesktopImport,
  adoptFoldedDraftSources,
} from "@/lib/persist/desktop-draft-import";
export {
  openDesktopPreferences,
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
