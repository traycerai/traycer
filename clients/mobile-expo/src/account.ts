import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { Account } from "./client";
import { openAccount } from "./live/account";
import {
  authService,
  environment,
  signOut,
  type SignedIn,
} from "./ui/auth/session";

/** The account behind one sign-in. It ends with `signedIn.signal`. */
export function accountFor({
  signedIn,
  runnerHost,
}: {
  signedIn: SignedIn;
  runnerHost: IRunnerHost;
}): Account {
  return openAccount({
    userId: signedIn.userId,
    authnBaseUrl: environment.authnBaseUrl,
    relayBaseUrl: environment.relayBaseUrl,
    poolBaseUrl: environment.poolBaseUrl,
    signal: signedIn.signal,
    credentials: signedIn.credentials,
    runnerHost,
    revalidator: signedIn.revalidator,
    onBearerRotated: (listener) => signedIn.onBearerRotated(listener),
    signIn: authService.getRequestContextProvider(),
    rereadSignIn: () => authService.revalidateCurrentContextAfterInvalidation(),
    async signOut() {
      if (!(await signOut()))
        throw new Error("Couldn’t sign out of this phone. Try again.");
    },
  });
}
