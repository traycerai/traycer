import { act } from "@testing-library/react";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";

/** A token shaped like authn's: its payload names the user and the session family. */
function accessToken(userId: string, family: string, serial: string): string {
  const part = (value: object): string =>
    btoa(JSON.stringify(value))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  return [
    part({ alg: "none" }),
    part({
      sub: userId,
      familyId: family,
      jti: serial,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
    "signature",
  ].join(".");
}

/**
 * Real sign-ins on the harness's `AuthService`: the identity check answers
 * the user a token names, where the harness's own answers one user for every
 * token. `serial` tells two tokens of one session family apart.
 */
export function accountsOn(
  harness: Pick<TeamPageHarness, "runnerHost" | "auth">,
): {
  readonly signInAs: (
    userId: string,
    family: string,
    serial: string,
  ) => Promise<void>;
  readonly signOut: () => Promise<void>;
} {
  const { runnerHost, auth } = harness;
  const validate = runnerHost.validateAuthTokenIdentity.bind(runnerHost);
  const userOfToken = new Map<string, string>();
  runnerHost.validateAuthTokenIdentity = async (token, signal) => {
    const answer = await validate(token, signal);
    const userId = userOfToken.get(token);
    if (answer.kind !== "valid" || userId === undefined) return answer;
    return {
      ...answer,
      user: { ...answer.user, user: { ...answer.user.user, id: userId } },
    };
  };
  return {
    signInAs: (userId, family, serial) => {
      const token = accessToken(userId, family, serial);
      userOfToken.set(token, userId);
      return act(() =>
        auth.ingestProjectedSessionSnapshot({
          status: "signed-in",
          token,
          profile: {
            userId,
            userName: userId,
            email: `${userId}@example.invalid`,
            avatarUrl: null,
          },
          contextMetadata: { userId, username: userId },
          signedOutCause: null,
        }),
      );
    },
    signOut: async () => {
      await act(() => auth.signOut());
    },
  };
}
