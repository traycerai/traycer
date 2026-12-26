import {
  MutableBearerLease,
  type BearerSourceProvider,
} from "@traycer-clients/shared/auth/bearer-source";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";

/**
 * Main's sign-in as one bearer source for every transport it opens.
 *
 * Transports to one machine share a relay session only while they present the
 * same source OBJECT. A new object supersedes the session of the one before
 * it, which then closes at its next dial and takes its streams with it. So the
 * object lasts as long as the sign-in: through token refreshes, and through a
 * while with nobody verified, when it holds no token.
 */
export function mainSignInBearer(
  read: () => { readonly token: string; readonly userId: string } | null,
): BearerSourceProvider {
  let current: {
    readonly lease: MutableBearerLease;
    readonly familyId: string | null;
  } | null = null;
  return () => {
    const signIn = read();
    if (signIn === null) {
      current?.lease.rotate("");
      return null;
    }
    const familyId = readAccessTokenFamilyId(signIn.token);
    if (
      current !== null &&
      current.lease.identity.userId === signIn.userId &&
      current.familyId === familyId
    ) {
      current.lease.rotate(signIn.token);
      return current.lease;
    }
    current?.lease.rotate("");
    current = {
      lease: new MutableBearerLease(signIn.token, signIn.userId),
      familyId,
    };
    return current.lease;
  };
}
