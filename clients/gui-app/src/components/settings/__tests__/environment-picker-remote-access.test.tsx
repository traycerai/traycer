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
    /** The statuses of the computers this window reads firsthand. */
    statuses: Map<string, EnvironmentStatusResponseV11 | null>;
  } => ({
    directory: null,
    hostRows: [],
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
      useHostScopeFor: () => hostScopeFixture({ hosts: [] }),
    };
  },
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentAnswers: () => app.statuses,
  useRegisteredHostEnvironmentStatuses: () => ({
    statuses: app.statuses,
    failedHostIds: new Set(),
  }),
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
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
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

/** Mounts EnvironmentsPage; Personal's preview hosts are read once the list answers. */
function renderPicker(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EnvironmentsPage />
    </QueryClientProvider>,
  );
  return queryClient;
}

const personalRow = (): string =>
  screen.getByTestId("environments-row-personal").textContent;

/** Personal's row once the list has answered and named at least one host. */
async function namedPersonalRow(): Promise<string> {
  renderPicker();
  await waitFor(() => {
    expect(personalRow()).not.toBe("PersonalIndividual");
    expect(personalRow()).not.toContain("no hosts yet");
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

describe("<EnvironmentsPage /> and a computer whose row says Remote access is off", () => {
  it("names it under Personal like any other computer", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await namedPersonalRow()).toContain("Individual · 2 hosts");
    expect(
      screen.getByTestId("environments-preview-host-host-a").textContent,
    ).toContain("Studio Mac");
    expect(
      screen.getByTestId("environments-preview-host-host-c").textContent,
    ).toContain("Garage PC");
  });

  it("names it when it is the only computer running Personal", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [authnRow(C, remoteOff)];
    expect(await namedPersonalRow()).toContain("Individual · 1 host");
    expect(
      screen.getByTestId("environments-preview-host-host-c").textContent,
    ).toContain("Garage PC");
  });

  it("names a sandbox and a computer whose row carries no Remote access beside it", async () => {
    announceLocalHost(WINDOW_HOST_ID);
    app.hostRows = [
      authnRow(A, { remoteAccess: undefined }),
      authnRow(
        { hostId: "sandbox-s", hostName: "Build sandbox" },
        { hostKind: "sandbox", remoteAccess: null },
      ),
      authnRow(C, remoteOff),
    ];
    expect(await namedPersonalRow()).toContain("Individual · 3 hosts");
    expect(
      screen.getByTestId("environments-preview-host-host-a").textContent,
    ).toContain("Studio Mac");
    expect(
      screen.getByTestId("environments-preview-host-sandbox-s").textContent,
    ).toContain("Build sandbox");
    expect(
      screen.getByTestId("environments-preview-host-host-c").textContent,
    ).toContain("Garage PC");
  });
});
