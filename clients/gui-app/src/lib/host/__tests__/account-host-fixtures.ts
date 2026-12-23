import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
// The protocol's registry, not `@/lib/host`: suites that fake that module
// still build a real client here.
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";

export const ACCOUNT_A = "user-account-a";
export const ACCOUNT_B = "user-account-b";

/** One request the host's transport saw, and the account it carried. */
export interface SentRequest {
  readonly method: string;
  readonly account: string;
}

export interface AccountHost {
  readonly hostId: string;
  /** A requester pinned to the host, over a real `HostClient`. */
  readonly client: HostClient<HostRpcRegistry>;
  readonly spine: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  /** Signs `userId` in as sign-in does: the auth store and the client move together. */
  signIn(userId: string): void;
  sent(): ReadonlyArray<SentRequest>;
}

/** A real host client, signed in as {@link ACCOUNT_A}, over a recording transport. */
export function createAccountHost(
  handlers: MockHandlerMap<HostRpcRegistry>,
): AccountHost {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let requests = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requests += 1;
      return `account-request-${String(requests)}`;
    },
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  const signIn = (userId: string): void => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: userId, email: `${userId}@example.com` },
        { userId, username: userId },
        [],
      );
    const base = createAuthenticatedUserFixture(undefined);
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        user: { ...base, user: { ...base.user, id: userId } },
        bearerToken: `token-${userId}`,
      }),
    );
  };
  signIn(ACCOUNT_A);
  return {
    hostId: mockLocalHostEntry.hostId,
    client: spine.createRequester(mockLocalHostEntry),
    spine,
    messenger,
    queryClient,
    signIn,
    sent: () =>
      messenger.calls.map((call) => ({
        method: call.method,
        account: call.authority.bearer.identity.userId,
      })),
  };
}
