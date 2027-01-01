import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";

/** The same login: one account and one session family (a refresh keeps both). */
export function sameLogin(a: StoredCredentials, b: StoredCredentials): boolean {
  return (
    a.user.id === b.user.id &&
    readAccessTokenFamilyId(a.token) === readAccessTokenFamilyId(b.token)
  );
}

export function parseStoredCredentials(
  raw: string | null,
): StoredCredentials | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const user = record.user;
  if (user === null || user === undefined || typeof user !== "object") {
    return null;
  }
  const userRecord = user as Record<string, unknown>;
  if (
    typeof record.token !== "string" ||
    record.token.length === 0 ||
    typeof record.refreshToken !== "string" ||
    typeof record.savedAt !== "string" ||
    typeof userRecord.id !== "string" ||
    typeof userRecord.email !== "string" ||
    typeof userRecord.name !== "string"
  ) {
    // A pre-cutover `{token, refreshToken}` pair deliberately parses as
    // invalid: it reads as signed out and the user re-auths via device flow.
    return null;
  }
  return {
    token: record.token,
    refreshToken: record.refreshToken,
    savedAt: record.savedAt,
    user: {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
    },
  };
}
