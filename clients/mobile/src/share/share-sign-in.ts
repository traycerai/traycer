import { refreshOnceAbortable } from "@traycer-clients/shared/auth/auth-validation";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { RotationCodeStore, sharedRotationCodes } from "../rotation-code";
import { parseStoredCredentials, sameLogin } from "../stored-credentials";
import {
  SHARED_CONTEXT_KEY,
  SHARED_CREDENTIALS_KEY,
  SHARED_ROTATION_CODE_KEY,
  parseSharedContext,
  type SharedContext,
} from "./shared-items";
import { accountChanged, noNetwork, signedOut } from "./share-failure";

/** The shared keychain items, as the extension reaches them. */
export interface ShareItems {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /**
   * Writes only over `expected`, or only where there is no item when that is
   * `null`; false when the item is another by now. Atomic across the app and
   * the extension.
   */
  replace(
    key: string,
    expected: string | null,
    value: string,
  ): Promise<boolean>;
}

/**
 * The app's sign-in as the extension uses it: read again before each use, and
 * bound to the account the sheet opened with. It is refreshed with the app's
 * own rotation code, and the new pair is written only over the pair it
 * replaces, so a sign-out in the app meanwhile stays one.
 */
export class ShareSignIn {
  private readonly rotationCodes: RotationCodeStore;
  private lease: MutableBearerLease | null = null;
  private refreshing: Promise<void> | null = null;

  private constructor(
    private readonly items: ShareItems,
    private readonly authnBaseUrl: string,
    private readonly opened: StoredCredentials,
  ) {
    this.rotationCodes = new RotationCodeStore(
      sharedRotationCodes({
        get: () => items.get(SHARED_ROTATION_CODE_KEY),
        replace: (expected, value) =>
          items.replace(SHARED_ROTATION_CODE_KEY, expected, value),
      }),
      null,
    );
  }

  static async open(
    items: ShareItems,
    authnBaseUrl: string,
  ): Promise<ShareSignIn> {
    const opened = parseStoredCredentials(
      await items.get(SHARED_CREDENTIALS_KEY),
    );
    if (opened === null) throw signedOut();
    return new ShareSignIn(items, authnBaseUrl, opened);
  }

  get userId(): string {
    return this.opened.user.id;
  }

  /** The choices the app saved for this account, or `null` for none. */
  async choices(): Promise<SharedContext | null> {
    const context = parseSharedContext(
      await this.items.get(SHARED_CONTEXT_KEY),
    );
    return context?.userId === this.userId ? context : null;
  }

  /** The lease the transport reads; it is rotated in place, never replaced. */
  async bearer(): Promise<MutableBearerLease> {
    const { token } = (await this.current()).credentials;
    if (this.lease === null) {
      this.lease = new MutableBearerLease(token, this.userId);
    } else {
      this.lease.rotate(token);
    }
    return this.lease;
  }

  /** Replaces `spent`, unless someone already has. */
  async refresh(spent: string): Promise<void> {
    this.refreshing ??= this.refreshOnce(spent).finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
    await this.bearer();
  }

  private async current(): Promise<{
    readonly raw: string;
    readonly credentials: StoredCredentials;
  }> {
    const raw = await this.items.get(SHARED_CREDENTIALS_KEY);
    const credentials = parseStoredCredentials(raw);
    if (raw === null || credentials === null) {
      this.lease?.rotate("");
      throw signedOut();
    }
    if (!sameLogin(credentials, this.opened)) {
      this.lease?.rotate("");
      throw accountChanged();
    }
    return { raw, credentials };
  }

  private async refreshOnce(spent: string): Promise<void> {
    const { raw, credentials } = await this.current();
    if (credentials.token !== spent) return;
    const code = await this.rotationCodes.loadOrCreate(
      credentials.refreshToken,
    );
    if (code.refused !== undefined) throw signedOut();
    const result = await refreshOnceAbortable({
      authnBaseUrl: this.authnBaseUrl,
      token: credentials.token,
      refreshToken: credentials.refreshToken,
      rotationCode: code.rotationCode,
      clientKind: null,
      signal: null,
    });
    // The app asks authn itself and records what a refusal means for it.
    if (result.kind === "rejected") throw signedOut();
    if (result.kind === "network-error") throw noNetwork();
    const next: StoredCredentials = {
      ...credentials,
      token: result.token,
      refreshToken: result.refreshToken,
      savedAt: new Date().toISOString(),
    };
    await this.items.replace(SHARED_CREDENTIALS_KEY, raw, JSON.stringify(next));
  }
}
