// The host that answers, the method support probe and the analytics call are
// the boundary. Everything between the switch and the wire runs for real: the
// query, the mutation, the cache, the poll table's cadence and the row's own
// derivation of where the write stands.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => {
      const binding = actual.useHostBinding();
      return typeof binding?.hostId === "string"
        ? binding.hostClient
        : requireTeamHostClient();
    },
  };
});
// The save scope's own binding read asks the computer's `environment.status`
// first. That status is reported unsupported here, so the observer's reads are
// the only status requests this suite counts; a test that renders the Personal
// revision turns it on.
const statusSupport = vi.hoisted(() => ({ on: false }));
const physicalHost = vi.hoisted((): { current: string | null } => ({
  current: "mock-local",
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => physicalHost.current,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    method !== "environment.status" || statusSupport.on,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-local",
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  trackSettingChanged: () => undefined,
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ConfigAgentMemoriesResponse,
  ConfigAgentMemoriesSetResponse,
} from "@traycer/protocol/host/config/schemas";
import type {
  EnvironmentStatusResponseV13,
  EnvironmentUploadReceipt,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@/lib/host";
import { EXPECTED_HOST_ID_HEADER } from "@traycer-clients/shared/environment/expected-host";
import type { EnvironmentTransportRequest } from "@traycer-clients/shared/environment/environment-cloud";
import {
  configurationItem,
  hostIdsOf,
  mountTeamPage,
  mountTeamPageNegotiating,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
  teamHostBoundary,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { useRereadHostReadsOnFocus } from "@/hooks/environment/use-reread-host-reads-on-focus";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { AgentMemoriesSettingsPanel } from "@/components/settings/panels/agent-memories-settings-panel";
import { AGENT_MEMORIES } from "@/components/settings/panels/agent-memories.definitions";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  environmentStatusFixture,
  pendingUploadFixture,
} from "@/lib/environment/__tests__/environment-test-support";

const SWITCH_NAME = AGENT_MEMORIES.definitions.traycerMemories.label;
const ENV = "env-a";
const OTHER_ENV = "env-b";
const UPLOAD = "upload-memory";
const CONFIRMATION_BOUND_MS = 60_000;

const TEAM_B_BINDING: EnvironmentHostReadResponseV11 = {
  hostId: "mock-local",
  environment: {
    environmentId: "env-b",
    ownerKind: "organization",
    ownerId: "team-b",
    roomId: "room-b",
    label: "Team B",
  },
  explicit: true,
  enrolledByUserId: "user-me",
  canUnbind: true,
  sharingGeneration: 1,
};

const PERSONAL_ENVIRONMENT = {
  environmentId: "env-personal",
  ownerKind: "user" as const,
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner" as const,
  kind: "personal" as const,
  hostCount: 1,
  providerHandle: null,
};

const TEAM_A_ENVIRONMENT = {
  environmentId: ENV,
  ownerKind: "organization" as const,
  ownerId: "team-a",
  roomId: "room-a",
  label: "Team A",
  effectiveRole: "editor" as const,
  kind: "team" as const,
  hostCount: 1,
  providerHandle: "handle-a",
};

const PERSONAL_PHYSICAL_HOST_ROW: HostListItem = {
  hostId: mockLocalHostEntry.hostId,
  displayName: "This computer",
  platform: "darwin",
  kind: "machine",
  publicKey: "personal-host-public-key",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.4.4",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
  },
  updatePolicy: "manual",
  owner: { kind: "user", id: "user-me" },
};

function teamBindingFor(
  environmentId: "env-a" | "env-b",
): EnvironmentHostReadResponseV11 {
  return environmentId === "env-a"
    ? {
        ...TEAM_B_BINDING,
        environment: {
          ...TEAM_B_BINDING.environment,
          environmentId,
          ownerId: "team-a",
          roomId: "room-a",
          label: "Team A",
        },
      }
    : TEAM_B_BINDING;
}

function memoryBindingFor(
  environmentId: "env-a" | "env-b" | "env-personal",
): EnvironmentHostReadResponseV11 {
  if (environmentId === "env-personal")
    return {
      ...TEAM_B_BINDING,
      environment: {
        ...TEAM_B_BINDING.environment,
        environmentId,
        ownerKind: "user",
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Personal",
      },
    };
  return teamBindingFor(environmentId);
}

function agentMemoriesServiceItemQueryKey(environmentId: string) {
  return environmentCloudQuery(
    "environment.configuration.items",
    { environmentId },
    "user-me",
    ["agent-memories"],
  ).queryKey;
}

function bindCloudHostListToCurrentComputer(): void {
  const baseCloud =
    requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
  setTeamEnvironmentCloudOverride({
    ...baseCloud,
    transport: async (request) =>
      request.url.includes("/hosts?include=binding")
        ? {
            status: 200,
            text: JSON.stringify({
              hosts: [
                {
                  hostId: "mock-local",
                  sharingGeneration: 1,
                  hostPlatform: "darwin",
                },
              ],
            }),
          }
        : baseCloud.transport(request),
  });
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
}

async function refreshTeamBinding(
  harness: TeamPageHarness,
  setEnvironmentId: (environmentId: "env-a" | "env-b") => void,
  environmentId: "env-a" | "env-b",
): Promise<void> {
  const previousReads = harness.paramsOf("environment.host.read").length;
  setEnvironmentId(environmentId);
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(
        requireTeamHostClient().getActiveHostId(),
        "environment.host.read",
      ),
    });
  });
  await waitFor(() =>
    expect(harness.paramsOf("environment.host.read").length).toBeGreaterThan(
      previousReads,
    ),
  );
}

/** The getter's answer as the host builds it: one snapshot, three fields. */
function read(
  enabled: boolean,
  revision: number | null,
): ConfigAgentMemoriesResponse {
  return { enabled, revision, environmentId: ENV };
}

/** The same read, answered for a configuration this host has moved to. */
function readIn(
  environmentId: string,
  enabled: boolean,
  revision: number | null,
): ConfigAgentMemoriesResponse {
  return { enabled, revision, environmentId };
}

function savedAnswer(input: {
  readonly enabled: boolean;
  readonly revision: number | null;
}): ConfigAgentMemoriesSetResponse {
  return {
    enabled: input.enabled,
    state: "saved",
    revision: input.revision,
    environmentId: ENV,
    uploadId: null,
  };
}

function queuedAnswer(uploadId: string | null): ConfigAgentMemoriesSetResponse {
  return {
    enabled: false,
    state: "queued",
    revision: null,
    environmentId: ENV,
    uploadId,
  };
}

function receipt(
  overrides: Partial<EnvironmentUploadReceipt>,
): EnvironmentUploadReceipt {
  return {
    uploadId: UPLOAD,
    kind: "agent_memory",
    key: "memory",
    os: "any",
    environmentId: ENV,
    revision: 7,
    acceptedAt: 1,
    ...overrides,
  };
}

/**
 * The reads the host answers, in order: each call takes the next entry and
 * the last one repeats, which is how a projection arriving between polls is
 * expressed without a timer in the fixture.
 */
const script: {
  reads: ConfigAgentMemoriesResponse[];
  get: (() => Promise<ConfigAgentMemoriesResponse>) | null;
  statuses: EnvironmentStatusResponseV13[];
  status: (() => Promise<EnvironmentStatusResponseV13>) | null;
  set: (request: {
    readonly enabled: boolean;
  }) =>
    | ConfigAgentMemoriesSetResponse
    | Promise<ConfigAgentMemoriesSetResponse>;
} = {
  reads: [read(false, 5)],
  get: null,
  statuses: [environmentStatusFixture({})],
  status: null,
  set: () => savedAnswer({ enabled: true, revision: 6 }),
};

function nextOf<T>(queue: T[]): T {
  const head = queue.length > 1 ? queue.shift() : queue[0];
  if (head === undefined) throw new Error("the script ran out of answers");
  return head;
}

function handlers(): MockHandlerMap<HostRpcRegistry> {
  return {
    "config.agentMemories.get": () => {
      const upgraded = (
        response: ConfigAgentMemoriesResponse,
      ): ConfigAgentMemoriesResponse =>
        response.itemRevision === undefined
          ? { ...response, itemRevision: "legacy" }
          : response;
      return script.get
        ? script.get().then(upgraded)
        : upgraded(nextOf(script.reads));
    },
    "config.agentMemories.set": (request) => script.set(request),
    "environment.status": () =>
      script.status ? script.status() : nextOf(script.statuses),
    // The computer answers no binding, so the save scope has nothing to
    // follow and every save goes to the computer, as the app sees it.
    "environment.host.read": () => {
      throw new Error("no binding");
    },
  };
}

function PersonalRevision() {
  const client = requireTeamHostClient();
  const status = useEnvironmentStatusRead(
    client,
    client.getActiveHostId(),
    true,
  );
  return <p data-testid="personal-revision">{status.data?.receivedRevision}</p>;
}

/** The harness's wrapper, with the runner host the host scope reads. */
function withRunnerHost(harness: TeamPageHarness): TeamPageHarness["Wrapper"] {
  return (props) => (
    <RunnerHostProvider runnerHost={harness.runnerHost}>
      <harness.Wrapper>{props.children}</harness.Wrapper>
    </RunnerHostProvider>
  );
}

function mount(): TeamPageHarness {
  const harness = mountTeamPage({ kind: "host" }, handlers());
  render(<AgentMemoriesSettingsPanel />, { wrapper: withRunnerHost(harness) });
  return harness;
}

function renderSelectedTeamMemories(harness: TeamPageHarness) {
  return render(
    <ConfigurationSourceBoundary
      target={{ kind: "team", environmentId: ENV }}
      section="agent-memories"
    >
      <AgentMemoriesSettingsPanel />
    </ConfigurationSourceBoundary>,
    { wrapper: withRunnerHost(harness) },
  );
}

function renderPersonalMemories(harness: TeamPageHarness) {
  return render(
    <ConfigurationSourceBoundary
      target={{ kind: "personal" }}
      section="agent-memories"
    >
      <AgentMemoriesSettingsPanel />
    </ConfigurationSourceBoundary>,
    { wrapper: withRunnerHost(harness) },
  );
}

function mountTwoComputerMemoryScenario(input: {
  readonly configuration: "personal" | "team";
  readonly bindingEnvironmentId: "env-a" | "env-b" | "env-personal" | null;
  readonly serviceEnabled: boolean;
  readonly serviceRevision: number;
  readonly physicalHostId: string | null;
}): TeamPageHarness {
  const selectedEnvironment =
    input.configuration === "personal"
      ? PERSONAL_ENVIRONMENT
      : TEAM_A_ENVIRONMENT;
  const harness = mountTeamPage(
    { kind: "host" },
    {
      ...handlers(),
      "environment.list": () => ({ environments: [selectedEnvironment] }),
      "environment.host.read": () => {
        if (input.bindingEnvironmentId === null)
          throw new Error("no physical host binding is available");
        return memoryBindingFor(input.bindingEnvironmentId);
      },
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: input.serviceEnabled },
            revision: input.serviceRevision,
          }),
        ],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: input.serviceRevision + 1,
      }),
      "environment.readNow": () => ({ applied: true }),
    },
  );
  bindCloudHostListToCurrentComputer();
  harness.queryClient.setQueryData(
    authQueryKeys.registeredHosts(harness.auth, "user-me"),
    { hosts: [] },
  );
  teamHostBoundary.client = requireTeamHostClient().createRequesterForHostId(
    mockRemoteHostEntry.hostId,
  );
  physicalHost.current = input.physicalHostId;
  return harness;
}

function advertisePhysicalMemories(): void {
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "config.agentMemories.get",
    "config.agentMemories.set",
    "environment.status",
  ]);
}

/** The row's status line; request failures use the shared host notice. */
async function line(): Promise<string> {
  const row = await screen.findByText(
    "Let agents use and update common memory",
  );
  const text = row.closest("div")?.parentElement?.textContent ?? null;
  if (text === null) throw new Error("no row text");
  return text;
}

async function flipOn(): Promise<void> {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const toggle = await screen.findByRole("switch", {
    name: SWITCH_NAME,
  });
  // Enabled once the row's first read has answered, which is when a click can
  // mean anything.
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  await user.click(toggle);
}

beforeEach(() => {
  statusSupport.on = false;
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  physicalHost.current = mockLocalHostEntry.hostId;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "info");
  script.reads = [read(false, 5)];
  script.get = null;
  script.status = null;
  script.statuses = [environmentStatusFixture({})];
  script.set = () => savedAnswer({ enabled: true, revision: 6 });
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  toast.dismiss();
  vi.restoreAllMocks();
  vi.useRealTimers();
  physicalHost.current = mockLocalHostEntry.hostId;
  resetNegotiatedManifests();
});

const cachedReads = (
  harness: TeamPageHarness,
): (ConfigAgentMemoriesResponse | undefined)[] =>
  harness.queryClient
    .getQueryCache()
    .getAll()
    .filter(
      (entry) =>
        JSON.stringify(entry.queryKey).includes("config.agentMemories.get") &&
        entry.state.data !== undefined,
    )
    .map((entry) => entry.state.data as ConfigAgentMemoriesResponse);

describe("an older host with an applied memory save", () => {
  it("sends a second flip on the same legacy route", async () => {
    script.set = (request) => ({
      enabled: request.enabled,
      state: "applied",
      revision: 6,
      environmentId: ENV,
      uploadId: null,
    });
    const harness = mount();
    await flipOn();
    const toggle = screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    expect(cachedReads(harness)).toEqual([
      { ...read(true, 6), itemRevision: "legacy" },
    ]);
    const originalGets = [...harness.paramsOf("config.agentMemories.get")];
    expect(originalGets).toHaveLength(1);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(toggle);
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.set")).toEqual([
        { enabled: true },
        { enabled: false },
      ]),
    );
    expect(harness.paramsOf("config.agentMemories.get")).toEqual(originalGets);
  });
});

describe("Memories ▸ the host row's write", () => {
  it("keeps Personal's L status, Undo and shown revision when the window follows R", async () => {
    statusSupport.on = true;
    advertisePhysicalMemories();
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "personal" },
        receivedRevision: 8,
        appliedRevision: 8,
        acceptedUploads: [
          receipt({ environmentId: "env-personal", revision: 7 }),
        ],
      }),
    ];
    script.reads = [{ ...readIn("env-personal", true, 7), itemRevision: 8 }];
    const harness = mountTwoComputerMemoryScenario({
      configuration: "personal",
      bindingEnvironmentId: "env-personal",
      serviceEnabled: false,
      serviceRevision: 18,
      physicalHostId: mockLocalHostEntry.hostId,
    });
    harness.queryClient.setQueryData(
      authQueryKeys.registeredHosts(harness.auth, "user-me"),
      { hosts: [PERSONAL_PHYSICAL_HOST_ROW] },
    );
    harness.auth.fetchRegisteredHosts = () =>
      Promise.resolve({ hosts: [PERSONAL_PHYSICAL_HOST_ROW] });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    const personalCloud =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    const undoRequests: EnvironmentTransportRequest[] = [];
    setTeamEnvironmentCloudOverride({
      ...personalCloud,
      transport: async (request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "GET" && path.endsWith("/notices"))
          return {
            status: 200,
            text: JSON.stringify({
              notices: [
                {
                  kind: "agent_memory",
                  key: "memory",
                  os: null,
                  revision: 7,
                  writtenAt: 1,
                  source: "offline",
                  hostId: mockLocalHostEntry.hostId,
                  hostName: "This computer",
                  displaced: "previous",
                },
              ],
            }),
          };
        if (request.method === "POST" && path.endsWith("/changes/7/undo")) {
          undoRequests.push(request);
          return {
            status: 200,
            text: JSON.stringify({
              item: {
                kind: "agent_memory",
                key: "memory",
                os: null,
                value: { enabled: true },
                revision: 8,
                updatedAt: 2,
                writtenBy: {
                  source: "dashboard",
                  hostId: null,
                  hostName: null,
                },
              },
            }),
          };
        }
        return personalCloud.transport(request);
      },
    });
    useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
    renderPersonalMemories(harness);

    await screen.findByRole("switch", { name: SWITCH_NAME });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(cachedReads(harness)).toContainEqual({
        enabled: true,
        revision: 7,
        environmentId: "env-personal",
        itemRevision: 8,
      });
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(false);
    });
    expect(hostIdsOf(harness, "config.agentMemories.get")).toEqual([
      mockLocalHostEntry.hostId,
    ]);
    await screen.findByTestId("personal-notice");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoRequests).toHaveLength(1));
    const undoRequest = undoRequests.at(0);
    if (undoRequest === undefined)
      throw new Error("Personal Undo was not sent");
    expect(new URL(undoRequest.url).pathname).toBe(
      "/api/v3/environments/env-personal/changes/7/undo",
    );
    expect(undoRequest.body).toEqual({
      kind: "agent_memory",
      key: "memory",
      os: null,
    });
    await waitFor(() => {
      expect(harness.paramsOf("environment.readNow")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(hostIdsOf(harness, "environment.readNow")).toEqual([
      mockLocalHostEntry.hostId,
    ]);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle());
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          environmentId: "env-personal",
          revision: 8,
          value: { enabled: false },
        }),
      ]);
    });
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" &&
          request.headers[EXPECTED_HOST_ID_HEADER] ===
            mockLocalHostEntry.hostId,
      ),
    ).toBe(true);
    expect(hostIdsOf(harness, "config.agentMemories.set")).toEqual([]);
  });

  it("uses physical L's applied value and guarded revision when the window follows R", async () => {
    statusSupport.on = true;
    advertisePhysicalMemories();
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team A" },
      }),
    ];
    script.reads = [{ ...readIn(ENV, true, 7), itemRevision: 8 }];
    const harness = mountTwoComputerMemoryScenario({
      configuration: "team",
      bindingEnvironmentId: ENV,
      serviceEnabled: false,
      serviceRevision: 12,
      physicalHostId: mockLocalHostEntry.hostId,
    });
    renderSelectedTeamMemories(harness);

    await screen.findByRole("switch", { name: SWITCH_NAME });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(cachedReads(harness)).toContainEqual({
        ...readIn(ENV, true, 7),
        itemRevision: 8,
      });
      expect(
        harness.queryClient.getQueryData(agentMemoriesServiceItemQueryKey(ENV)),
      ).toEqual({ enabled: false, revision: 12 });
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(false);
    });
    expect(hostIdsOf(harness, "config.agentMemories.get")).toEqual([
      mockLocalHostEntry.hostId,
    ]);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle());

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          environmentId: ENV,
          kind: "agent_memory",
          key: "memory",
          revision: 8,
          value: { enabled: false },
        }),
      ]);
    });
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" &&
          request.headers[EXPECTED_HOST_ID_HEADER] ===
            mockLocalHostEntry.hostId,
      ),
    ).toBe(true);
    expect(hostIdsOf(harness, "config.agentMemories.set")).toEqual([]);
  });

  it("uses the selected service value when physical L is bound to another environment", async () => {
    statusSupport.on = true;
    advertisePhysicalMemories();
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team B" },
      }),
    ];
    script.reads = [{ ...readIn(OTHER_ENV, true, 7), itemRevision: 8 }];
    const harness = mountTwoComputerMemoryScenario({
      configuration: "team",
      bindingEnvironmentId: OTHER_ENV,
      serviceEnabled: false,
      serviceRevision: 31,
      physicalHostId: mockLocalHostEntry.hostId,
    });
    renderSelectedTeamMemories(harness);

    await screen.findByRole("switch", { name: SWITCH_NAME });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(toggle().hasAttribute("disabled")).toBe(false);
      expect(
        harness.queryClient.getQueryData(agentMemoriesServiceItemQueryKey(ENV)),
      ).toEqual({ enabled: false, revision: 31 });
    });
    expect(await line()).not.toContain(
      "This computer will send the change when it is online.",
    );
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle());

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          environmentId: ENV,
          revision: 31,
          value: { enabled: true },
        }),
      ]);
    });
    expect(hostIdsOf(harness, "config.agentMemories.set")).toEqual([]);
    expect(hostIdsOf(harness, "environment.host.read")).toEqual([
      mockLocalHostEntry.hostId,
    ]);
  });

  it("uses the selected service row on web without reading effective remote R", async () => {
    recordNegotiatedHostMethods(mockRemoteHostEntry.hostId, [
      "config.agentMemories.get",
      "config.agentMemories.set",
    ]);
    script.reads = [{ ...read(true, 42), itemRevision: 43 }];
    const harness = mountTwoComputerMemoryScenario({
      configuration: "team",
      bindingEnvironmentId: ENV,
      serviceEnabled: false,
      serviceRevision: 41,
      physicalHostId: null,
    });
    renderSelectedTeamMemories(harness);

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(false);
      expect(
        harness.queryClient.getQueryData(agentMemoriesServiceItemQueryKey(ENV)),
      ).toEqual({ enabled: false, revision: 41 });
    });
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          environmentId: ENV,
          revision: 41,
          value: { enabled: true },
        }),
      ]);
    });
    expect(harness.paramsOf("config.agentMemories.get")).toEqual([]);
    expect(harness.paramsOf("config.agentMemories.set")).toEqual([]);
    expect(harness.paramsOf("environment.host.read")).toEqual([]);
  });

  it("saves a legacy Team host baseline through the selected environment service", async () => {
    statusSupport.on = true;
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team A" },
      }),
    ];
    const serviceWrites: unknown[] = [];
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.host.read": () => ({
        ...TEAM_B_BINDING,
        environment: {
          ...TEAM_B_BINDING.environment,
          environmentId: "env-a",
          ownerId: "team-a",
          roomId: "room-a",
          label: "Team A",
        },
      }),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: false },
            revision: 12,
          }),
        ],
      }),
      "environment.configuration.items.put": (request) => {
        serviceWrites.push(request);
        return { outcome: "saved", revision: 13 };
      },
    });
    script.reads = [read(true, 5)];
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(1);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    await flipOn();

    await waitFor(() => expect(serviceWrites).toHaveLength(1));
    expect(serviceWrites[0]).toEqual(
      expect.objectContaining({
        environmentId: "env-a",
        kind: "agent_memory",
        key: "memory",
        revision: 12,
        value: { enabled: true },
      }),
    );
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
  });

  it("keeps one save guard across a Team A → Team B → Team A placement change", async () => {
    statusSupport.on = true;
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team A" },
      }),
    ];
    let bindingEnvironmentId: "env-a" | "env-b" = "env-a";
    const pendingWrite = Promise.withResolvers<{
      outcome: "saved";
      revision: number;
    }>();
    const replacementReads: PromiseWithResolvers<ConfigAgentMemoriesResponse>[] =
      [];
    let hostReads = 0;
    script.get = () => {
      hostReads += 1;
      if (hostReads === 1)
        return Promise.resolve({ ...read(false, 4), itemRevision: 5 });
      const replacementRead =
        Promise.withResolvers<ConfigAgentMemoriesResponse>();
      replacementReads.push(replacementRead);
      return replacementRead.promise;
    };
    script.set = () => {
      throw new Error("a revisioned Team host must save through the service");
    };
    let serviceEnabled = false;
    let serviceRevision = 13;
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.host.read": () => teamBindingFor(bindingEnvironmentId),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: serviceEnabled },
            revision: serviceRevision,
          }),
        ],
      }),
      "environment.configuration.items.put": () => {
        serviceEnabled = true;
        serviceRevision = 14;
        return pendingWrite.promise;
      },
    });
    bindCloudHostListToCurrentComputer();
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    const serviceItemsKey = agentMemoriesServiceItemQueryKey("env-a");
    await waitFor(() => {
      expect(hostReads).toBe(1);
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(toggle().hasAttribute("disabled")).toBe(false);
      expect(harness.queryClient.getQueryData(serviceItemsKey)).toEqual({
        enabled: false,
        revision: 13,
      });
    });
    await waitFor(() =>
      expect(cachedReads(harness)).toContainEqual({
        ...read(false, 4),
        itemRevision: 5,
      }),
    );
    await user.click(toggle());
    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(toggle().hasAttribute("disabled")).toBe(true);
    expect(harness.paramsOf("environment.configuration.items.put")[0]).toEqual(
      expect.objectContaining({
        environmentId: "env-a",
        kind: "agent_memory",
        key: "memory",
        revision: 5,
        value: { enabled: true },
      }),
    );
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" &&
          new URL(request.url).pathname.endsWith(
            "/environments/env-a/items/agent_memory",
          ) &&
          request.headers[EXPECTED_HOST_ID_HEADER] === "mock-local",
      ),
    ).toBe(true);
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);

    await refreshTeamBinding(
      harness,
      (environmentId) => {
        bindingEnvironmentId = environmentId;
      },
      "env-b",
    );
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(toggle().hasAttribute("disabled")).toBe(true);
    });
    act(() => {
      invalidateConfigurationReads(harness.queryClient, "env-a", [
        "environment.configuration.items",
      ]);
    });
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(true);
      expect(harness.queryClient.getQueryData(serviceItemsKey)).toEqual({
        enabled: true,
        revision: 14,
      });
    });
    expect(cachedReads(harness)).toContainEqual({
      ...read(false, 4),
      itemRevision: 5,
    });
    await user.click(toggle());
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);

    await refreshTeamBinding(
      harness,
      (environmentId) => {
        bindingEnvironmentId = environmentId;
      },
      "env-a",
    );
    await waitFor(() => expect(hostReads).toBeGreaterThan(1));
    expect(toggle().hasAttribute("disabled")).toBe(true);
    await user.click(toggle());
    await act(async () => {
      pendingWrite.resolve({ outcome: "saved", revision: 14 });
      await pendingWrite.promise;
    });

    await waitFor(() => expect(hostReads).toBeGreaterThan(2));
    const replacementRead = replacementReads.at(-1);
    expect(replacementRead).toBeDefined();
    if (replacementRead === undefined)
      throw new Error("replacement GET was not captured");
    await act(async () => {
      replacementRead.resolve({ ...read(true, 8), itemRevision: 15 });
      await replacementRead.promise;
    });
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(false);
    });
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("does not let a retired Team A confirmation replace the new GET after A → B → A", async () => {
    statusSupport.on = true;
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team A" },
      }),
    ];
    script.set = () => {
      throw new Error("a revisioned Team host must save through the service");
    };
    let bindingEnvironmentId: "env-a" | "env-b" = "env-a";
    const oldConfirmation =
      Promise.withResolvers<ConfigAgentMemoriesResponse>();
    let hostReads = 0;
    script.get = () => {
      hostReads += 1;
      if (hostReads === 1)
        return Promise.resolve({
          ...read(false, 4),
          itemRevision: 5,
        });
      if (hostReads === 2) return oldConfirmation.promise;
      return Promise.resolve({
        ...read(false, 8),
        itemRevision: 8,
      });
    };
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.host.read": () => teamBindingFor(bindingEnvironmentId),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: false },
            revision: 5,
          }),
        ],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 6,
      }),
    });
    bindCloudHostListToCurrentComputer();
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => {
      expect(hostReads).toBe(1);
      expect(toggle().hasAttribute("disabled")).toBe(false);
    });
    await user.click(toggle());
    await waitFor(() => expect(hostReads).toBe(2));
    expect(await line()).toContain("This host hasn't picked it up yet");

    for (const environmentId of ["env-b", "env-a"] as const) {
      await refreshTeamBinding(
        harness,
        (nextEnvironmentId) => {
          bindingEnvironmentId = nextEnvironmentId;
        },
        environmentId,
      );
      if (environmentId === "env-a")
        await waitFor(() => expect(hostReads).toBe(3));
    }

    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(cachedReads(harness)).toContainEqual({
        ...read(false, 8),
        itemRevision: 8,
      });
    });
    await act(async () => {
      oldConfirmation.resolve({
        ...read(true, 9),
        itemRevision: 9,
      });
      await oldConfirmation.promise;
    });
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(cachedReads(harness)).toContainEqual({
        ...read(false, 8),
        itemRevision: 8,
      });
    });
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("keeps the selected Team A source while the host binding reports Team B", async () => {
    statusSupport.on = true;
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team B" },
      }),
    ];
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.host.read": () => TEAM_B_BINDING,
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: true },
            revision: 12,
          }),
        ],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 13,
      }),
    });
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(await line()).not.toContain(
      "Waiting to reach your configuration. This computer will send the change when it is online.",
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(toggle);

    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1),
    );
    expect(harness.paramsOf("environment.configuration.items.put")[0]).toEqual(
      expect.objectContaining({
        environmentId: "env-a",
        kind: "agent_memory",
        key: "memory",
        revision: 12,
        value: { enabled: false },
      }),
    );
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
    expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(0);
  });

  it("falls back to Personal service when its cached host binding endpoint disappears", async () => {
    statusSupport.on = true;
    script.statuses = [
      environmentStatusFixture({ principal: { kind: "personal" } }),
    ];
    script.get = () =>
      Promise.resolve({
        enabled: true,
        revision: 7,
        environmentId: "env-personal",
        itemRevision: 8,
      });
    let bindingEndpointAvailable = true;
    let bindingReads = 0;
    const personalBinding: EnvironmentHostReadResponseV11 = {
      ...TEAM_B_BINDING,
      environment: {
        ...TEAM_B_BINDING.environment,
        environmentId: "env-personal",
        ownerKind: "user",
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Personal",
      },
    };
    const harness = mountTeamPage(
      { kind: "host" },
      {
        ...handlers(),
        "environment.list": () => ({
          environments: [
            {
              environmentId: "env-personal",
              ownerKind: "user",
              ownerId: "user-me",
              roomId: "room-personal",
              label: "Personal",
              effectiveRole: "owner",
              kind: "personal",
              hostCount: 1,
              providerHandle: null,
            },
          ],
        }),
        "environment.host.read": () => {
          bindingReads += 1;
          if (!bindingEndpointAvailable)
            throw new Error("host binding endpoint disappeared");
          return personalBinding;
        },
        "environment.configuration.items": () => ({
          items: [
            configurationItem({
              kind: "agent_memory",
              key: "memory",
              value: { enabled: false },
              revision: 18,
            }),
          ],
        }),
        "environment.configuration.items.put": () => ({
          outcome: "saved",
          revision: 19,
        }),
      },
    );
    bindCloudHostListToCurrentComputer();
    harness.queryClient.setQueryData(
      authQueryKeys.registeredHosts(harness.auth, "user-me"),
      { hosts: [] },
    );
    render(
      <ConfigurationSourceBoundary target={{ kind: "personal" }} section={null}>
        <AgentMemoriesSettingsPanel />
      </ConfigurationSourceBoundary>,
      { wrapper: withRunnerHost(harness) },
    );

    const bindingQueryKey = hostQueryKeys.methodScope(
      requireTeamHostClient().getActiveHostId(),
      "environment.host.read",
    );
    const serviceItemsKey = agentMemoriesServiceItemQueryKey("env-personal");
    const cachedBindingEnvironmentIds = (): (string | undefined)[] =>
      harness.queryClient
        .getQueriesData<EnvironmentHostReadResponseV11>({
          queryKey: bindingQueryKey,
        })
        .map(([, binding]) => binding?.environment.environmentId);
    await screen.findByRole("switch", { name: SWITCH_NAME });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(
      () => {
        expect(bindingReads).toBeGreaterThan(0);
        expect(cachedBindingEnvironmentIds()).toContain("env-personal");
        expect(cachedReads(harness)).toContainEqual({
          enabled: true,
          revision: 7,
          environmentId: "env-personal",
          itemRevision: 8,
        });
        expect(harness.queryClient.getQueryData(serviceItemsKey)).toEqual({
          enabled: false,
          revision: 18,
        });
        expect(toggle().getAttribute("aria-checked")).toBe("true");
        expect(toggle().hasAttribute("disabled")).toBe(false);
      },
      { timeout: 5_000 },
    );
    bindingEndpointAvailable = false;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: bindingQueryKey,
      });
    });
    await waitFor(() => expect(bindingReads).toBeGreaterThan(1));
    expect(cachedBindingEnvironmentIds()).toContain("env-personal");
    await waitFor(() => {
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(toggle().hasAttribute("disabled")).toBe(false);
      expect(harness.queryClient.getQueryData(serviceItemsKey)).toEqual({
        enabled: false,
        revision: 18,
      });
    });
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle());

    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1),
    );
    expect(harness.paramsOf("environment.configuration.items.put")[0]).toEqual(
      expect.objectContaining({
        environmentId: "env-personal",
        revision: 18,
        value: { enabled: true },
      }),
    );
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
    expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(1);
  });

  it("saves from the service with no computer in the selected environment", async () => {
    const serviceWrites: unknown[] = [];
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: false },
            revision: 31,
          }),
        ],
      }),
      "environment.configuration.items.put": (request) => {
        serviceWrites.push(request);
        return { outcome: "saved", revision: 32 };
      },
    });
    teamHostBoundary.client =
      requireTeamHostClient().createRequesterForHostId(null);
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(await line()).not.toContain(
      "Waiting to reach your configuration. This computer will send the change when it is online.",
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(toggle);

    await waitFor(() => expect(serviceWrites).toHaveLength(1));
    expect(serviceWrites[0]).toEqual(
      expect.objectContaining({
        environmentId: "env-a",
        revision: 31,
        value: { enabled: true },
      }),
    );
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
  });

  it("uses the shared stale-write notice for a no-host Team service conflict", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "agent_memory",
            key: "memory",
            value: { enabled: false },
            revision: 41,
          }),
        ],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "conflict",
        current: null,
      }),
    });
    teamHostBoundary.client =
      requireTeamHostClient().createRequesterForHostId(null);
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle);

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        "This setting was changed just now.",
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
  });

  it.each(["settled", "held initial"] as const)(
    "refreshes the Personal switch when a revision overtakes a %s GET",
    async (initialRead) => {
      let releaseInitial: (value: ConfigAgentMemoriesResponse) => void = () => {
        throw new Error("initial GET has not started");
      };
      if (initialRead === "held initial") {
        let first = true;
        script.get = () => {
          if (!first) return Promise.resolve(read(true, 6));
          first = false;
          return new Promise((resolve) => {
            releaseInitial = resolve;
          });
        };
      }
      script.statuses = [
        environmentStatusFixture({
          principal: { kind: "personal" },
          receivedRevision: 5,
          appliedRevision: 5,
        }),
      ];
      const harness = mountTeamPage(
        { kind: "host" },
        {
          ...handlers(),
          "environment.list": () => ({
            environments: [
              {
                environmentId: ENV,
                ownerKind: "user",
                ownerId: "user-me",
                roomId: "room-personal",
                label: "Personal",
                effectiveRole: "owner",
                kind: "personal",
                hostCount: 1,
                providerHandle: null,
              },
            ],
          }),
        },
      );
      harness.queryClient.setDefaultOptions({
        queries: {
          retry: false,
          staleTime: 60_000,
          gcTime: 300_000,
        },
      });
      statusSupport.on = true;
      render(
        <>
          <PersonalRevision />
          <AgentMemoriesSettingsPanel />
        </>,
        { wrapper: withRunnerHost(harness) },
      );
      await waitFor(() => {
        expect(screen.getByTestId("personal-revision").textContent).toBe("5");
        if (initialRead === "settled") {
          expect(
            screen
              .getByRole("switch", { name: SWITCH_NAME })
              .getAttribute("aria-checked"),
          ).toBe("false");
        }
        expect(harness.paramsOf("environment.list")).toHaveLength(1);
        expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(1);
      });
      script.reads = [read(true, 6)];
      script.statuses = [
        environmentStatusFixture({
          principal: { kind: "personal" },
          receivedRevision: 6,
          appliedRevision: 6,
        }),
      ];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            requireTeamHostClient().getActiveHostId(),
            "environment.status",
          ),
        });
      });
      await waitFor(() =>
        expect(screen.getByTestId("personal-revision").textContent).toBe("6"),
      );
      if (initialRead === "held initial") {
        act(() => {
          releaseInitial(read(false, 5));
        });
      }
      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", {
              name: SWITCH_NAME,
            })
            .getAttribute("aria-checked"),
        ).toBe("true"),
      );
      expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(0);
    },
  );

  it("rejects retained confirmation data when a Personal revision cancels the populated post-status read", async () => {
    let reads = 0;
    let releasePostStatus: (
      value: ConfigAgentMemoriesResponse,
    ) => void = () => {
      throw new Error("post-status read has not started");
    };
    script.get = () => {
      reads += 1;
      if (reads === 1) return Promise.resolve(read(false, 5));
      if (reads === 2) return Promise.resolve(read(true, 9));
      if (reads === 3)
        return new Promise((resolve) => {
          releasePostStatus = resolve;
        });
      // Keep the canonical reread unavailable: it cannot supply confirmation.
      if (reads === 4) return new Promise(() => undefined);
      return Promise.resolve(read(false, 10));
    };
    script.set = () => queuedAnswer(UPLOAD);
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "personal" },
        receivedRevision: 5,
        appliedRevision: 5,
        acceptedUploads: [receipt({ revision: 7 })],
      }),
    ];
    const harness = mountTeamPage(
      { kind: "host" },
      {
        ...handlers(),
        "environment.list": () => ({
          environments: [
            {
              environmentId: ENV,
              ownerKind: "user",
              ownerId: "user-me",
              roomId: "room-personal",
              label: "Personal",
              effectiveRole: "owner",
              kind: "personal",
              hostCount: 1,
              providerHandle: null,
            },
          ],
        }),
      },
    );
    harness.queryClient.setDefaultOptions({
      queries: {
        retry: false,
        staleTime: 60_000,
        gcTime: 300_000,
      },
    });
    statusSupport.on = true;
    render(
      <>
        <PersonalRevision />
        <AgentMemoriesSettingsPanel />
      </>,
      { wrapper: withRunnerHost(harness) },
    );
    await waitFor(() =>
      expect(screen.getByTestId("personal-revision").textContent).toBe("5"),
    );
    await flipOn();
    await waitFor(() => expect(reads).toBe(3));
    script.statuses = [
      environmentStatusFixture({
        principal: { kind: "personal" },
        receivedRevision: 10,
        appliedRevision: 10,
        acceptedUploads: [receipt({ revision: 7 })],
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          requireTeamHostClient().getActiveHostId(),
          "environment.status",
        ),
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("personal-revision").textContent).toBe("10");
      expect(reads).toBe(4);
    });
    expect(await line()).toContain("Waiting to reach your configuration");
    expect(
      screen
        .getByRole("switch", { name: SWITCH_NAME })
        .getAttribute("aria-checked"),
    ).toBe("false");
    act(() => releasePostStatus(read(false, 10)));
  });

  it.each(["applied", "saved", "queued"] as const)(
    "shows the confirmed %s read at once when Settings reopens inside cache freshness, and reads once more",
    async (state) => {
      script.set = () =>
        state === "queued"
          ? queuedAnswer(UPLOAD)
          : {
              enabled: true,
              state,
              revision: 6,
              environmentId: ENV,
              uploadId: null,
            };
      script.reads = [read(false, 5), read(true, 6)];
      script.statuses = [
        environmentStatusFixture({
          acceptedUploads: [receipt({ revision: 6 })],
        }),
      ];
      const harness = mountTeamPage({ kind: "host" }, handlers());
      // Match production freshness and keep the entry across page navigation.
      harness.queryClient.setDefaultOptions({
        queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
        mutations: { retry: false },
      });
      const view = render(<AgentMemoriesSettingsPanel />, {
        wrapper: withRunnerHost(harness),
      });
      await flipOn();
      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", {
              name: SWITCH_NAME,
            })
            .getAttribute("aria-checked"),
        ).toBe("true"),
      );
      await waitFor(async () =>
        expect(await line()).toContain("Running agents pick this up"),
      );
      const confirmedReads = harness.paramsOf(
        "config.agentMemories.get",
      ).length;
      view.rerender(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      // The reopen's read is held, so what the row shows meanwhile is the cache.
      let landReopenRead: (value: ConfigAgentMemoriesResponse) => void = () => {
        throw new Error("the reopen read has not started");
      };
      script.get = () =>
        new Promise((resolve) => {
          landReopenRead = resolve;
        });
      view.rerender(<AgentMemoriesSettingsPanel />);
      const toggle = (): HTMLElement =>
        screen.getByRole("switch", { name: SWITCH_NAME });
      await waitFor(() =>
        expect(harness.paramsOf("config.agentMemories.get").length).toBe(
          confirmedReads + 1,
        ),
      );
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(false);

      act(() => landReopenRead(read(true, 6)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(toggle().hasAttribute("disabled")).toBe(false);
      expect(harness.paramsOf("config.agentMemories.get").length).toBe(
        confirmedReads + 1,
      );
    },
  );

  it("reads the host on every open, however fresh the cache, and swaps the cached answer for the host's once it lands", async () => {
    script.reads = [read(true, 5)];
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    const toggle = (): HTMLElement =>
      screen.getByRole("switch", { name: SWITCH_NAME });
    await waitFor(() =>
      expect(toggle().getAttribute("aria-checked")).toBe("true"),
    );
    const firstReads = harness.paramsOf("config.agentMemories.get").length;
    view.rerender(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    // The host has moved on since: off, at a newer revision.
    let landReopenRead: (value: ConfigAgentMemoriesResponse) => void = () => {
      throw new Error("the reopen read has not started");
    };
    script.get = () =>
      new Promise((resolve) => {
        landReopenRead = resolve;
      });
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.get").length).toBe(
        firstReads + 1,
      ),
    );
    expect(toggle().getAttribute("aria-checked")).toBe("true");

    act(() => landReopenRead(read(false, 6)));
    await waitFor(() =>
      expect(toggle().getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("refetches on reopening after focus rereads an unconfirmed write", async () => {
    function FocusReader(): null {
      useRereadHostReadsOnFocus(requireTeamHostClient().getActiveHostId());
      return null;
    }
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const content = (
      <>
        <FocusReader />
        <AgentMemoriesSettingsPanel />
      </>
    );
    const view = render(content, { wrapper: withRunnerHost(harness) });
    await screen.findByRole("switch", {
      name: SWITCH_NAME,
    });
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await waitFor(() =>
      expect(
        harness.paramsOf("config.agentMemories.get").length,
      ).toBeGreaterThan(1),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const beforeFocus = harness.paramsOf("config.agentMemories.get").length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(
        harness.paramsOf("config.agentMemories.get").length,
      ).toBeGreaterThan(beforeFocus),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    view.rerender(null);
    script.reads = [read(true, 6)];
    const reads = harness.paramsOf("config.agentMemories.get").length;
    view.rerender(content);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(harness.paramsOf("config.agentMemories.get").length).toBeGreaterThan(
      reads,
    );
  });

  it("refetches an unconfirmed write when reopening inside cache freshness", async () => {
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    const waitingReads = harness.paramsOf("config.agentMemories.get").length;
    view.rerender(null);
    script.reads = [read(true, 6)];
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", {
            name: SWITCH_NAME,
          })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(
      waitingReads + 1,
    );
  });

  it.each([
    { name: "newer revision", next: read(false, 7) },
    { name: "new environment", next: readIn(OTHER_ENV, false, 7) },
  ])(
    "keeps a GET received before a held setter reply: $name",
    async ({ next }) => {
      let release: (value: ConfigAgentMemoriesSetResponse) => void = () => {
        throw new Error("setter was not started");
      };
      script.set = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      const harness = mountTeamPage({ kind: "host" }, handlers());
      harness.queryClient.setDefaultOptions({
        queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
        mutations: { retry: false },
      });
      const view = render(<AgentMemoriesSettingsPanel />, {
        wrapper: withRunnerHost(harness),
      });
      await flipOn();
      await waitFor(() =>
        expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(1),
      );
      script.reads = [next];
      await act(async () => {
        await harness.queryClient.refetchQueries({ type: "active" });
      });
      act(() => {
        release({
          enabled: true,
          state: "applied",
          revision: 6,
          environmentId: ENV,
          uploadId: null,
        });
      });
      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", { name: SWITCH_NAME })
            .getAttribute("aria-checked"),
        ).toBe("false"),
      );
      view.rerender(null);
      view.rerender(<AgentMemoriesSettingsPanel />);
      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", { name: SWITCH_NAME })
            .getAttribute("aria-checked"),
        ).toBe("false"),
      );
    },
  );

  it("publishes confirmed evidence newer than an intervening canonical read", async () => {
    let release: (value: ConfigAgentMemoriesSetResponse) => void = () => {
      throw new Error("setter was not started");
    };
    script.set = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(1),
    );
    script.reads = [read(false, 6)];
    await act(async () => {
      await harness.queryClient.refetchQueries({ type: "active" });
    });
    act(() => {
      release({
        enabled: true,
        state: "applied",
        revision: 7,
        environmentId: ENV,
        uploadId: null,
      });
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    view.rerender(null);
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("withholds confirmation dispatch while requester authority is unavailable", async () => {
    const harness = mountTeamPage({ kind: "host" }, handlers());
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(2),
    );
    const authority = vi
      .spyOn(requireTeamHostClient(), "getRequestContextUserId")
      .mockReturnValue(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(2);
    authority.mockRestore();
    script.reads = [read(true, 6)];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("keeps an applied write when an older GET arrives afterward", async () => {
    let release: (value: ConfigAgentMemoriesResponse) => void = () => {
      throw new Error("getter was not started");
    };
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await screen.findByRole("switch", {
      name: SWITCH_NAME,
    });
    script.get = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    let refetch: Promise<void> = Promise.resolve();
    act(() => {
      refetch = harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(2),
    );
    script.set = () => ({
      enabled: true,
      state: "applied",
      revision: 6,
      environmentId: ENV,
      uploadId: null,
    });
    await flipOn();
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await act(async () => {
      release(read(false, 5));
      await refetch;
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    view.rerender(null);
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("refetches on reopening when an older GET outlives a lost setter response", async () => {
    let release: (value: ConfigAgentMemoriesResponse) => void = () => {
      throw new Error("getter was not started");
    };
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(1),
    );
    script.get = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    let refetch: Promise<void> = Promise.resolve();
    act(() => {
      refetch = harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.get")).toHaveLength(2),
    );
    script.set = () => {
      script.reads = [read(true, 6)];
      throw new Error("response lost");
    };
    await flipOn();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    script.get = null;
    await act(async () => {
      release(read(false, 5));
      await refetch;
    });
    const reads = harness.paramsOf("config.agentMemories.get").length;
    view.rerender(null);
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(harness.paramsOf("config.agentMemories.get").length).toBeGreaterThan(
      reads,
    );
  });

  it("refetches after a committed setter loses its response", async () => {
    script.set = () => {
      script.reads = [read(true, 6)];
      throw new Error("response lost");
    };
    const harness = mountTeamPage({ kind: "host" }, handlers());
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    });
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const reads = harness.paramsOf("config.agentMemories.get").length;
    view.rerender(null);
    view.rerender(<AgentMemoriesSettingsPanel />);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(harness.paramsOf("config.agentMemories.get").length).toBeGreaterThan(
      reads,
    );
  });

  it.each([
    { name: "later writer", next: read(false, 7) },
    { name: "same-host environment change", next: readIn(OTHER_ENV, false, 2) },
  ])(
    "shows a real query refetch after terminal application: $name",
    async ({ next }) => {
      script.set = () => ({
        enabled: true,
        state: "applied",
        revision: 6,
        environmentId: ENV,
        uploadId: null,
      });
      const harness = mount();
      await flipOn();
      const toggle = screen.getByRole("switch", {
        name: SWITCH_NAME,
      });
      await waitFor(() =>
        expect(toggle.getAttribute("aria-checked")).toBe("true"),
      );
      script.reads = [next];
      await act(async () => {
        await harness.queryClient.refetchQueries({ type: "active" });
      });
      await waitFor(() =>
        expect(toggle.getAttribute("aria-checked")).toBe("false"),
      );
    },
  );

  it("retires an active observation when a new client serves the same host", async () => {
    let resolveStatus: (value: EnvironmentStatusResponseV13) => void = () => {
      throw new Error("status was not started");
    };
    script.set = () => queuedAnswer(UPLOAD);
    script.status = () =>
      new Promise((resolve) => {
        resolveStatus = resolve;
      });
    const original = mountTeamPage({ kind: "host" }, handlers());
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(original),
    });
    const oldClient = requireTeamHostClient();
    await flipOn();
    await waitFor(() =>
      expect(original.paramsOf("environment.status").length).toBe(1),
    );
    expect(await line()).toContain("Waiting to reach your configuration");

    // Replace only the requester, preserving the host, mounted row and QueryClient.
    const replacement = mountTeamPage({ kind: "host" }, handlers());
    expect(requireTeamHostClient()).not.toBe(oldClient);
    expect(requireTeamHostClient().getActiveHostId()).toBe(
      oldClient.getActiveHostId(),
    );
    view.rerender(<AgentMemoriesSettingsPanel />);
    script.reads = [read(true, 7)];
    await act(async () => {
      await original.queryClient.refetchQueries({ type: "active" });
    });
    const toggle = screen.getByRole("switch", {
      name: SWITCH_NAME,
    });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(await line()).toContain("Running agents pick this up");

    // A response from the abandoned observer cannot restore its queued state.
    act(() => {
      resolveStatus(
        environmentStatusFixture({
          acceptedUploads: [receipt({ revision: null })],
        }),
      );
    });
    script.reads = [readIn(OTHER_ENV, false, 2)];
    await act(async () => {
      await original.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    const oldReads = original.paramsOf("config.agentMemories.get").length;
    const newReads = replacement.paramsOf("config.agentMemories.get").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRMATION_BOUND_MS + 10_000);
    });
    expect(await line()).toContain("Running agents pick this up");
    expect(original.paramsOf("config.agentMemories.get").length).toBe(oldReads);
    expect(original.paramsOf("environment.status").length).toBe(1);
    expect(replacement.paramsOf("config.agentMemories.get").length).toBe(
      newReads,
    );
    expect(replacement.paramsOf("environment.status").length).toBe(0);
  });

  it("says the change is saved until the host's own read reaches its revision, then stops saying anything", async () => {
    // Saved at 6; this host still reads 5, then 6 on its next read.
    script.reads = [read(false, 5), read(false, 5), read(true, 6)];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    // The row re-reads at the configuration cadence; the third answer is the
    // one carrying the revision the write was saved as.
    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
    expect(await line()).not.toContain("hasn't picked it up");
  });

  it("keeps waiting for a read that already carries the asked-for value at an EARLIER revision", async () => {
    // The setting was turned on at revision 4, turned off in a delta this host
    // has not received, and turned on again here, saved as 6. Every read after
    // the write answers `true` - the value this write asked for - while still
    // standing on revision 4, which is the earlier of the two. Taking that as
    // arrival would report success for a state the undelivered revision 5 had
    // already overturned.
    script.reads = [read(false, 4), read(true, 4)];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await line()).toContain("This host hasn't picked it up yet");
  });

  it("supersedes an earlier write with the newer one, saying nothing about the one it replaced", async () => {
    mount();
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );

    // A second flip, which the configuration takes and this host has already
    // received: the row speaks for THIS write, and the first is not reported
    // as still waiting, nor as having failed.
    script.reads = [read(false, 5), read(true, 8)];
    script.set = () => ({
      enabled: true,
      state: "applied",
      revision: 8,
      environmentId: ENV,
      uploadId: null,
    });
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
    const text = await line();
    expect(text).not.toContain("hasn't picked it up");
    expect(text).not.toContain("Couldn't change");
  });

  it("reads a revision at or past the write's with the OTHER value as unconfirmed, never as arrival", async () => {
    // A later revision overturned it: the pointer is past 6 and reads `false`,
    // which is not what the write asked for.
    script.reads = [read(false, 5), read(false, 9)];
    mount();
    await flipOn();

    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(async () =>
      expect(await line()).toContain("can't be shown here"),
    );
  });

  it("says a write the configuration answered with no revision cannot be shown to have arrived", async () => {
    script.set = () => savedAnswer({ enabled: true, revision: null });
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("can't be shown here"),
    );
  });

  it("holds a queued edit as waiting to be sent while its row is in the queue", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    script.statuses = [
      environmentStatusFixture({
        pendingUploads: [
          pendingUploadFixture({
            kind: "agent_memory",
            key: "memory",
            uploadId: UPLOAD,
          }),
        ],
      }),
    ];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Waiting to reach your configuration"),
    );
  });

  it("takes a queued edit's acknowledgement as the revision to wait for, and settles when the read reaches it", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    // The drain sent it and the host kept the acknowledgement: saved at 7.
    script.statuses = [
      environmentStatusFixture({ acceptedUploads: [receipt({ revision: 7 })] }),
    ];
    script.reads = [
      read(false, 5),
      read(false, 5),
      read(false, 5),
      read(true, 7),
    ];
    const harness = mountTeamPageNegotiating({ kind: "host" }, handlers(), {
      "environment.status": { major: 1, minor: 2 },
    });
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
  });

  it("shows a queued edit's stale refusal from a negotiated 1.1 host", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    script.statuses = [
      environmentStatusFixture({
        pendingUploads: [
          pendingUploadFixture({
            kind: "agent_memory",
            key: "memory",
            uploadId: UPLOAD,
            receipt: "refused",
            code: "ENVIRONMENT_WRITE_STALE",
          }),
        ],
      }),
    ];
    const harness = mountTeamPageNegotiating({ kind: "host" }, handlers(), {
      "environment.status": { major: 1, minor: 1 },
    });
    render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Someone else changed this setting first"),
    );
  });

  it("keeps an acknowledgement whose revision the host's projection already passed, instead of losing the write to the fast path", async () => {
    // The projection reached 9 before the first status read, which an earlier
    // design dropped the receipt for - deleting the only evidence the queued
    // write had. Here it is still there, so the write is placed, not lost.
    script.set = () => queuedAnswer(UPLOAD);
    script.reads = [read(false, 2), read(true, 9)];
    script.statuses = [
      environmentStatusFixture({ acceptedUploads: [receipt({ revision: 7 })] }),
    ];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
    expect(await line()).not.toContain("Waiting to reach");
  });

  it("will not take an acknowledgement saved in another configuration as this write's", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    // The read is otherwise everything the write needs - this configuration,
    // past the receipt's revision, carrying the value asked for - so the
    // configuration the acknowledgement names is what decides the outcome.
    script.reads = [read(false, 2), read(true, 9)];
    script.statuses = [
      environmentStatusFixture({
        acceptedUploads: [receipt({ environmentId: OTHER_ENV })],
      }),
    ];
    mount();
    await flipOn();

    // An unrelated receipt leaves this upload queued.
    await waitFor(async () =>
      expect(await line()).toContain("Waiting to reach your configuration"),
    );
  });

  it.each([
    { kind: "shell" as const },
    { key: "other" },
    { os: "linux" as const },
  ])("ignores a receipt with a mismatched identity: %o", async (identity) => {
    script.set = () => queuedAnswer(UPLOAD);
    script.reads = [read(false, 2), read(true, 9)];
    script.statuses = [
      environmentStatusFixture({ acceptedUploads: [receipt(identity)] }),
    ];
    mount();
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("Waiting to reach your configuration"),
    );
  });

  it("retains the accepted revision when a later status omits the receipt", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    script.reads = [
      read(false, 2),
      read(false, 2),
      read(false, 2),
      read(true, 7),
    ];
    script.statuses = [
      environmentStatusFixture({ acceptedUploads: [receipt({})] }),
      environmentStatusFixture({}),
    ];
    mount();
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
  });

  it("does not acknowledge a matching revision from an unavailable environment", async () => {
    script.reads = [
      read(false, 2),
      { enabled: true, revision: 6, environmentId: null },
    ];
    mount();
    await flipOn();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await line()).toContain("This host hasn't picked it up yet");
  });

  it("says an acknowledgement that names no revision cannot be shown to have arrived", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    script.statuses = [
      environmentStatusFixture({
        acceptedUploads: [receipt({ revision: null })],
      }),
    ];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("can't be shown here"),
    );
  });

  it("reports a refused queued edit as a failure to change the setting", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    script.statuses = [
      environmentStatusFixture({
        pendingUploads: [
          pendingUploadFixture({
            kind: "agent_memory",
            key: "memory",
            uploadId: UPLOAD,
            receipt: "refused",
            code: "permission_denied",
          }),
        ],
      }),
    ];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Your configuration refused this change"),
    );
  });

  it("keeps a queued edit waiting while its receipt is absent", async () => {
    script.set = () => queuedAnswer(UPLOAD);
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("Waiting to reach your configuration"),
    );
  });

  it.each([
    {
      name: "applied",
      answer: () => savedAnswer({ enabled: true, revision: 6 }),
      reads: [read(false, 5), read(true, 6)],
      statuses: [environmentStatusFixture({})],
      text: "Running agents pick this up",
    },
    {
      name: "unconfirmed",
      answer: () => savedAnswer({ enabled: true, revision: null }),
      reads: [read(false, 5)],
      statuses: [environmentStatusFixture({})],
      text: "can't be shown here",
    },
    {
      name: "refused",
      answer: () => queuedAnswer(UPLOAD),
      reads: [read(false, 5)],
      statuses: [
        environmentStatusFixture({
          pendingUploads: [
            pendingUploadFixture({
              kind: "agent_memory",
              key: "memory",
              uploadId: UPLOAD,
              receipt: "refused",
              code: "permission_denied",
            }),
          ],
        }),
      ],
      text: "Your configuration refused this change",
    },
    {
      name: "switch",
      answer: () => savedAnswer({ enabled: true, revision: 6 }),
      reads: [read(false, 5), readIn(OTHER_ENV, false, 3)],
      statuses: [environmentStatusFixture({})],
      text: "Running agents pick this up",
    },
  ])(
    "stops observer requests after $name",
    async ({ answer, reads, statuses, text }) => {
      script.set = answer;
      script.reads = reads;
      script.statuses = statuses;
      const harness = mount();
      await flipOn();
      await waitFor(async () => expect(await line()).toContain(text));
      const readsAtTerminal = harness.paramsOf(
        "config.agentMemories.get",
      ).length;
      const statusesAtTerminal = harness.paramsOf("environment.status").length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(harness.paramsOf("config.agentMemories.get").length).toBe(
        readsAtTerminal,
      );
      expect(harness.paramsOf("environment.status").length).toBe(
        statusesAtTerminal,
      );
    },
  );

  it("reports a setter failure once through the shared host notice", async () => {
    script.set = () => {
      throw new Error("the connection dropped");
    };
    mount();
    await flipOn();

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const text = await line();
    expect(text).not.toContain("Couldn't change this setting");
    expect(text).not.toContain("Someone else");
    expect(text).not.toContain("Saved to your configuration");
  });

  it("stops re-reading once the bound runs out, and says the change was not confirmed", async () => {
    // A host whose delta never comes: every read stays behind the revision.
    const harness = mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(CONFIRMATION_BOUND_MS + 1_000);
    await waitFor(async () =>
      expect(await line()).toContain("can't be shown here"),
    );
    const settled = harness.paramsOf("config.agentMemories.get").length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(settled);
  });

  it("expires during a stalled getter and ignores its late answer", async () => {
    let resolveRead: (value: ConfigAgentMemoriesResponse) => void = () => {
      throw new Error("getter was not started");
    };
    const harness = mount();
    await screen.findByRole("switch", {
      name: SWITCH_NAME,
    });
    script.get = () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      });
    await flipOn();
    await waitFor(() =>
      expect(
        harness.paramsOf("config.agentMemories.get").length,
      ).toBeGreaterThan(1),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRMATION_BOUND_MS + 1_000);
    });
    expect(await line()).toContain("can't be shown here");
    const count = harness.paramsOf("config.agentMemories.get").length;
    const statusCount = harness.paramsOf("environment.status").length;
    act(() => {
      resolveRead(read(true, 6));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(await line()).toContain("can't be shown here");
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(count);
    expect(harness.paramsOf("environment.status").length).toBe(statusCount);
  });

  it("stands down when the configuration switches while status is in flight", async () => {
    let resolveStatus: (value: EnvironmentStatusResponseV13) => void = () => {
      throw new Error("status was not started");
    };
    script.set = () => queuedAnswer(UPLOAD);
    script.reads = [read(false, 5), read(false, 5), readIn(OTHER_ENV, true, 9)];
    script.status = () =>
      new Promise((resolve) => {
        resolveStatus = resolve;
      });
    const harness = mount();
    await flipOn();
    await waitFor(() =>
      expect(harness.paramsOf("environment.status").length).toBe(1),
    );
    act(() => {
      resolveStatus(
        environmentStatusFixture({ acceptedUploads: [receipt({})] }),
      );
    });
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
    const reads = harness.paramsOf("config.agentMemories.get").length;
    const statuses = harness.paramsOf("environment.status").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(reads);
    expect(harness.paramsOf("environment.status").length).toBe(statuses);
  });

  it("ignores an older held status after a newer write supersedes it", async () => {
    let resolveStatus: (value: EnvironmentStatusResponseV13) => void = () => {
      throw new Error("status was not started");
    };
    script.set = () => queuedAnswer(UPLOAD);
    script.status = () =>
      new Promise((resolve) => {
        resolveStatus = resolve;
      });
    const harness = mount();
    await flipOn();
    await waitFor(() =>
      expect(harness.paramsOf("environment.status").length).toBe(1),
    );
    script.set = () => ({
      enabled: true,
      state: "applied",
      revision: 8,
      environmentId: ENV,
      uploadId: null,
    });
    await flipOn();
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
    const reads = harness.paramsOf("config.agentMemories.get").length;
    const statuses = harness.paramsOf("environment.status").length;
    act(() => {
      resolveStatus(
        environmentStatusFixture({
          acceptedUploads: [receipt({ revision: null })],
        }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(await line()).toContain("Running agents pick this up");
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(reads);
    expect(harness.paramsOf("environment.status").length).toBe(statuses);
  });

  it("ignores a status response after the row unmounts", async () => {
    let resolveStatus: (value: EnvironmentStatusResponseV13) => void = () => {
      throw new Error("status was not started");
    };
    script.set = () => queuedAnswer(UPLOAD);
    script.status = () =>
      new Promise((resolve) => {
        resolveStatus = resolve;
      });
    const harness = mount();
    await flipOn();
    await waitFor(() =>
      expect(harness.paramsOf("environment.status").length).toBe(1),
    );
    cleanup();
    const reads = harness.paramsOf("config.agentMemories.get").length;
    const statuses = harness.paramsOf("environment.status").length;
    act(() => {
      resolveStatus(
        environmentStatusFixture({ acceptedUploads: [receipt({})] }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(harness.paramsOf("config.agentMemories.get").length).toBe(reads);
    expect(harness.paramsOf("environment.status").length).toBe(statuses);
  });

  it("stands down silently once the row is reading another configuration", async () => {
    // The host rebound part-way through the wait: what it reads is another
    // configuration's, so this write is not something the row can report on
    // any more.
    script.reads = [
      read(false, 5),
      read(false, 5),
      readIn(OTHER_ENV, false, 3),
    ];
    mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await waitFor(async () =>
      expect(await line()).toContain("Running agents pick this up"),
    );
  });

  it("keeps stale-write origin in the shared notice without duplicating it inline", async () => {
    script.set = () => {
      throw HostRpcError.fromWireEnvelope(
        {
          code: "ENVIRONMENT_WRITE_STALE",
          message: "someone else changed it",
          staleWrite: { changedBy: { kind: "dashboard" }, currentRevision: 6 },
        },
        "req-stale",
        "config.agentMemories.set",
      );
    };
    mount();
    await flipOn();

    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
    expect(toast.info).toHaveBeenCalledWith(
      "This setting was changed just now.",
      { id: "environment-write-stale" },
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(await line()).not.toContain("Someone else changed this setting");
  });

  it("finishes after navigation with one shared setter failure notice", async () => {
    let reject: (error: Error) => void = () => {
      throw new Error("setter was not started");
    };
    script.set = () =>
      new Promise((_resolve, rejectWrite) => {
        reject = rejectWrite;
      });
    const harness = mountTeamPage({ kind: "host" }, handlers());
    const view = render(<AgentMemoriesSettingsPanel />, {
      wrapper: withRunnerHost(harness),
    });
    await flipOn();
    await waitFor(() =>
      expect(harness.paramsOf("config.agentMemories.set")).toHaveLength(1),
    );
    view.unmount();
    act(() => reject(new Error("response lost after navigation")));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  });

  it("never asks for the host's configuration card for a write the configuration already took", async () => {
    const harness = mount();
    await flipOn();

    await waitFor(async () =>
      expect(await line()).toContain("This host hasn't picked it up yet"),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(harness.paramsOf("environment.status")).toEqual([]);
  });

  describe("a save the host answers local_only, on a computer bound to no configuration", () => {
    const localOnly = (enabled: boolean): ConfigAgentMemoriesSetResponse => ({
      state: "local_only",
      enabled,
    });
    it("takes the answer as the read of a row that read no configuration, settled, with no environment or revision of its own", async () => {
      script.reads = [{ enabled: false, revision: null, environmentId: null }];
      script.set = () => localOnly(true);
      const harness = mount();
      await flipOn();

      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", { name: SWITCH_NAME })
            .getAttribute("aria-checked"),
        ).toBe("true"),
      );
      expect(await line()).toContain("Running agents pick this up");
      expect(cachedReads(harness)).toEqual([
        { enabled: true, revision: null, environmentId: null },
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("ends a row that read a configuration settled, without taking the answer as its read", async () => {
      script.reads = [read(false, 5)];
      script.set = () => localOnly(true);
      const harness = mount();
      await flipOn();

      await waitFor(async () =>
        expect(await line()).toContain("Running agents pick this up"),
      );
      expect(
        screen
          .getByRole("switch", { name: SWITCH_NAME })
          .getAttribute("aria-checked"),
      ).toBe("false");
      expect(cachedReads(harness)).toEqual([
        { ...read(false, 5), itemRevision: "legacy" },
      ]);
    });
  });
});
