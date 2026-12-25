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
 * A code that cannot be saved never holds a refresh back: it is held in memory
 * and sent, which covers a retry while the app runs. Only a stored code that
 * cannot be read does, for a few tries, because it may be the one a lost reply
 * needs. It talks to the plugin itself to tell that apart from no code:
 * Android's implementation rejects a read that could not decrypt as "does not
 * exist". iOS can answer a keychain error as an empty key list or an empty
 * value, which does read as no code; memory covers that too while the app runs.
 */
const ROTATION_CODE_KEY = "traycer.rotation-code";

/** How many refreshes in a row wait for an unreadable code before going on. */
const UNREAD_REFRESHES_DEFERRED = 3;

interface SavedRotationCode {
  readonly spentTokenDigest: string;
  readonly rotationCode: string;
}

export class RotationCodeStore {
  /** The code this process last read or made, saved or not. */
  private held: SavedRotationCode | null = null;
  private unreadInARow = 0;

  /**
   * The code to send with a spend of `refreshToken`: the one held or saved for
   * that token, otherwise a new one, saved before this returns where storage
   * allows so that a retry after an app restart finds it. `null` says not to
   * spend yet: storage could not be read and may hold this token's code.
   */
  async loadOrCreate(refreshToken: string): Promise<string | null> {
    // PKCE's two primitives have the shapes needed here: 32 random bytes and a
    // SHA-256, both base64url.
    const spentTokenDigest = await deriveCodeChallenge(refreshToken);
    if (this.held?.spentTokenDigest === spentTokenDigest) {
      return this.held.rotationCode;
    }
    let saved: SavedRotationCode | null = null;
    try {
      saved = await readSavedRotationCode();
      this.unreadInARow = 0;
    } catch (error) {
      console.warn("[auth] reading the rotation code failed", error);
      this.unreadInARow += 1;
      if (this.unreadInARow <= UNREAD_REFRESHES_DEFERRED) return null;
    }
    const code =
      saved?.spentTokenDigest === spentTokenDigest
        ? saved
        : await saveNewRotationCode(spentTokenDigest);
    this.held = code;
    return code.rotationCode;
  }

  /**
   * Drops the code at sign-out and at a new sign-in. The item is overwritten,
   * not removed: the plugin cannot remove one it can no longer decrypt, and one
   * left behind would delay the next login's first refresh. Best-effort.
   */
  async forget(): Promise<void> {
    this.held = null;
    try {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(ROTATION_CODE_KEY)) return;
      await SecureStoragePlugin.set({ key: ROTATION_CODE_KEY, value: "" });
    } catch (error) {
      console.warn("[auth] clearing the rotation code failed", error);
    }
  }
}

/** A new code for the token, saved where storage allows. */
async function saveNewRotationCode(
  spentTokenDigest: string,
): Promise<SavedRotationCode> {
  const next: SavedRotationCode = {
    spentTokenDigest,
    rotationCode: generateCodeVerifier(),
  };
  try {
    await SecureStoragePlugin.set({
      key: ROTATION_CODE_KEY,
      value: JSON.stringify(next),
    });
  } catch (error) {
    console.warn("[auth] saving the rotation code failed", error);
    // The failed write left what was there. A code for this token, which an
    // earlier read missed, is the one the server may be waiting for.
    const stored = await readSavedRotationCode().catch(() => null);
    if (stored?.spentTokenDigest === spentTokenDigest) return stored;
  }
  return next;
}

/** Rejects when a listed item cannot be read. */
async function readSavedRotationCode(): Promise<SavedRotationCode | null> {
  const keys = await SecureStoragePlugin.keys();
  if (!keys.value.includes(ROTATION_CODE_KEY)) return null;
  const item = await SecureStoragePlugin.get({ key: ROTATION_CODE_KEY });
  return parseSavedRotationCode(item.value);
}

/** Anything but a whole record reads as none: it is written before a spend. */
function parseSavedRotationCode(raw: string): SavedRotationCode | null {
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
