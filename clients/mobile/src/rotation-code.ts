import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import {
  deriveCodeChallenge,
  generateCodeVerifier,
} from "@traycer-clients/shared/auth/pkce";

/**
 * The one-time code a refresh sends so that authn can replay the refresh token
 * it committed when the reply was lost: without it, a retry after the server's
 * short grace window reads as a reused token and signs the person out. The
 * phone's form of the desktop's spent-base marker
 * (`protocol/src/config/credentials-mutation.ts`).
 *
 * It talks to the plugin itself because Android's implementation hides
 * keystore failures, and for this item neither may pass: a `set` that stored
 * nothing still resolves, so a new code is read back before it is used, and a
 * read that could not decrypt rejects as "does not exist", so a listed item
 * that cannot be read is a failure and not an absent code. iOS can also answer
 * a keychain error as an empty key list or an empty value, which does read as
 * absent, so the code last seen in storage is held in memory too.
 */
const ROTATION_CODE_KEY = "traycer.rotation-code";

interface SavedRotationCode {
  readonly spentTokenDigest: string;
  readonly rotationCode: string;
}

export class RotationCodeStore {
  /** The record last seen in storage by this process. */
  private confirmed: SavedRotationCode | null = null;

  /**
   * The code to send with a spend of `refreshToken`: the saved one while that
   * token is still the one being spent, otherwise a new one, saved before this
   * returns so that a retry after an app restart finds it. Rejects when storage
   * cannot be read or written, and the caller must then not spend.
   */
  async loadOrCreate(refreshToken: string): Promise<string> {
    // PKCE's two primitives have the shapes needed here: 32 random bytes and a
    // SHA-256, both base64url.
    const spentTokenDigest = await deriveCodeChallenge(refreshToken);
    if (this.confirmed?.spentTokenDigest === spentTokenDigest) {
      return this.confirmed.rotationCode;
    }
    const saved = parseSavedRotationCode(await readRotationCodeItem());
    if (saved?.spentTokenDigest === spentTokenDigest) {
      this.confirmed = saved;
      return saved.rotationCode;
    }
    const rotationCode = generateCodeVerifier();
    const next: SavedRotationCode = { spentTokenDigest, rotationCode };
    const value = JSON.stringify(next);
    await SecureStoragePlugin.set({ key: ROTATION_CODE_KEY, value });
    if ((await readRotationCodeItem()) !== value) {
      throw new Error("the rotation code was not saved");
    }
    this.confirmed = next;
    return rotationCode;
  }

  /**
   * Drops the code at sign-out and at a new sign-in. The item is overwritten,
   * not removed: the plugin cannot remove one it can no longer decrypt, and one
   * left behind would stop every later refresh. Best-effort.
   */
  async forget(): Promise<void> {
    this.confirmed = null;
    try {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(ROTATION_CODE_KEY)) return;
      await SecureStoragePlugin.set({ key: ROTATION_CODE_KEY, value: "" });
    } catch (error) {
      console.warn("[auth] clearing the rotation code failed", error);
    }
  }
}

async function readRotationCodeItem(): Promise<string | null> {
  const keys = await SecureStoragePlugin.keys();
  if (!keys.value.includes(ROTATION_CODE_KEY)) return null;
  const item = await SecureStoragePlugin.get({ key: ROTATION_CODE_KEY });
  return item.value;
}

/** Anything but a whole record reads as none: it is written before a spend. */
function parseSavedRotationCode(raw: string | null): SavedRotationCode | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("spentTokenDigest" in parsed) ||
    !("rotationCode" in parsed)
  ) {
    return null;
  }
  const { spentTokenDigest, rotationCode } = parsed;
  if (
    typeof spentTokenDigest !== "string" ||
    typeof rotationCode !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(rotationCode)
  ) {
    return null;
  }
  return { spentTokenDigest, rotationCode };
}
