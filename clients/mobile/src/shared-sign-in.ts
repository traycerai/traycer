import { registerPlugin } from "@capacitor/core";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type {
  IShareExtensionHost,
  StoredCredentials,
} from "@traycer-clients/shared/platform/runner-host";
import { ROTATION_CODE_KEY, type RotationCodeStorage } from "./rotation-code";
import {
  SHARED_CONTEXT_KEY,
  SHARED_CREDENTIALS_KEY,
  SHARED_ROTATION_CODE_KEY,
  type SharedContext,
} from "./share/shared-items";
import { parseStoredCredentials, sameLogin } from "./stored-credentials";

/**
 * The iOS app's side of what it shares with its share extension: the sign-in,
 * the rotation code and the person's choices, each one keychain item both can
 * read (`ios/App/Shared/SharedKeychain.swift`), and the conversation iOS may
 * suggest (`ios/App/App/ShareExtensionPlugin.swift`). Tests fake this boundary.
 */
export interface ShareExtensionPluginSlice {
  get(options: { readonly key: string }): Promise<{ value: string | null }>;
  set(options: { readonly key: string; readonly value: string }): Promise<void>;
  /** Removes every shared item and the suggestion, for a sign-out. */
  clear(): Promise<void>;
  donateTracy(options: { readonly userId: string }): Promise<void>;
  withdrawTracy(): Promise<void>;
}

export const ShareExtension =
  registerPlugin<ShareExtensionPluginSlice>("ShareExtension");

/**
 * The app's own item stays the authority. The shared copy follows each commit,
 * and comes back only as a later pair of the same login. Sharing is
 * best-effort: when it fails the extension asks to open the app, and no
 * sign-in, refresh or sign-out waits on it or fails for it.
 */
export class MobileSharedSignIn implements IShareExtensionHost {
  constructor(private readonly plugin: ShareExtensionPluginSlice) {}

  async publish(credentials: StoredCredentials): Promise<void> {
    await this.attempt("sharing the sign-in", () =>
      this.plugin.set({
        key: SHARED_CREDENTIALS_KEY,
        value: JSON.stringify(credentials),
      }),
    );
  }

  async clear(): Promise<void> {
    await this.attempt("clearing the shared sign-in", () =>
      this.plugin.clear(),
    );
  }

  /** The later pair of `current`'s login, or `null` when there is none. */
  async rotatedFrom(
    current: StoredCredentials,
  ): Promise<StoredCredentials | null> {
    const read = await this.attempt("reading the shared sign-in", () =>
      this.plugin.get({ key: SHARED_CREDENTIALS_KEY }),
    );
    if (read === null) return null;
    const shared = parseStoredCredentials(read.value);
    if (shared === null || !sameLogin(shared, current)) {
      // First run with the extension, or a write that failed.
      await this.publish(current);
      return null;
    }
    if (shared.refreshToken === current.refreshToken) return null;
    if (Date.parse(shared.savedAt) > Date.parse(current.savedAt)) return shared;
    await this.publish(current);
    return null;
  }

  /**
   * The rotation code's storage with the shared item in front. The app's own
   * item is written as well, so a refresh is as safe as before where the
   * shared one cannot be.
   */
  rotationCodes(own: RotationCodeStorage): RotationCodeStorage {
    const shared = async (): Promise<string | null> => {
      const read = await this.attempt("reading the shared rotation code", () =>
        this.plugin.get({ key: SHARED_ROTATION_CODE_KEY }),
      );
      return read?.value ?? null;
    };
    return {
      keys: async () => {
        const keys = await own.keys();
        if (keys.value.includes(ROTATION_CODE_KEY)) return keys;
        return (await shared()) === null
          ? keys
          : { value: [...keys.value, ROTATION_CODE_KEY] };
      },
      get: async (options) => {
        const value = await shared();
        return value === null ? own.get(options) : { value };
      },
      set: async (options) => {
        await this.attempt("sharing the rotation code", () =>
          this.plugin.set({
            key: SHARED_ROTATION_CODE_KEY,
            value: options.value,
          }),
        );
        return own.set(options);
      },
    };
  }

  async setChoices(choices: {
    readonly userId: string;
    readonly tracyEnabled: boolean;
    readonly accountContext: AccountContext;
  }): Promise<void> {
    const context: SharedContext = { version: 1, ...choices };
    await this.attempt("sharing the choices", () =>
      this.plugin.set({
        key: SHARED_CONTEXT_KEY,
        value: JSON.stringify(context),
      }),
    );
    if (!choices.tracyEnabled) {
      await this.attempt("withdrawing the suggestion", () =>
        this.plugin.withdrawTracy(),
      );
    }
  }

  async messagedTracy(userId: string): Promise<void> {
    await this.attempt("donating the conversation", () =>
      this.plugin.donateTracy({ userId }),
    );
  }

  private async attempt<T>(
    what: string,
    run: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await run();
    } catch (error) {
      console.warn(`[share] ${what} failed`, error);
      return null;
    }
  }
}
