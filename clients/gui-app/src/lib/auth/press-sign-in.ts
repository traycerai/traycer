import type { AuthService, ChosenSignIn } from "@/lib/auth/auth-service";

/** A token rotation does not end it; signing out, switching or signing in again does. */
export interface PressSignIn {
  readonly isCurrent: () => boolean;
}

/**
 * Whether `chosenBy` is still the sign-in `auth` sends on. The user is
 * compared too: a switch projected from another window leaves the identity
 * generation where it was.
 */
export function chosenSignInCurrent(
  auth: AuthService,
  chosenBy: ChosenSignIn,
): boolean {
  return (
    auth.isIdentityCurrent(chosenBy.identityGeneration) &&
    auth.chosenSignIn().userId === chosenBy.userId
  );
}

/**
 * Captured synchronously before TanStack awaits its hooks; checked before dispatch
 * and after each answer.
 */
export function pressSignIn(auth: AuthService): PressSignIn {
  const chosenBy = auth.chosenSignIn();
  return { isCurrent: () => chosenSignInCurrent(auth, chosenBy) };
}
