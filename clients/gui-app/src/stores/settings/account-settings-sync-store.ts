import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { persistRouted } from "@/lib/persist/routed-persist";

/**
 * What this device and the cloud last agreed on, and for whom. Device-wide
 * like the settings themselves, and kept at sign-out with them: it is what
 * keeps one person's choices out of the next person's account.
 */
interface AccountSettingsRecord {
  /** Whose settings these are since they signed in. `null`: nobody has yet. */
  readonly accountId: string | null;
  /** The cloud's revision `known` was taken at; 0 before the first. */
  readonly revision: number;
  /** A setting that differs from its value here is changed and not sent. */
  readonly known: Readonly<Record<string, unknown>>;
  /**
   * The settings whose value in `known` this account has had. The others were
   * so on the device when the person signed in after somebody else.
   */
  readonly agreed: Readonly<Record<string, true>>;
  /**
   * What the settings `known` does not have yet were when the account signed
   * in: a difference from it is this person's change, also after a restart.
   */
  readonly baseline: Readonly<Record<string, unknown>>;
  /**
   * What the person chose for a setting that no store of its own saves, until
   * the cloud has it. A restart takes it from here.
   */
  readonly unsent: Readonly<Record<string, unknown>>;
}

export const ACCOUNT_SETTINGS_PERSIST_KEY = persistKey(
  STORE_KEYS.accountSettingsSync,
);

const NOBODY: AccountSettingsRecord = {
  accountId: null,
  revision: 0,
  known: {},
  agreed: {},
  baseline: {},
  unsent: {},
};

export const useAccountSettingsSyncStore = create<AccountSettingsRecord>()(
  persistRouted((): AccountSettingsRecord => NOBODY, {
    ...basePersistOptions(ACCOUNT_SETTINGS_PERSIST_KEY),
    storage: createJSONStorage(() => preferenceStorage),
    // No saved record is the first one, as the settings themselves fall back
    // to their defaults: an old record kept here would send those defaults.
    merge: (persisted, current) =>
      persisted === undefined
        ? NOBODY
        : { ...current, ...(persisted as Partial<AccountSettingsRecord>) },
  }),
);

installCrossWindowRehydrate(
  useAccountSettingsSyncStore,
  ACCOUNT_SETTINGS_PERSIST_KEY,
);
