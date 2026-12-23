import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { profileResponse } from "@/components/settings/environment/__tests__/team-chat-auto-archive-test-support";

/**
 * A host binding over a real `AuthService`, signed in as `user-a`. Another
 * account signs in with `switchTo`; the same account signs out and in again
 * with `reenter`, which is a new identity generation for the same user.
 */
export interface RealSignInBinding {
  readonly auth: AuthService;
  readonly runnerHost: MockRunnerHost;
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly switchTo: (userId: "user-a" | "user-b") => Promise<void>;
  readonly reenter: () => Promise<void>;
  /** Another window's switch to `user-b`: the identity generation stays put. */
  readonly projectSwitchTo: (userId: "user-a" | "user-b") => Promise<void>;
  readonly dispose: () => void;
}

const TOKEN_OF = { "user-a": "token-a", "user-b": "token-b" } as const;

export async function createRealSignInBinding(): Promise<RealSignInBinding> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  vi.stubGlobal(
    "fetch",
    (_input: string | URL | Request, init: RequestInit | undefined) =>
      Promise.resolve(
        profileResponse(
          new Headers(init?.headers).get("Authorization") ===
            `Bearer ${TOKEN_OF["user-b"]}`
            ? "user-b"
            : "user-a",
        ),
      ),
  );
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "token-a", refreshToken: "token-a-refresh" },
    { id: "user-a", email: "user-a@example.com", name: "user-a" },
  );
  await auth.start();
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(null),
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "real-sign-in-binding",
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => POOL_HOST_ID,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
    singleAttemptMessenger: null,
  });
  // Landed once the auth service's own chosen sign-in shows it too: a press's
  // check reads that, and may follow the session and the store a moment later.
  // A re-entry is the same user, so it has landed once the generation moves.
  // Checked at once, then at each change the session, the status or the store
  // emits; no timer, so the test's own timeout bounds a sign-in that never lands.
  const landed = (
    userId: "user-a" | "user-b",
    token: string,
    generationAbove: number | null,
  ): Promise<void> => {
    const holds = (): boolean => {
      const chosen = auth.chosenSignIn();
      return (
        auth.getCurrentSessionSnapshot().token === token &&
        useAuthStore.getState().contextMetadata?.userId === userId &&
        chosen.userId === userId &&
        (generationAbove === null ||
          chosen.identityGeneration > generationAbove)
      );
    };
    if (holds()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const subscriptions: Array<() => void> = [];
      const check = (): void => {
        if (!holds()) return;
        for (const unsubscribe of subscriptions) unsubscribe();
        resolve();
      };
      const onChange = auth.onChange(check);
      const onSession = auth.onSessionSnapshotChange(check);
      subscriptions.push(
        useAuthStore.subscribe(check),
        () => onChange.dispose(),
        () => onSession.dispose(),
      );
      check();
    });
  };
  return {
    auth,
    runnerHost,
    binding: {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: POOL_HOST_ID,
    },
    switchTo: async (userId) => {
      await runnerHost.tokenStore.signIn(
        {
          token: TOKEN_OF[userId],
          refreshToken: `${TOKEN_OF[userId]}-refresh`,
        },
        { id: userId, email: `${userId}@example.com`, name: userId },
      );
      await landed(userId, TOKEN_OF[userId], null);
    },
    projectSwitchTo: async (userId) => {
      await auth.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: TOKEN_OF[userId],
        profile: { userId, userName: userId, email: `${userId}@example.com` },
        contextMetadata: { userId, username: userId },
        signedOutCause: null,
      });
      await landed(userId, TOKEN_OF[userId], null);
    },
    // An interactive sign-in keeps the signed-in viewer on screen, so the open
    // page stays open to the same account.
    reenter: async () => {
      const before = auth.chosenSignIn().identityGeneration;
      await auth.signIn();
      runnerHost.deviceFlow.emitResult({
        kind: "authorized",
        token: "token-a2",
        refreshToken: "token-a2-refresh",
      });
      await landed("user-a", "token-a2", before);
    },
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      auth.dispose();
    },
  };
}
