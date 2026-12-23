import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import type { FileTokenStore } from "../auth/file-token-store";
import {
  assertString,
  parseStoredAuthTokens,
  parseStoredCredentialsIdentity,
  parseTokenRotateExpected,
} from "./ipc-parsers";

interface AuthTokenStoreIpcBridge {
  readonly authSession: Pick<
    DesktopAuthSession,
    "get" | "getProjection" | "recordCredentialEnd"
  >;
  readonly disposeFns: Array<() => void>;
  fanOut(channel: string, payload: unknown): void;
  readonly authTokenStore: Pick<
    FileTokenStore,
    | "get"
    | "getSignInStorageLow"
    | "signIn"
    | "rotate"
    | "delete"
    | "deleteIfToken"
    | "deleteIfAccount"
    | "migrateLegacyCredentials"
  > &
    Partial<
      Pick<FileTokenStore, "cancelPendingSignIn" | "onCredentialDiscarded">
    >;
  handleInvoke(
    channel: string,
    handler: (event: unknown, ...args: unknown[]) => unknown,
  ): void;
}

export function registerAuthTokenStoreIpc(
  bridge: AuthTokenStoreIpcBridge,
): void {
  const stop = bridge.authTokenStore.onCredentialDiscarded?.(
    ({ accountId, token }) => {
      const held = bridge.authSession.get();
      const ended = bridge.authSession.recordCredentialEnd({
        accountId,
        token,
        committedToken: held.token === token ? token : null,
        retired: false,
      });
      if (!ended) {
        bridge.fanOut(
          RunnerHostEvent.authSessionChange,
          bridge.authSession.getProjection(),
        );
      }
    },
  );
  if (stop !== undefined) bridge.disposeFns.push(stop);

  // Credentials-file token store (tech plan §3). The renderer's `ITokenStore` is
  // an IPC client of the main `FileTokenStore`; `rotate` performs the refresh
  // spend in main, inside the file lock.
  bridge.handleInvoke(RunnerHostInvoke.authTokenStoreGet, () => {
    return bridge.authTokenStore.get();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
    () => {
      return bridge.authTokenStore.getSignInStorageLow();
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreSignIn,
    (_event, tokens: unknown, identity: unknown) => {
      return bridge.authTokenStore.signIn(
        parseStoredAuthTokens(tokens),
        parseStoredCredentialsIdentity(identity),
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreRotate,
    (_event, expected: unknown) => {
      return bridge.authTokenStore.rotate(parseTokenRotateExpected(expected));
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreDelete,
    (_event, expectedToken: unknown) => {
      if (expectedToken !== null && expectedToken !== undefined)
        assertString(expectedToken, "authTokenStoreDelete.expectedToken");
      return bridge.authTokenStore.delete(expectedToken);
    },
  );
  // One IPC call for the whole conditional delete: the comparison and the
  // delete run inside a single locked FileTokenStore mutation, never composed
  // from separate get/delete invokes in a renderer.
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreDeleteIfToken,
    (_event, expectedToken: unknown) => {
      assertString(expectedToken, "authTokenStoreDeleteIfToken");
      return bridge.authTokenStore.deleteIfToken(expectedToken);
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreDeleteIfAccount,
    (_event, accountId: unknown, expectedToken: unknown) => {
      assertString(accountId, "authTokenStoreDeleteIfAccount");
      if (expectedToken !== null && expectedToken !== undefined)
        assertString(
          expectedToken,
          "authTokenStoreDeleteIfAccount.expectedToken",
        );
      return bridge.authTokenStore.deleteIfAccount(accountId, expectedToken);
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
    (_event, accountId: unknown, pendingToken: unknown) => {
      assertString(accountId, "authTokenStoreCancelPendingSignIn.accountId");
      assertString(
        pendingToken,
        "authTokenStoreCancelPendingSignIn.pendingToken",
      );
      if (bridge.authTokenStore.cancelPendingSignIn === undefined)
        throw new Error("pending sign-in cancellation is unavailable");
      return bridge.authTokenStore.cancelPendingSignIn(accountId, pendingToken);
    },
  );
  // §6 one-time legacy→file migration. The renderer decrypts its legacy
  // localStorage token pair and hands it over; main single-flights the reconcile
  // across windows. Same fail-closed `{ token, refreshToken }` parse as signIn.
  bridge.handleInvoke(
    RunnerHostInvoke.authTokenStoreMigrateLegacy,
    (_event, legacy: unknown) => {
      return bridge.authTokenStore.migrateLegacyCredentials(
        parseStoredAuthTokens(legacy),
      );
    },
  );
}
