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
 * Storage that fails never holds a refresh back: authn replays for any code
 * inside that grace window, so waiting longer could only lose it. It talks to
 * the plugin itself to tell "could not read" from "no code": Android's
 * implementation rejects a read that could not decrypt as "does not exist".
 * Its `set` also resolves when it stored nothing, so a code counts as saved
 * only once it has been read back. iOS can answer a keychain error as an empty
 * key list or an empty value, which does read as no code; the code held in
 * memory covers that while the app runs.
 */
export const ROTATION_CODE_KEY = "traycer.rotation-code";

/** Waits between reads of an unreadable code, kept well inside the grace window. */
const READ_AGAIN_AFTER_MS = [100, 300, 600];

/**
 * Where the code is kept. On iOS the app gives one the share extension reads
 * too (`shared-sign-in.ts`), so both spend a refresh token with one code and
 * authn answers both with the same new pair.
 */
export interface RotationCodeStorage {
  keys(): Promise<{ value: string[] }>;
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<unknown>;
}

/** The item the app and the share extension both keep a code in. */
export interface SharedRotationCodeItem {
  get(): Promise<string | null>;
  /** As `ShareItems.replace`. */
  replace(expected: string | null, value: string): Promise<boolean>;
}

/**
 * A code is written only over the item last read, so of two that find none for
 * a token one wins, and the other reads the winner back and sends that.
 */
export function sharedRotationCodes(
  item: SharedRotationCodeItem,
): RotationCodeStorage {
  let seen: string | null = null;
  const read = async (): Promise<string | null> => {
    seen = await item.get();
    return seen;
  };
  return {
    keys: async () => ({
      value: (await read()) === null ? [] : [ROTATION_CODE_KEY],
    }),
    get: async () => ({ value: (await read()) ?? "" }),
    set: ({ value }) => item.replace(seen, value),
  };
}

interface SavedRotationCode {
  readonly spentTokenDigest: string;
  readonly rotationCode: string;
  /** Present only after an explicit needs_reauth response. */
  readonly refused?: "user-epoch" | null;
}

interface HeldRotationCode extends SavedRotationCode {
  /** Read from storage, so a restart finds it. */
  readonly saved: boolean;
}

export class RotationCodeStore {
  private held: HeldRotationCode | null = null;

  /**
   * `shared` is asked first and written first where there is one, so its code
   * for a token is the one both sides send. `storage` keeps a copy of whatever
   * is sent, for a shared item that cannot be read or written.
   */
  constructor(
    private readonly storage: RotationCodeStorage,
    private readonly shared: RotationCodeStorage | null,
  ) {}

  /**
   * The code to send with a spend of `refreshToken`: the one held or saved for
   * that token, otherwise a new one. It is saved before this returns where
   * storage allows, and each later spend of the token tries again until it is.
   */
  async loadOrCreate(refreshToken: string): Promise<SavedRotationCode> {
    // PKCE's two primitives have the shapes needed here: 32 random bytes and a
    // SHA-256, both base64url.
    const spentTokenDigest = await deriveCodeChallenge(refreshToken);
    if (this.held?.spentTokenDigest !== spentTokenDigest) {
      this.held = await this.savedOrNew(spentTokenDigest);
    } else if (!this.held.saved) {
      const stored = await this.write(this.held);
      this.held = {
        ...this.held,
        saved:
          stored?.rotationCode === this.held.rotationCode &&
          stored.refused === this.held.refused,
      };
    }
    return this.held;
  }

  /** The caller serializes this with storage changes, including sign-in. */
  async refuse(
    rotationCode: string,
    revocation: "user-epoch" | null,
  ): Promise<void> {
    if (this.held?.rotationCode !== rotationCode) return;
    const refused = { ...this.held, refused: revocation };
    const saved = await this.write(refused);
    this.held = {
      ...refused,
      saved:
        saved?.rotationCode === rotationCode && saved.refused === revocation,
    };
  }

  /**
   * Drops the code at sign-out and at a new sign-in. The item is overwritten,
   * not removed: the plugin cannot remove one it can no longer decrypt, and one
   * left behind would delay the next login's first refresh. Best-effort.
   */
  async forget(): Promise<void> {
    this.held = null;
    for (const storage of [this.shared, this.storage]) {
      if (storage === null) continue;
      try {
        const keys = await storage.keys();
        if (!keys.value.includes(ROTATION_CODE_KEY)) continue;
        await storage.set({ key: ROTATION_CODE_KEY, value: "" });
      } catch (error) {
        console.warn("[auth] clearing the rotation code failed", error);
      }
    }
  }

  private async savedOrNew(
    spentTokenDigest: string,
  ): Promise<HeldRotationCode> {
    const shared =
      this.shared === null
        ? null
        : await readSavedRotationCode(this.shared).catch(() => null);
    if (shared?.spentTokenDigest === spentTokenDigest) {
      await writeRotationCode(this.storage, shared);
      return { ...shared, saved: true };
    }
    const own = await readAgainWhileUnreadable(this.storage);
    const found = own?.spentTokenDigest === spentTokenDigest ? own : null;
    if (found !== null && this.shared === null) {
      return { ...found, saved: true };
    }
    const next = found ?? {
      spentTokenDigest,
      rotationCode: generateCodeVerifier(),
    };
    // A failed write leaves what was there. A code for this token, which the
    // read above missed, is the one authn may be waiting for.
    const stored = await this.write(next);
    return stored?.spentTokenDigest === spentTokenDigest
      ? { ...stored, saved: true }
      : { ...next, saved: false };
  }

  /** Writes the code and answers the one that stands for its token. */
  private async write(
    code: SavedRotationCode,
  ): Promise<SavedRotationCode | null> {
    const shared =
      this.shared === null ? null : await writeRotationCode(this.shared, code);
    const winner =
      shared?.spentTokenDigest === code.spentTokenDigest ? shared : code;
    const own = await writeRotationCode(this.storage, winner);
    return own?.spentTokenDigest === code.spentTokenDigest ? own : shared;
  }
}

/** The saved code, or `null` when there is none or it stays unreadable. */
async function readAgainWhileUnreadable(
  storage: RotationCodeStorage,
): Promise<SavedRotationCode | null> {
  for (const waitMs of READ_AGAIN_AFTER_MS) {
    try {
      return await readSavedRotationCode(storage);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return readSavedRotationCode(storage).catch((error: unknown) => {
    console.warn("[auth] reading the rotation code failed", error);
    return null;
  });
}

/** Writes the code and answers what storage holds afterwards. Never rejects. */
async function writeRotationCode(
  storage: RotationCodeStorage,
  code: SavedRotationCode,
): Promise<SavedRotationCode | null> {
  try {
    await storage.set({
      key: ROTATION_CODE_KEY,
      value: JSON.stringify({
        spentTokenDigest: code.spentTokenDigest,
        rotationCode: code.rotationCode,
        refused: code.refused,
      }),
    });
  } catch (error) {
    console.warn("[auth] saving the rotation code failed", error);
  }
  return readSavedRotationCode(storage).catch(() => null);
}

/** Rejects when a listed item cannot be read. */
async function readSavedRotationCode(
  storage: RotationCodeStorage,
): Promise<SavedRotationCode | null> {
  const keys = await storage.keys();
  if (!keys.value.includes(ROTATION_CODE_KEY)) return null;
  const item = await storage.get({ key: ROTATION_CODE_KEY });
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
  if (
    "refused" in parsed &&
    (parsed.refused === null || parsed.refused === "user-epoch")
  ) {
    return { spentTokenDigest, rotationCode, refused: parsed.refused };
  }
  return { spentTokenDigest, rotationCode };
}
