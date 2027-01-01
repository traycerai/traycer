import { registerPlugin } from "@capacitor/core";
import type {
  IShareExtensionHost,
  ShareChoices,
  StoredCredentials,
} from "@traycer-clients/shared/platform/runner-host";
import {
  ROTATION_CODE_KEY,
  sharedRotationCodes,
  type RotationCodeStorage,
} from "./rotation-code";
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
  /** As `ShareItems.replace`. */
  replace(options: {
    readonly key: string;
    readonly expected: string | null;
    readonly value: string;
  }): Promise<{ replaced: boolean }>;
  /** Removes every shared item and the suggestion, for a sign-out. */
  clear(): Promise<void>;
  donateTracy(options: { readonly userId: string }): Promise<void>;
  withdrawTracy(): Promise<void>;
}

export const ShareExtension =
  registerPlugin<ShareExtensionPluginSlice>("ShareExtension");

/**
 * The app's own item stays the authority. The shared copy follows each commit,
 * and comes back only as a later pair of the same login. When sharing fails the
 * extension asks to open the app, and no sign-in or refresh fails for it. Only
 * `clear` rejects: a login has not ended while the extension can still use it.
 */
export class MobileSharedSignIn implements IShareExtensionHost {
  private choices: ShareChoices | null = null;
  private choicesShared = false;

  constructor(private readonly plugin: ShareExtensionPluginSlice) {}

  async publish(credentials: StoredCredentials): Promise<void> {
    await this.attempt("sharing the sign-in", () =>
      this.plugin.set({
        key: SHARED_CREDENTIALS_KEY,
        value: JSON.stringify(credentials),
      }),
    );
    if (this.choices?.userId === credentials.user.id) await this.shareChoices();
  }

  async clear(): Promise<void> {
    this.choicesShared = false;
    await this.plugin.clear();
  }

  /** Tries again what an earlier write of the choices did not save. */
  async shareChoices(): Promise<void> {
    const { choices } = this;
    if (choices === null || this.choicesShared) return;
    const context: SharedContext = { version: 1, ...choices };
    const saved = await this.attempt("sharing the choices", async () => {
      await this.plugin.set({
        key: SHARED_CONTEXT_KEY,
        value: JSON.stringify(context),
      });
      if (!choices.tracyEnabled) await this.plugin.withdrawTracy();
      return true;
    });
    if (saved === true && this.choices === choices) this.choicesShared = true;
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
    const key = SHARED_ROTATION_CODE_KEY;
    const shared = sharedRotationCodes({
      get: async () => (await this.plugin.get({ key })).value,
      replace: async (expected, value) =>
        (await this.plugin.replace({ key, expected, value })).replaced,
    });
    const read = (options: { key: string }): Promise<string | null> =>
      this.attempt("reading the shared rotation code", async () => {
        const { value } = await shared.get(options);
        return value.length === 0 ? null : value;
      });
    return {
      keys: async () => {
        const [keys, code] = await Promise.all([
          own.keys(),
          read({ key: ROTATION_CODE_KEY }),
        ]);
        return code === null || keys.value.includes(ROTATION_CODE_KEY)
          ? keys
          : { value: [...keys.value, ROTATION_CODE_KEY] };
      },
      get: async (options) => {
        const value = await read(options);
        return value === null ? own.get(options) : { value };
      },
      set: async (options) => {
        await this.attempt("sharing the rotation code", () =>
          shared.set(options),
        );
        // The extension's, where it came first.
        const winner = options.value === "" ? null : await read(options);
        return own.set({ ...options, value: winner ?? options.value });
      },
    };
  }

  async setChoices(choices: ShareChoices): Promise<void> {
    this.choices = choices;
    this.choicesShared = false;
    await this.shareChoices();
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
