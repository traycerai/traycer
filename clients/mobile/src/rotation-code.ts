import {
  deriveCodeChallenge,
  generateCodeVerifier,
} from "@traycer-clients/shared/auth/pkce";
import type { ISecureStorage } from "@traycer-clients/shared/platform/runner-host";

/**
 * The one-time code a refresh sends so that authn can replay the pair it
 * committed when the reply was lost: without it, a retry after the server's
 * short grace window reads as a reused token and signs the person out. The
 * phone's form of the desktop's spent-base marker
 * (`protocol/src/config/credentials-mutation.ts`).
 */
const ROTATION_CODE_KEY = "traycer.rotation-code";

interface SavedRotationCode {
  readonly spentTokenDigest: string;
  readonly rotationCode: string;
}

/**
 * The code to send with a spend of `refreshToken`: the saved one while that
 * token is still the one being spent, otherwise a new one, saved before this
 * returns so that a retry after an app restart finds it. Rejects when storage
 * cannot be read or written, and the caller must then not spend.
 */
export async function loadOrCreateRotationCode(
  secureStorage: ISecureStorage,
  refreshToken: string,
): Promise<string> {
  // PKCE's two primitives have the shapes needed here: 32 random bytes and a
  // SHA-256, both base64url.
  const spentTokenDigest = await deriveCodeChallenge(refreshToken);
  const saved = parseSavedRotationCode(
    await secureStorage.get(ROTATION_CODE_KEY),
  );
  if (saved?.spentTokenDigest === spentTokenDigest) return saved.rotationCode;
  const rotationCode = generateCodeVerifier();
  const next: SavedRotationCode = { spentTokenDigest, rotationCode };
  await secureStorage.set(ROTATION_CODE_KEY, JSON.stringify(next));
  return rotationCode;
}

/**
 * Best-effort: a code left behind is bound to its token's digest, so it is
 * never sent with another one.
 */
export async function clearRotationCode(
  secureStorage: ISecureStorage,
): Promise<void> {
  try {
    await secureStorage.delete(ROTATION_CODE_KEY);
  } catch (error) {
    console.warn("[auth] clearing the rotation code failed", error);
  }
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
