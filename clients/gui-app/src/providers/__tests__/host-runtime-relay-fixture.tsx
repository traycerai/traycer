import { expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { TestAuthority } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { admitTaggedRemoteOpen } from "@traycer-clients/shared/test-fixtures/tagged-host-admission";
import { CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE } from "@traycer-clients/shared/test-fixtures/tagged-host-admission";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
} from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { WATCH_POOL_BASE_URL } from "./relay-factory-harness";

export const USER_ID = "user-1";

export const FAKE_TIMERS = [
  "Date",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
] as const;

export class WatchRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = WATCH_POOL_BASE_URL;

  constructor() {
    super({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: undefined,
    });
  }
}

export async function signedInRunnerHost(): Promise<WatchRunnerHost> {
  const runnerHost = new WatchRunnerHost();
  await runnerHost.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: USER_ID, email: "test@example.com", name: "Test User" },
  );
  return runnerHost;
}

/** Makes the relay serve every installed method at its own version, and admit a tagged open. */
export function configureFakeRelay(relay: FakeRelayHost): void {
  const floorMethods = new Set<string>(RELEASED_FLOOR_METHOD_NAMES);
  relay.floorRpcManifest = {};
  relay.optionalRpcManifest = {};
  for (const [method, version] of Object.entries(
    buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  )) {
    const advertised = { major: version.major, minor: version.minor };
    if (floorMethods.has(method)) relay.floorRpcManifest[method] = advertised;
    else relay.optionalRpcManifest[method] = advertised;
  }
  relay.streamManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  relay.admitOpen = (open) =>
    admitTaggedRemoteOpen(CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE, open);
}

/** Answers `hostId`'s attach-grant fetch; every other fetch goes on to the auth-validation fetch. */
export function installAttachGrantFetch(
  hostId: string,
  validationFetch: typeof fetch,
): { readonly grantFetches: () => number } {
  let grantFetches = 0;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith(`/api/v3/hosts/${hostId}/attach-grant`)) {
        grantFetches += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              grant: "fixture-relay-pass",
              expires_in: 300,
              session_grant: "fixture-host-token",
              session_grant_expires_in: 300,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return validationFetch(input, init);
    },
  });
  return { grantFetches: () => grantFetches };
}

/**
 * Mounts the real provider for this window and waits until it has attached to
 * the authority and listed `awaitedHostId`. `onBinding` sees the app-wide binding.
 */
export async function mountRuntimeWindow(args: {
  readonly runnerHost: MockRunnerHost;
  readonly authority: TestAuthority;
  /** null uses the real registry fetcher. */
  readonly rows: (() => readonly RemoteHostDirectoryEntry[]) | null;
  readonly awaitedHostId: string;
  readonly children: ReactNode;
  readonly onBinding: (binding: HostRuntimeBinding<HostRpcRegistry>) => void;
}) {
  const { rows } = args;
  const authorityClient = createInProcessSelectionAuthorityClient(
    args.authority.engine,
    silentAuthorityLog,
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
      mutations: { retry: false },
    },
  });
  Object.defineProperty(args.runnerHost, "selectionAuthority", {
    configurable: true,
    value: authorityClient,
  });
  let current: HostRuntimeBinding<HostRpcRegistry> | null = null;
  function BindingProbe() {
    const binding = useHostBinding();
    useEffect(() => {
      if (binding === null) return;
      current = binding;
      args.onBinding(binding);
    }, [binding]);
    return null;
  }
  const view = render(
    <RunnerHostContext.Provider value={args.runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          fallback={null}
          messengerFactory={null}
          invalidator={null}
          requestId={null}
          remoteFetcher={
            rows === null
              ? null
              : () => Promise.resolve({ kind: "hosts", entries: [...rows()] })
          }
        >
          <BindingProbe />
          {args.children}
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
  await vi.waitFor(() => {
    expect(useSelectionAuthorityStore.getState().attached).toBe(true);
    // Matches the row rather than checking for null: until the binding's
    // effects have run, `current` is null and this reads `undefined`.
    expect(current?.directory.findById(args.awaitedHostId)).toMatchObject({
      hostId: args.awaitedHostId,
    });
  });
  return {
    unmount: () => {
      view.unmount();
      queryClient.clear();
      authorityClient.dispose();
    },
  };
}
