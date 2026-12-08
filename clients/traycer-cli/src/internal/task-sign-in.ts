import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";

/** A task follows only its original account and sign-in family. */
export function matchesTaskSignIn(
  originalUserId: string,
  originalToken: string,
  userId: string,
  token: string,
): boolean {
  return (
    userId === originalUserId &&
    readAccessTokenFamilyId(token) === readAccessTokenFamilyId(originalToken)
  );
}
