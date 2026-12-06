// Which computers Personal's row names is `environment.host.list`'s answer,
// read through the real hook from authn's hosts route and judged with this
// app's own computer as the real host directory reports it. The suite's own
// are that HTTP boundary, the signed-in viewer, the account's firsthand
// computers and their statuses.
const app = vi.hoisted(
  (): {
    /** The real directory over a mock runner host; set up per test. */
    directory: HostDirectoryService | null;
    /** The `hosts` array authn's `GET /environments/:id/hosts` answers. */
    hostRows: unknown[];
    /** How many times the hosts route was asked. */
    hostRequests: number;
    /** The computers this window reads firsthand, with their statuses. */
    scopeHosts: HostScopeOption[];
    statuses: Map<string, EnvironmentStatusResponseV11 | null>;
  } => ({
    directory: null,
    hostRows: [],
    hostRequests: 0,
    scopeHosts: [],
    statuses: new Map(),
  }),
);
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => app.directory?.getLocalHostId() ?? null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useHostBinding: () => ({
    hostClient: null,
    directory: app.directory,
    auth: {
      environmentCloud: () => ({
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "picker-test-bearer" },
        onOriginSignIn: () => true,
        transport: (request: { readonly url: string }) => {
          if (
            !new URL(request.url).pathname.endsWith(
              "/environments/env-personal/hosts",
            )
          ) {
            return Promise.resolve({ status: 404, text: "{}" });
          }
          app.hostRequests += 1;
          return Promise.resolve({
            status: 200,
            text: JSON.stringify({ hosts: app.hostRows }),
          });
        },
      }),
    },
  }),
}));
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      ...(await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >()),
      useHostScopeFor: () => hostScopeFixture({ hosts: app.scopeHosts }),
    };
  },
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentStatuses: () => app.statuses,
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: (hostIds: readonly string[]) =>
    new Map(hostIds.map((hostId) => [hostId, { major: 1, minor: 1 }])),
}));
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({ data: { invitations: [] } }),
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    error: null,
    data: {
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          label: "Personal",
        },
      ],
    },
  }),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const WINDOW_HOST_ID = "host-window";
const A = { hostId: "host-a", hostName: "Studio Mac" } as const;
const C = { hostId: "host-c", hostName: "Garage PC" } as const;

/** One of authn's host rows for Personal: a computer that has reported. */
function authnRow(
  host: { readonly hostId: string; readonly hostName: string },
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...host,
    hostKind: "personal",
    reportedAt: 1_700_000_000_000,
    online: true,
    purgePending: false,
    items: [],
    hasLocalRow: false,
    ...extra,
  };
}

const remoteOn = { remoteAccess: { enabled: true, epoch: 3 } };
const remoteOff = { remoteAccess: { enabled: false, epoch: 4 } };

let runnerHost: MockRunnerHost;

/** This app's computer becomes `hostId`, as the shell announces its host. */
function announceLocalHost(hostId: string): void {
  runnerHost.setLocalHost({
    hostId,
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "1.2.3",
    pid: 4242,
    systemHostName: "picker-test-machine",
    displayName: "picker-test-machine",
    availability: "available",
  });
}

/** Opens the menu with the picker mounted; Personal's row is read by `personalRow`. */
function renderPicker(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const host = hostScopeOptionFixture({
    hostId: WINDOW_HOST_ID,
    name: "Window box",
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EnvironmentPicker
        scope={hostScopeFixture({
          hosts: [host],
          host,
          activeHostId: WINDOW_HOST_ID,
        })}
      />
    </QueryClientProvider>,
  );
  fireEvent.pointerDown(screen.getByTestId("environment-picker-trigger"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  return queryClient;
}

const personalRow = (): string =>
  screen.getByTestId("environment-picker-personal").textContent;

/** Personal's row once the list has answered and named a computer. */
async function namedPersonalRow(): Promise<string> {
  renderPicker();
  await waitFor(() => {
    expect(personalRow()).not.toBe("Personalyour settings");
  });
  return personalRow();
}

beforeEach(async () => {
  runnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  app.directory = new HostDirectoryService({
    runnerHost,
    onRegistryPollTick: null,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await app.directory.startSeeded();
  app.hostRows = [];
  app.hostRequests = 0;
  app.scopeHosts = [];
  app.statuses = new Map();
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  cleanup();
  app.directory?.dispose();
  app.directory = null;
  useAuthStore.setState({ status: "signed-out" });
});

describe("<EnvironmentPicker /> and a computer with Remote access off", () => {
  it("does not name it under Personal on another computer", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await namedPersonalRow()).toBe(
      "Personalyour settings · on Studio Mac",
    );
  });

  it("names it under Personal on that computer itself", async () => {
    announceLocalHost(C.hostId);
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await namedPersonalRow()).toBe(
      "Personalyour settings · on Studio Mac, Garage PC",
    );
  });

  it("still names a sandbox and a computer whose row carries no Remote access", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [
      authnRow(A, { remoteAccess: undefined }),
      authnRow(
        { hostId: "sandbox-s", hostName: "Build sandbox" },
        { hostKind: "sandbox", remoteAccess: null },
      ),
      authnRow(C, remoteOff),
    ];
    expect(await namedPersonalRow()).toBe(
      "Personalyour settings · on Studio Mac, Build sandbox",
    );
  });

  it("does not add it back from a stale account list and status that still say it runs Personal", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.scopeHosts = [
      hostScopeOptionFixture({
        hostId: C.hostId,
        name: C.hostName,
        isLocalMachine: false,
      }),
    ];
    app.statuses = new Map([
      [C.hostId, environmentStatusFixture({ principal: { kind: "personal" } })],
    ]);
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];

    expect(await namedPersonalRow()).toBe(
      "Personalyour settings · on Studio Mac",
    );
  });

  it("is named once this app's computer is known to be it, with no new request to authn", async () => {
    // The list answers while this app's computer is not yet known.
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await namedPersonalRow()).toBe(
      "Personalyour settings · on Studio Mac",
    );
    const requestsBefore = app.hostRequests;

    act(() => announceLocalHost(C.hostId));

    await waitFor(() => {
      expect(personalRow()).toBe(
        "Personalyour settings · on Studio Mac, Garage PC",
      );
    });
    expect(app.hostRequests).toBe(requestsBefore);
  });

  it("claims nothing about where Personal runs while only a computer it may not name runs it", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [authnRow(C, remoteOff)];

    const queryClient = renderPicker();
    await waitFor(() => {
      expect(app.hostRequests).toBeGreaterThan(0);
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(personalRow()).toBe("Personalyour settings");
  });
});
