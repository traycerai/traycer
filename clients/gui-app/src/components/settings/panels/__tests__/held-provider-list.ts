import type { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { providerCliState } from "@/components/chat/fallback/__tests__/routing-picker-kit";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";

/** The watched host's `providers.list`, answered when the test says so. */

export const PROVIDER: RateLimitProviderId = "claude-code";

export const HOST: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-a",
  websocketUrl: "ws://127.0.0.1:59001/stream",
};

type ProvidersList = ResponseOfMethod<HostRpcRegistry, "providers.list">;

export interface HeldList {
  readonly promise: Promise<ProvidersList>;
  release(providers: ProvidersList["providers"]): void;
  reject(error: Error): void;
}

export function holdList(): HeldList {
  let release: HeldList["release"] = () => undefined;
  let reject: HeldList["reject"] = () => undefined;
  const promise = new Promise<ProvidersList>((resolve, fail) => {
    release = (providers) => resolve({ providers, native: null });
    reject = fail;
  });
  return { promise, release, reject };
}

export function listedProvider(): ProviderCliState {
  return providerCliState({
    providerId: PROVIDER,
    profiles: [
      {
        profileId: "ambient",
        enabled: true,
        kind: "ambient",
        authType: "oauth",
        label: "Terminal",
        auth: {
          status: "authenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        identity: null,
        usageUpdatedAt: null,
        rateLimitStatus: "unknown",
        rateLimitLimitedScopes: null,
        duplicateOfProfileId: null,
        accentColor: null,
        ambientDriftNotice: null,
      },
    ],
  });
}

/** The watched host's client, whose every list read is `list()`'s promise. */
export function watchedHostClient(
  queryClient: QueryClient,
  list: () => HeldList["promise"],
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST.hostId ? HOST : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-providers-list",
      handlers: { "providers.list": list },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(HOST);
}

export function watchedScope(
  status: HostScope["status"],
  client: HostScope["client"],
): HostScope {
  return hostScopeFixture({
    host: hostScopeOptionFixture({ hostId: HOST.hostId }),
    hostId: HOST.hostId,
    status,
    client,
  });
}
