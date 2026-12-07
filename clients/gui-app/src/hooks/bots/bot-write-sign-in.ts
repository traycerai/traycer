import type { AuthService } from "@/lib/auth/auth-service";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";

/** The service and sign-in a bot press uses together, even across a rerender. */
export interface BotWriteOrigin {
  readonly auth: AuthService;
  readonly signIn: PressSignIn;
}

export function captureBotWriteOrigin(
  auth: AuthService | null,
): BotWriteOrigin | null {
  return auth === null ? null : { auth, signIn: pressSignIn(auth) };
}
