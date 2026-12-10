import type { AuthService } from "@/lib/auth/auth-service";

/** A token rotation does not end it; signing out, switching or signing in again does. */
export interface PressSignIn {
  readonly isCurrent: () => boolean;
}

/**
 * Captured synchronously before TanStack awaits its hooks; checked before dispatch
 * and after each answer.
 */
export function pressSignIn(auth: AuthService): PressSignIn {
  const chosenBy = auth.chosenSignIn();
  return { isCurrent: () => auth.signInCurrent(chosenBy) };
}
