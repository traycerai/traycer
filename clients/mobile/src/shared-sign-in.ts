import { registerPlugin } from "@capacitor/core";
import type {
  IShareExtensionHost,
  ShareChoices,
  StoredCredentials,
} from "@traycer-clients/shared/platform/runner-host";
import { sharedRotationCodes, type RotationCodeStorage } from "./rotation-code";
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
  remove(options: { readonly key: string }): Promise<void>;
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
  /** Whose login this is, `null` once it has ended. */
  private account: string | null = null;
  private choices: ShareChoices | null = null;
  private choicesShared = false;
  private lastWrite: Promise<void> = Promise.resolve();
  private lastSuggestion: Promise<void> = Promise.resolve();

  /** The code the extension spends a refresh token with too. */
  readonly rotationCodes: RotationCodeStorage;

  constructor(private readonly plugin: ShareExtensionPluginSlice) {
    const key = SHARED_ROTATION_CODE_KEY;
    this.rotationCodes = sharedRotationCodes({
      get: async () => (await plugin.get({ key })).value,
      replace: async (expected, value) =>
        (await plugin.replace({ key, expected, value })).replaced,
    });
  }

  async publish(credentials: StoredCredentials): Promise<void> {
    this.account = credentials.user.id;
    await this.attempt("sharing the sign-in", () =>
      this.plugin.set({
        key: SHARED_CREDENTIALS_KEY,
        value: JSON.stringify(credentials),
      }),
    );
    if (this.choices?.userId === credentials.user.id) await this.shareChoices();
  }

  clear(): Promise<void> {
    this.account = null;
    // A donation under way may end after the plugin's own clear. The next
    // login's wait for this, and a sign-out does not.
    void this.suggest(() => this.plugin.withdrawTracy());
    return this.inTurn(async () => {
      this.choicesShared = false;
      await this.plugin.clear();
    });
  }

  /** Tries again what an earlier write of the choices did not save. */
  shareChoices(): Promise<void> {
    return this.inTurn(async () => {
      const { choices } = this;
      if (choices === null || this.choicesShared) return;
      const context: SharedContext = { version: 1, ...choices };
      const key = SHARED_CONTEXT_KEY;
      const saved = await this.attempt("sharing the choices", async () => {
        await this.plugin.set({ key, value: JSON.stringify(context) });
        return true;
      });
      if (saved === true) {
        this.choicesShared = this.choices === choices;
        return;
      }
      // The ones still there may allow what these no longer do. Without any,
      // the extension asks to open the app.
      await this.attempt("removing the choices", () =>
        this.plugin.remove({ key }),
      );
    });
  }

  /** One write at a time, so the last choices made are the ones that stay. */
  private inTurn(write: () => Promise<void>): Promise<void> {
    const turn = this.lastWrite.then(write);
    this.lastWrite = turn.catch(() => undefined);
    return turn;
  }

  /** The later pair of `current`'s login, or `null` when there is none. */
  async rotatedFrom(
    current: StoredCredentials,
  ): Promise<StoredCredentials | null> {
    this.account = current.user.id;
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

  async setChoices(choices: ShareChoices): Promise<void> {
    this.choices = choices;
    this.choicesShared = false;
    await this.shareChoices();
    if (choices.tracyEnabled) return;
    await this.suggest(async () => {
      // Not once she is on again: it would take back a later message's.
      if (this.choices === choices) await this.plugin.withdrawTracy();
    });
  }

  messagedTracy(userId: string): Promise<void> {
    return this.suggest(async () => {
      if (this.account === userId) await this.plugin.donateTracy({ userId });
    });
  }

  /** In order among themselves, and never holding back a saved choice. */
  private suggest(change: () => Promise<void>): Promise<void> {
    this.lastSuggestion = this.lastSuggestion.then(async () => {
      await this.attempt("changing the suggestion", change);
    });
    return this.lastSuggestion;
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
