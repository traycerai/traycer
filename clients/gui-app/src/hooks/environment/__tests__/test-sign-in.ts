import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * A test's sign-in: the account the auth store names and the identity
 * generation. `environmentCloud()` binds `onOriginSignIn` to the sign-in it was
 * taken on, the way `AuthService.environmentCloud()` does, so an account switch
 * or a same-user re-entry ends every cloud taken before it.
 */
export interface TestSignIn {
  readonly userId: () => string;
  /** Another account signs in: a new user and a new generation. */
  readonly switchTo: (userId: string) => void;
  /** The same user signs in again: a new generation, the same account. */
  readonly reenter: () => void;
  readonly environmentCloud: () => EnvironmentCloud;
}

function applyAccount(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

export function createTestSignIn(initialUserId: string): TestSignIn {
  let user = initialUserId;
  let generation = 0;
  applyAccount(user);
  return {
    userId: () => user,
    switchTo: (userId) => {
      user = userId;
      generation += 1;
      applyAccount(userId);
    },
    reenter: () => {
      generation += 1;
      applyAccount(user);
    },
    environmentCloud: () => {
      const pressedUser = user;
      const pressedGeneration = generation;
      return {
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => `bearer-of-${user}` },
        transport: () =>
          Promise.reject(new Error("the test sign-in sends nothing itself")),
        onOriginSignIn: () =>
          user === pressedUser && generation === pressedGeneration,
      };
    },
  };
}
