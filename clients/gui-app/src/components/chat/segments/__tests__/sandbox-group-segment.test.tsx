import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  StreamRuntimeContext,
  recordStreamClientIdentity,
  recordStreamClientViewer,
} from "@/lib/host/stream-runtime-context";
import type { ResourcesStreamClientOptions } from "@traycer-clients/shared/host-transport/resources-stream-client";
import { acquireSharedGlobalResourceStream } from "@/stores/resources/shared-global-resource-stream";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../../../__tests__/create-fake-runner-host";
import { dropLibraryStylesheets } from "@/__tests__/drop-library-stylesheets";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { queryMountedChatBlock } from "@/components/chat/chat-navigation-highlight";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { SandboxGroupSegment } from "@/components/chat/segments/sandbox-group-segment";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { configurationItem } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxOperationFixture,
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxListQueryOptions,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxVerbFailureLine } from "@/lib/sandboxes/sandbox-strings";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { serveEnvironmentList } from "@/hooks/sandboxes/__tests__/sandbox-environment-list-fixture";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { useGuestResourceReadings } from "@/stores/resources/guest-resource-readings";

const NOW = 1_800_000_000_000;
const PERSONAL_ENV = "env-personal";
const TEAM_ENV = "env-team";
const TILE = "sandbox-card-tile";
const SURFACE = composerSurfaceKey("window-test");
const CARD_HOST: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: "host-first",
  label: "Host",
  kind: "remote",
  websocketUrl: "wss://relay.example.test/attach",
  version: "1.0.0",
  transportDialability: "dialable",
  publicKey: "key-a",
  owner: null,
  relayFuseGrace: false,
  sandbox: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
};
const boundary = vi.hoisted(() => ({
  binding: { current: null as FakeSandboxBinding | null },
  directory: { current: null as RemoteHostDirectoryEntry | null },
  streams: [] as ResourcesStreamClientOptions[],
}));

vi.mock(
  "@traycer-clients/shared/host-transport/resources-stream-client",
  () => ({
    ResourcesStreamClient: class {
      constructor(options: ResourcesStreamClientOptions) {
        boundary.streams.push(options);
      }
      setDemand(): void {}
      close(): void {}
    },
  }),
);

const epic = vi.hoisted(() => ({
  chats: [] as {
    id: string;
    title: string;
    hostId: string;
    archivedAt: number | null;
    createdAt: number;
  }[],
  working: new Set<string>(),
  openTile: vi.fn(),
}));
vi.mock("@/providers/use-open-epic-handle", () => {
  const byId = <T extends { id: string }>(rows: readonly T[]) =>
    Object.fromEntries(rows.map((item) => [item.id, item]));
  const stateOf = (chats: typeof epic.chats) => ({
    chats: { allIds: chats.map((chat) => chat.id), byId: byId(chats) },
    tree: { nodeById: byId(chats) },
  });
  // One state per list of chats, as the store keeps a slice that has not moved.
  let from = epic.chats;
  let state = stateOf(from);
  const handle = {
    epicId: "epic-card",
    store: {
      subscribe: () => () => undefined,
      getState: () => {
        if (from !== epic.chats) {
          from = epic.chats;
          state = stateOf(from);
        }
        return state;
      },
    },
  };
  return { useMaybeOpenEpicHandle: () => handle };
});
vi.mock("@/stores/agent-activity-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/agent-activity-store")>()),
  useEpicAgentActivity: () => ({ turn: epic.working, working: epic.working }),
}));
vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: (input: { nodeId: string; name: string }) => () => ({
    node: { id: input.nodeId, name: input.name },
    chatOwnerUserId: null,
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: epic.openTile }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => boundary.binding.current,
  useAuthService: () => boundary.binding.current?.auth,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-composer",
  useDerivedEffectiveHostId: () => "host-composer",
}));
// No computer answers: the Stop confirmation lists no running sessions.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === "host-first" ? boundary.directory.current : null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
// The running sessions the Stop confirmation names come from the app's whole
// focus model, which this card does not feed.
vi.mock("@/hooks/home-focus/use-focus-model", async () => {
  const { EMPTY_FOCUS_MODEL } =
    await import("@/lib/home-focus/build-focus-model");
  return { useFocusModel: () => EMPTY_FOCUS_MODEL };
});
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => SURFACE,
}));
vi.mock("@/providers/use-runner-host", () => {
  const runner = {
    signInUrl: "https://example.test",
    refreshHostFleet: () => Promise.resolve(),
  };
  return { useRunnerHost: () => runner, useRunnerHostOrNull: () => runner };
});

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: PERSONAL_ENV,
  ownerKind: "user",
  ownerId: "u1",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 0,
  providerHandle: null,
};

let savedItems: EnvironmentConfigurationItem[] = [];
const itemReads = vi.fn();
let queryClient: QueryClient;
let auth: FakeSandboxBinding["auth"];

beforeEach(() => {
  epic.chats = [];
  epic.working.clear();
  epic.openTile.mockReset();
  dropLibraryStylesheets();
  // Only the date: elapsed times are exact, and Testing Library's waits run.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const binding = createFakeSandboxBinding();
  boundary.binding.current = binding;
  boundary.directory.current = CARD_HOST;
  boundary.streams.length = 0;
  auth = binding.auth;
  savedItems = [];
  itemReads.mockReset();
  Object.assign(auth, {
    // A person on no team, so a row with no creator is Personal's.
    fetchAuthenticatedUser: () =>
      Promise.resolve(createAuthenticatedUserFixture(undefined)),
    getSandboxCost: () => Promise.resolve(refusal(404, "sandbox_not_found")),
    getSandboxCosts: () => Promise.resolve(refusal(404, "sandbox_not_found")),
    listEnvironments: () =>
      Promise.resolve({ kind: "ok", list: { environments: [PERSONAL] } }),
    environmentCloud: () => ({
      authnBaseUrl: "http://localhost:5005",
      bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
      transport: createFakeEnvironmentCloudTransport({
        environments: () => [PERSONAL],
        onRequest: (request) => {
          if (!new URL(request.url).pathname.endsWith("/items")) return null;
          itemReads();
          return jsonEnvironmentAnswer({ items: savedItems });
        },
      }),
      onOriginSignIn: () => true,
    }),
  });
  useSandboxUsageNavigation.setState({ request: null });
  clearSandboxPageRequest();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  resetSandboxesPage();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [] });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  useGuestResourceReadings.setState({
    byHost: new Map(),
    publishers: new Map(),
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
});

afterEach(() => {
  cleanup();
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useToolOpenStore.getState().reset(TILE);
  useGuestResourceReadings.setState({
    byHost: new Map(),
    publishers: new Map(),
  });
  queryClient.clear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.useRealTimers();
});

function stamp(sandboxId: string): ToolCallSandboxCreated {
  return {
    sandboxId,
    hostId: `host-${sandboxId}`,
    name: `stamped-${sandboxId}`,
    os: "linux",
    cpus: 4,
    memoryMb: 8192,
  };
}

function row(
  sandboxId: string,
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return sandboxSummaryFixture({
    id: sandboxId,
    hostId: `host-${sandboxId}`,
    displayName: sandboxId,
    environmentId: PERSONAL_ENV,
    ...overrides,
  });
}

function serveList(sandboxes: SandboxSummary[]): void {
  auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({ kind: "ok", response: { sandboxes } }),
  );
}

/**
 * Mounts the card, then lets the list answer without the sandbox. The cached
 * read predates the card, so the answer that counts is the one sent after it.
 */
async function mountOmitted(sandboxId: string): Promise<void> {
  await queryClient.fetchQuery(sandboxListQueryOptions(auth, "u1", true));
  vi.setSystemTime(NOW + 10_000);
  const reread = Promise.withResolvers<SandboxListFetchResult>();
  auth.listSandboxes.mockImplementation(() => reread.promise);
  mount(<CreateCallRegion sandboxId={sandboxId} />);
  await waitFor(() => expect(auth.listSandboxes).toHaveBeenCalledTimes(2));
  await act(async () => {
    reread.resolve({ kind: "ok", response: { sandboxes: [] } });
    await reread.promise;
  });
}

function endQueryState(sandboxId: string) {
  return queryClient.getQueryState(sandboxQueryKeys.end(auth, "u1", sandboxId));
}

/** The card for sandboxes created one after another, as the transcript mounts it. */
function card(sandboxIds: readonly string[]): ReactNode {
  return (
    <SandboxGroupSegment
      segments={sandboxIds.map((sandboxId) => ({
        ...sendTool(`block-${sandboxId}`, ""),
        agentMessageSend: null,
        startedAt: NOW - 42_000,
        sandbox: stamp(sandboxId),
      }))}
    />
  );
}

/** One created sandbox's card, in a region named by the sandbox. */
function CreateCallRegion(props: { readonly sandboxId: string }): ReactNode {
  return (
    <section aria-label={props.sandboxId}>{card([props.sandboxId])}</section>
  );
}

/** A listed sandbox as its line of the Sandboxes panel, in a region of its name. */
function PanelRowRegion(props: { readonly sandboxId: string }): ReactNode {
  const summary = useSandboxList().data?.sandboxes.find(
    (sandbox) => sandbox.id === props.sandboxId,
  );
  return (
    <section aria-label={props.sandboxId}>
      {summary === undefined ? null : (
        <LiveSandboxStatusRow
          summary={summary}
          readOnly={false}
          className={undefined}
          testId={undefined}
        />
      )}
    </section>
  );
}

function cardStreamClient(
  instanceId: string,
): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    instanceId,
    subscribe: () => {
      throw new Error("card must not subscribe");
    },
    subscribeWithParamsProvider: () => {
      throw new Error("card must not subscribe");
    },
    close: () => undefined,
    isClosed: () => false,
    isReady: () => false,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
  };
}

function CardRuntimeHarness(): ReactNode {
  const [mode, setMode] = useState<
    | "match"
    | "other-client"
    | "other-host"
    | "absent"
    | "rotated-key"
    | "rotated-attach"
  >("match");
  const [matching] = useState(() => cardStreamClient("instance-first"));
  const [other] = useState(() => cardStreamClient("instance-replacement"));
  const change = (next: typeof mode) => {
    if (next === "rotated-key")
      boundary.directory.current = { ...CARD_HOST, publicKey: "key-b" };
    else if (next === "rotated-attach")
      boundary.directory.current = {
        ...CARD_HOST,
        websocketUrl: "wss://other.example.test/attach",
      };
    else boundary.directory.current = CARD_HOST;
    setMode(next);
  };
  const binding =
    mode === "absent"
      ? null
      : {
          hostId: mode === "other-host" ? "host-other" : "host-first",
          wsStreamClient: mode === "other-client" ? other : matching,
          retain: null,
        };
  return (
    <>
      <button type="button" onClick={() => change("other-client")}>
        Replace stream
      </button>
      <button type="button" onClick={() => change("other-host")}>
        Change host
      </button>
      <button type="button" onClick={() => change("absent")}>
        Remove stream
      </button>
      <button type="button" onClick={() => change("rotated-key")}>
        Rotate key
      </button>
      <button type="button" onClick={() => change("rotated-attach")}>
        Change attach
      </button>
      <button type="button" onClick={() => change("match")}>
        Restore stream
      </button>
      <StreamRuntimeContext value={binding}>
        <PanelRowRegion sandboxId="first" />
      </StreamRuntimeContext>
      <PanelRowRegion sandboxId="second" />
    </>
  );
}

function chatTile(children: ReactNode): ReactNode {
  return (
    <ChatExpansionTestProviders tileInstanceId={TILE}>
      {children}
    </ChatExpansionTestProviders>
  );
}

/** Mounts the lines and opens each, as a press does. */
function mount(children: ReactNode): void {
  mountClosed(children);
  for (const line of screen.queryAllByRole("button", { name: GROUP_LINE })) {
    // Two lines of one group open together.
    if (line.getAttribute("aria-expanded") === "false") fireEvent.click(line);
  }
}

const GROUP_LINE = /^\d+ sandbox/;

function mountClosed(children: ReactNode): void {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>
        {chatTile(children)}
      </RouterContextProvider>
    </QueryClientProvider>,
  );
}

function region(sandboxId: string) {
  return within(screen.getByRole("region", { name: sandboxId }));
}

function statesOf(sandboxId: string): (string | null)[] {
  return region(sandboxId)
    .queryAllByTestId("sandbox-status-row-state")
    .map((pill) => pill.textContent);
}

function elapsedOf(sandboxId: string): string | null {
  return (
    region(sandboxId).queryByTestId("sandbox-status-row-timer")?.textContent ??
    null
  );
}

function tagsOf(sandboxId: string): string[] {
  return region(sandboxId)
    .getByTestId("sandbox-status-row-details")
    .textContent.split(" · ");
}

/** Presses a card button and answers its confirmation, where it asks one. */
async function confirmOnCard(
  verb: "suspend" | "stop" | "resume" | "start" | "destroy",
  sandboxId: string,
): Promise<void> {
  const label = {
    suspend: "Suspend",
    stop: "Stop",
    resume: "Resume",
    start: "Start",
    destroy: "Destroy",
  }[verb];
  await userEvent.click(
    await region(sandboxId).findByRole("button", {
      name: `Actions for ${sandboxId}`,
    }),
  );
  await userEvent.click(await screen.findByRole("menuitem", { name: label }));
  // A wake acts at once, as Settings' does.
  if (verb === "resume" || verb === "start") return;
  await answerConfirmation(label, sandboxId);
}

/** Confirms the open question, typing the name where it asks for it. */
async function answerConfirmation(
  label: string,
  sandboxId: string,
): Promise<void> {
  const dialog = await screen.findByRole("dialog", {
    name: `${label} ${sandboxId}?`,
  });
  if (label === "Destroy") {
    await userEvent.type(within(dialog).getByRole("textbox"), sandboxId);
  }
  await userEvent.click(within(dialog).getByRole("button", { name: label }));
  // The closing confirmation hides the cards from role queries until it goes.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

/** The rows an open line has once all its sandboxes were destroyed. */
async function destroyedLinesOf(label: string): Promise<(string | null)[]> {
  await region(label).findByRole("button", { name: /Destroyed$/ });
  return region(label)
    .getAllByRole("listitem")
    .map((line) => line.textContent);
}

/** A group's line, as it reads. */
function lineOf(label: string): string | null {
  return region(label).getByRole("button", { name: GROUP_LINE }).textContent;
}

function buttonsOf(sandboxId: string): (string | null)[] {
  return region(sandboxId)
    .queryAllByRole("button", { name: /^(?!\d+ sandbox)/ })
    .map((button) => button.getAttribute("aria-label"));
}

describe("the sandbox card", () => {
  it("shows each stamped sandbox's live state and elapsed time from the list", async () => {
    serveList([
      row("sbx-awake", {
        state: "awake",
        lastTransitionAt: NOW - 5 * 60_000,
      }),
      row("sbx-suspended", { state: "suspended" }),
      row("sbx-creating", { state: "creating" }),
      row("sbx-failed", { state: "failed" }),
    ]);
    mount(
      <>
        <CreateCallRegion sandboxId="sbx-awake" />
        <CreateCallRegion sandboxId="sbx-suspended" />
        <CreateCallRegion sandboxId="sbx-creating" />
        <CreateCallRegion sandboxId="sbx-failed" />
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-suspended" });

    expect(
      ["sbx-awake", "sbx-suspended", "sbx-creating", "sbx-failed"].map(
        (id) => ({ id, states: statesOf(id), elapsed: elapsedOf(id) }),
      ),
    ).toEqual([
      { id: "sbx-awake", states: ["Awake"], elapsed: "5 min" },
      { id: "sbx-suspended", states: ["Suspended"], elapsed: null },
      { id: "sbx-creating", states: ["Creating"], elapsed: "42s" },
      { id: "sbx-failed", states: ["Failed"], elapsed: null },
    ]);
  });

  it("offers lifecycle actions in a separate menu without activating usage", async () => {
    const sandboxId = "sbx-awake";
    serveList([row(sandboxId, { state: "awake" })]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    const select = await region(sandboxId).findByRole("button", {
      name: `View usage for ${sandboxId}`,
    });
    const actions = region(sandboxId).getByRole("button", {
      name: `Actions for ${sandboxId}`,
    });
    expect(select.contains(actions)).toBe(false);
    expect(actions.contains(select)).toBe(false);
    await userEvent.click(actions);
    expect(screen.getByRole("menuitem", { name: "Suspend" })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Destroy" })).toBeDefined();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));
    expect(
      await screen.findByRole("dialog", { name: `Suspend ${sandboxId}?` }),
    ).toBeDefined();
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("offers only the lifecycle actions allowed by each sandbox state", async () => {
    const cases: ReadonlyArray<{
      readonly id: string;
      readonly overrides: Partial<SandboxSummary>;
      readonly offered: ReadonlyArray<string>;
    }> = [
      {
        id: "sbx-awake",
        overrides: { state: "awake" },
        offered: ["Open", "Suspend", "Destroy"],
      },
      {
        id: "sbx-burst",
        overrides: { state: "awake", burst: true },
        offered: ["Open", "Suspend", "Destroy"],
      },
      {
        id: "sbx-unconfigured",
        overrides: { state: "awake", guestConfigured: false },
        offered: ["Open", "Stop", "Destroy"],
      },
      {
        id: "sbx-burst-unconfigured",
        overrides: { state: "awake", burst: true, guestConfigured: false },
        offered: ["Open", "Stop", "Destroy"],
      },
      {
        id: "sbx-frozen",
        overrides: { state: "awake", frozen: true },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-suspended",
        overrides: { state: "suspended" },
        offered: ["Open", "Resume", "Destroy"],
      },
      {
        id: "sbx-burst-suspended",
        overrides: { state: "suspended", burst: true },
        offered: ["Open", "Resume", "Destroy"],
      },
      {
        id: "sbx-stopped",
        overrides: { state: "stopped" },
        offered: ["Open", "Start", "Destroy"],
      },
      {
        id: "sbx-frozen-suspended",
        overrides: { state: "suspended", frozen: true },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-suspending",
        overrides: { state: "suspending" },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-stopping",
        overrides: { state: "stopping" },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-destroying",
        overrides: { state: "destroying" },
        offered: ["Open"],
      },
      {
        id: "sbx-creating",
        overrides: { state: "creating" },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-failed",
        overrides: { state: "failed" },
        offered: ["Open", "Destroy"],
      },
      {
        id: "sbx-automation",
        overrides: { state: "awake", kind: "automation" },
        offered: ["Open"],
      },
    ];
    serveList(cases.map(({ id, overrides }) => row(id, overrides)));
    mount(
      <>
        {cases.map(({ id }) => (
          <CreateCallRegion key={id} sandboxId={id} />
        ))}
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-awake" });
    for (const { id, offered } of cases) {
      const expected = offered.filter((label) => label !== "Open");
      const trigger = region(id).queryByRole("button", {
        name: `Actions for ${id}`,
      });
      if (expected.length === 0) {
        expect(trigger).toBeNull();
        continue;
      }
      expect(trigger).not.toBeNull();
      if (trigger === null) throw new Error(`Missing actions for ${id}`);
      await userEvent.click(trigger);
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(expected);
      await userEvent.keyboard("{Escape}");
    }
  });

  it("opens usage for the card's epic and sandbox with keyboard activation", async () => {
    serveList([row("sbx-keyboard", { state: "awake" })]);
    mount(<CreateCallRegion sandboxId="sbx-keyboard" />);
    const user = userEvent.setup();
    const select = await region("sbx-keyboard").findByRole("button", {
      name: "View usage for sbx-keyboard",
    });
    select.focus();
    await user.keyboard("{Enter}");
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-card",
      sandboxId: "sbx-keyboard",
      name: "sbx-keyboard",
      origin: "card",
      viewerId: "u1",
    });
    act(() => useSandboxUsageNavigation.setState({ request: null }));
    await user.keyboard(" ");
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-card",
      sandboxId: "sbx-keyboard",
      name: "sbx-keyboard",
      origin: "card",
      viewerId: "u1",
    });
  });

  it("does not show cached card cost after sign-out disables sandbox reads", async () => {
    Object.assign(auth, {
      getSandboxCosts: () =>
        Promise.resolve({
          kind: "ok",
          costs: {
            sandboxes: [
              sandboxCostFixture({
                sandboxId: "sbx-cost",
                todayMillicredits: 1250,
              }),
            ],
            awakeBurnMillicreditsPerHour: 0,
            todayYoursMillicredits: 0,
            todayByEnvironment: [],
          },
        }),
    });
    serveList([row("sbx-cost", { state: "awake" })]);
    mount(<CreateCallRegion sandboxId="sbx-cost" />);
    await region("sbx-cost").findByText("$1.25");
    act(() =>
      useAuthStore.setState({ status: "signed-out", contextMetadata: null }),
    );
    expect(region("sbx-cost").queryByText("$1.25")).toBeNull();
  });

  it("names a listed sandbox by the list's name and an unlisted one by the stamp's", async () => {
    serveList([row("sbx-renamed", { displayName: "renamed-box" })]);
    mount(
      <>
        <CreateCallRegion sandboxId="sbx-renamed" />
        <CreateCallRegion sandboxId="sbx-unlisted" />
      </>,
    );

    expect(await region("sbx-renamed").findByText("renamed-box")).toBeDefined();
    expect(region("sbx-renamed").queryByText("stamped-sbx-renamed")).toBeNull();
    expect(
      region("sbx-unlisted").getByText("stamped-sbx-unlisted"),
    ).toBeDefined();
  });

  it("says Destroyed, and what ended it, from the row itself once the list no longer holds it", async () => {
    const sandboxId = "sbx-row-ended";
    auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: row(sandboxId, {
        state: "destroyed",
        idleMinutes: 45,
        operation: sandboxOperationFixture({
          state: "destroyed",
          cause: "burst-idle",
          outcomeCause: "burst-idle",
          actor: null,
        }),
      }),
    });
    await mountOmitted(sandboxId);

    expect(await destroyedLinesOf(sandboxId)).toEqual([
      `stamped-${sandboxId}After 45 idle minutes`,
    ]);
    expect(auth.getSandbox).toHaveBeenCalledTimes(1);
    expect(auth.getSandbox).toHaveBeenCalledWith(sandboxId);

    // The file's client keeps every query fresh. Drop that before the remount
    // so only the destroyed read's own infinite stale time can hold this at one.
    cleanup();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 0 },
    });
    mount(<CreateCallRegion sandboxId={sandboxId} />);

    expect(await region(sandboxId).findByText("Destroyed")).toBeDefined();
    await waitFor(() =>
      expect(endQueryState(sandboxId)?.fetchStatus).toBe("idle"),
    );
    expect(await destroyedLinesOf(sandboxId)).toEqual([
      `stamped-${sandboxId}After 45 idle minutes`,
    ]);
    expect(auth.getSandbox).toHaveBeenCalledTimes(1);
  });

  it("claims nothing when the row is not the viewer's to read", async () => {
    const sandboxId = "sbx-omitted";
    auth.getSandbox.mockResolvedValue(refusal(404, "sandbox_not_found"));
    await mountOmitted(sandboxId);

    await waitFor(() => {
      const state = endQueryState(sandboxId);
      expect(state?.status).toBe("success");
      expect(state?.data).toBeNull();
    });

    expect(region(sandboxId).getByText(`stamped-${sandboxId}`)).toBeDefined();
    expect(
      region(sandboxId).getByTestId("sandbox-group-shape").textContent,
    ).toBe("Linux · 4 vCPU · 8 GB");
    expect(statesOf(sandboxId)).toEqual([]);
    expect(region(sandboxId).queryByText("Destroyed")).toBeNull();
    expect(buttonsOf(sandboxId)).toEqual([
      `View usage for stamped-${sandboxId}`,
    ]);
  });

  it("claims nothing when the read of the row fails", async () => {
    const sandboxId = "sbx-read-failed";
    auth.getSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "the read failed",
    });
    await mountOmitted(sandboxId);

    await waitFor(() => expect(endQueryState(sandboxId)?.status).toBe("error"));
    // This client sets retry: false, so the failed read is one call.
    expect(auth.getSandbox).toHaveBeenCalledTimes(1);
    expect(region(sandboxId).getByText(`stamped-${sandboxId}`)).toBeDefined();
    expect(
      region(sandboxId).getByTestId("sandbox-group-shape").textContent,
    ).toBe("Linux · 4 vCPU · 8 GB");
    expect(statesOf(sandboxId)).toEqual([]);
    expect(region(sandboxId).queryByText("Destroyed")).toBeNull();
    expect(buttonsOf(sandboxId)).toEqual([
      `View usage for stamped-${sandboxId}`,
    ]);
  });

  it("does not ask for the row while the list holds it", async () => {
    const sandboxId = "sbx-listed-awake";
    serveList([row(sandboxId, { state: "awake" })]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);

    await waitFor(() => expect(statesOf(sandboxId)).toEqual(["Awake"]));
    expect(auth.getSandbox).not.toHaveBeenCalled();
  });

  it("says Destroyed from the app's record once a later list omits a sandbox a member was destroying", async () => {
    // The list query records the destroy off the row's operation. The card
    // reads that record; this test never writes the ended store itself.
    // The actor is the signed-in user, so the cause pill is "By you".
    const sandboxId = "sbx-member-destroy";
    serveList([
      row(sandboxId, {
        state: "destroying",
        operation: sandboxOperationFixture({
          state: "destroying",
          cause: "verb",
          actor: { userId: "u1", displayName: "Ada" },
          at: NOW,
        }),
      }),
    ]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    await waitFor(() => expect(statesOf(sandboxId)).toEqual(["Destroying"]));

    serveList([]);
    await act(() => queryClient.refetchQueries());

    expect(await region(sandboxId).findByText("Destroyed")).toBeDefined();
    expect(await destroyedLinesOf(sandboxId)).toEqual([
      `stamped-${sandboxId}By you`,
    ]);
    expect(auth.getSandbox).not.toHaveBeenCalled();
  });

  it("closes the Suspend confirmation, and sends no suspend, when the sandbox leaves Awake while it is open", async () => {
    const sandboxId = "sbx-leave-awake";
    serveList([row(sandboxId, { state: "awake" })]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);

    await userEvent.click(
      await screen.findByRole("button", { name: `Actions for ${sandboxId}` }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Suspend" }),
    );
    expect(
      screen.getByRole("dialog", { name: `Suspend ${sandboxId}?` }),
    ).toBeDefined();

    serveList([row(sandboxId, { state: "suspended" })]);
    await act(() => queryClient.refetchQueries());
    // The open dialog hides the card, so the list's move is the dialog going.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: `Suspend ${sandboxId}?` }),
      ).toBeNull(),
    );

    expect(statesOf(sandboxId)).toEqual(["Suspended"]);
    expect(
      region(sandboxId).getByRole("button", {
        name: `View usage for ${sandboxId}`,
      }),
    ).toBeDefined();
    expect(
      region(sandboxId).queryByRole("button", {
        name: `Suspend ${sandboxId}`,
      }),
    ).toBeNull();
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  // The moving state's pill carries the progress, as Settings' row does: a
  // wake leaves the card exactly as a Suspend does once the list moves.
  it.each([
    {
      verb: "suspend",
      from: "awake",
      moving: "suspending",
      pill: "Suspending",
      hasActions: true,
    },
    {
      verb: "resume",
      from: "suspended",
      moving: "resuming",
      pill: "Resuming",
      hasActions: false,
    },
    {
      verb: "start",
      from: "stopped",
      moving: "starting",
      pill: "Starting",
      hasActions: false,
    },
  ] as const)(
    "takes $verb off the card once the list reports $moving, its request still in flight",
    async ({ verb, from, moving, pill, hasActions }) => {
      const sandboxId = "sbx-moving";
      serveList([row(sandboxId, { state: from })]);
      auth.runSandboxVerb.mockImplementation(
        () => new Promise(() => undefined),
      );
      mount(<CreateCallRegion sandboxId={sandboxId} />);
      await confirmOnCard(verb, sandboxId);

      serveList([row(sandboxId, { state: moving })]);
      await act(() => queryClient.refetchQueries());

      await waitFor(() => expect(statesOf(sandboxId)).toEqual([pill]));
      expect(buttonsOf(sandboxId)).toEqual(
        hasActions
          ? [`View usage for ${sandboxId}`, `Actions for ${sandboxId}`]
          : [`View usage for ${sandboxId}`],
      );
      expect(auth.runSandboxVerb.mock.calls.map(([, sent]) => sent)).toEqual([
        verb,
      ]);
    },
  );

  it("shows the stamped name and size and claims no state while the list has not answered", async () => {
    auth.listSandboxes.mockImplementation(() => new Promise(() => undefined));

    mount(<CreateCallRegion sandboxId="sbx-unanswered" />);

    await waitFor(() => expect(auth.listSandboxes).toHaveBeenCalled());
    expect(
      region("sbx-unanswered").getByText("stamped-sbx-unanswered"),
    ).toBeDefined();
    expect(
      region("sbx-unanswered").getByTestId("sandbox-group-shape").textContent,
    ).toBe("Linux · 4 vCPU · 8 GB");
    expect(statesOf("sbx-unanswered")).toEqual([]);
    await userEvent.click(
      region("sbx-unanswered").getByRole("button", {
        name: "View usage for stamped-sbx-unanswered",
      }),
    );
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-card",
      sandboxId: "sbx-unanswered",
      name: "stamped-sbx-unanswered",
      origin: "card",
      viewerId: "u1",
    });
  });

  it("says Status unavailable and keeps usage accessible for a row retained through a failed refresh", async () => {
    serveList([row("sbx-stale", { displayName: "kept-name" })]);
    mount(<CreateCallRegion sandboxId="sbx-stale" />);
    await screen.findByRole("button", { name: "View usage for kept-name" });
    auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "network-error", detail: "offline" }),
    );

    await act(() => queryClient.refetchQueries());

    await waitFor(() =>
      expect(statesOf("sbx-stale")).toEqual(["Status unavailable"]),
    );
    expect(region("sbx-stale").getByText("kept-name")).toBeDefined();
    expect(buttonsOf("sbx-stale")).toEqual(["View usage for kept-name"]);
    await userEvent.click(
      region("sbx-stale").getByRole("button", {
        name: "View usage for kept-name",
      }),
    );
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-card",
      sandboxId: "sbx-stale",
      name: "kept-name",
      origin: "card",
      viewerId: "u1",
    });
  });

  it.each([
    { label: "Suspend", verb: "suspend", overrides: { burst: true } },
    { label: "Stop", verb: "stop", overrides: { guestConfigured: false } },
  ] as const)(
    "sends $verb only after the $label confirmation is accepted",
    async ({ label, verb, overrides }) => {
      serveList([row("sbx-rest", overrides)]);
      mount(<CreateCallRegion sandboxId="sbx-rest" />);

      await userEvent.click(
        await screen.findByRole("button", { name: "Actions for sbx-rest" }),
      );
      expect(auth.runSandboxVerb).not.toHaveBeenCalled();
      await userEvent.click(
        await screen.findByRole("menuitem", { name: label }),
      );
      const confirmation = await screen.findByRole("dialog", {
        name: `${label} sbx-rest?`,
      });
      expect(auth.runSandboxVerb).not.toHaveBeenCalled();
      await userEvent.click(
        within(confirmation).getByRole("button", { name: label }),
      );

      await waitFor(() =>
        expect(auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
          "sbx-rest",
          verb,
          { gesture: null, answerOnceRecorded: true },
          expect.any(Number),
        ),
      );
    },
  );

  it("destroys the sandbox only after its name is typed into the Destroy confirmation", async () => {
    serveList([row("sbx-destroy", {})]);
    mount(<CreateCallRegion sandboxId="sbx-destroy" />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for sbx-destroy" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Destroy" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Destroy sbx-destroy?",
    });
    const confirm = within(dialog).getByRole("button", { name: "Destroy" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await userEvent.type(within(dialog).getByRole("textbox"), "sbx-destroy");
    await userEvent.click(confirm);

    await waitFor(() =>
      expect(auth.destroySandbox).toHaveBeenCalledExactlyOnceWith(
        "sbx-destroy",
        false,
        true,
      ),
    );
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("destroys a sandbox still being created once its name is typed", async () => {
    serveList([row("sbx-making", { state: "creating" })]);
    mount(<CreateCallRegion sandboxId="sbx-making" />);

    await confirmOnCard("destroy", "sbx-making");

    expect(auth.destroySandbox).toHaveBeenCalledExactlyOnceWith(
      "sbx-making",
      false,
      true,
    );
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("disables lifecycle actions while a request is in flight", async () => {
    const sandboxId = "sbx-in-flight";
    serveList([row(sandboxId, { state: "awake" })]);
    auth.runSandboxVerb.mockImplementation(() => new Promise(() => undefined));
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    const actions = await region(sandboxId).findByRole("button", {
      name: `Actions for ${sandboxId}`,
    });
    expect(actions.getAttribute("aria-busy")).toBe("false");
    await confirmOnCard("suspend", sandboxId);
    expect(actions.hasAttribute("disabled")).toBe(true);
    expect(actions.getAttribute("aria-busy")).toBe("true");
    expect(
      region(sandboxId)
        .getByRole("button", { name: `View usage for ${sandboxId}` })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("lets a viewer surface open information and withholds every verb", async () => {
    const viewer = ["awake", "suspended", "stopped"] as const;
    serveList([
      ...viewer.map((state) => row(`sbx-viewer-${state}`, { state })),
      row("sbx-writable", {}),
    ]);
    mount(
      <>
        <ChatViewerContext value>
          {viewer.map((state) => (
            <CreateCallRegion key={state} sandboxId={`sbx-viewer-${state}`} />
          ))}
        </ChatViewerContext>
        <CreateCallRegion sandboxId="sbx-writable" />
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-writable" });

    expect(statesOf("sbx-viewer-awake")).toEqual(["Awake"]);
    expect(viewer.map((state) => buttonsOf(`sbx-viewer-${state}`))).toEqual(
      viewer.map((state) => [`View usage for sbx-viewer-${state}`]),
    );
  });

  it.each([
    { verb: "suspend", overrides: {} },
    { verb: "stop", overrides: { guestConfigured: false } },
    { verb: "resume", overrides: { state: "suspended" } },
    { verb: "start", overrides: { state: "stopped" } },
    { verb: "destroy", overrides: {} },
  ] as const)(
    "shows a failed $verb, with its Retry and Details, on no card that only shows",
    async ({ verb, overrides }) => {
      const sandboxId = "sbx-verb-failed";
      serveList([row(sandboxId, overrides)]);
      const offline = { kind: "network-error", detail: "offline" } as const;
      auth.runSandboxVerb.mockResolvedValue(offline);
      auth.destroySandbox.mockResolvedValue(offline);
      mount(
        <>
          <CreateCallRegion sandboxId={sandboxId} />
          <ChatViewerContext value>
            <section aria-label="viewer">{card([sandboxId])}</section>
          </ChatViewerContext>
        </>,
      );

      await confirmOnCard(verb, sandboxId);

      const failure = await region(sandboxId).findByRole("alert");
      expect(failure.textContent).toContain(
        sandboxVerbFailureLine(verb, sandboxId),
      );
      expect(
        within(failure).getByRole("button", { name: "Retry" }),
      ).toBeDefined();
      await userEvent.click(
        within(failure).getByRole("button", { name: "Details" }),
      );
      expect(useSandboxPageRequestStore.getState().request).toEqual({
        sandboxId,
        created: null,
        returnTo: null,
      });
      expect(buttonsOf("viewer")).toEqual([`View usage for ${sandboxId}`]);
      expect(region("viewer").queryByRole("alert")).toBeNull();
    },
  );

  it.each([
    { verb: "suspend", state: "awake" },
    { verb: "resume", state: "suspended" },
  ] as const)("retries a failed $verb as a $verb", async ({ verb, state }) => {
    const sandboxId = "sbx-retry";
    serveList([row(sandboxId, { state })]);
    const offline = { kind: "network-error", detail: "offline" } as const;
    auth.runSandboxVerb.mockResolvedValueOnce(offline);
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    await confirmOnCard(verb, sandboxId);

    await userEvent.click(
      await region(sandboxId).findByRole("button", { name: "Retry" }),
    );

    await waitFor(() =>
      expect(region(sandboxId).queryByRole("alert")).toBeNull(),
    );
    expect(auth.runSandboxVerb.mock.calls.map(([, sent]) => sent)).toEqual([
      verb,
      verb,
    ]);
    expect(auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("asks before a failed destroy is tried again, and sends one once confirmed", async () => {
    const sandboxId = "sbx-retry";
    serveList([row(sandboxId, {})]);
    auth.destroySandbox.mockResolvedValueOnce({
      kind: "network-error",
      detail: "offline",
    });
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    await confirmOnCard("destroy", sandboxId);
    const retry = await region(sandboxId).findByRole("button", {
      name: "Retry",
    });
    auth.destroySandbox.mockClear();

    await userEvent.click(retry);
    await screen.findByRole("dialog", { name: `Destroy ${sandboxId}?` });
    expect(auth.destroySandbox).not.toHaveBeenCalled();

    await answerConfirmation("Destroy", sandboxId);
    await waitFor(() =>
      expect(region(sandboxId).queryByRole("alert")).toBeNull(),
    );
    expect(auth.destroySandbox).toHaveBeenCalledExactlyOnceWith(
      sandboxId,
      false,
      true,
    );
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("says a guarded Destroy skipped a sandbox that woke, on no card that only shows", async () => {
    const sandboxId = "sbx-destroy-skipped";
    const sandbox = row(sandboxId, { state: "awake" });
    serveList([sandbox]);
    mount(
      <>
        <CreateCallRegion sandboxId={sandboxId} />
        <ChatViewerContext value>
          <section aria-label="viewer">{card([sandboxId])}</section>
        </ChatViewerContext>
      </>,
    );
    await region(sandboxId).findByRole("button", {
      name: `View usage for ${sandboxId}`,
    });
    // The guarded destroy Settings sends for a sandbox it saw resting.
    const { result } = renderHook(() => useSandboxDestroy(sandbox), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    act(() => result.current.mutate({ startedBy: "u1", guard: "idle" }));

    expect((await region(sandboxId).findByRole("status")).textContent).toBe(
      `Skipped ${sandboxId} · no longer idle, left as it is`,
    );
    expect(region("viewer").queryByRole("status")).toBeNull();
    expect(auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("marks an out-of-credits sandbox beside its state and offers details", async () => {
    serveList([
      row("sbx-frozen", { state: "suspended", frozen: true }),
      row("sbx-funded", { state: "suspended" }),
    ]);
    mount(
      <>
        <CreateCallRegion sandboxId="sbx-frozen" />
        <CreateCallRegion sandboxId="sbx-funded" />
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-funded" });

    expect(statesOf("sbx-frozen")).toEqual(["Suspended", "Out of credits"]);
    // Personal's: Settings offers Add credits there, not Resume.
    await userEvent.click(
      region("sbx-frozen").getByRole("button", {
        name: "Actions for sbx-frozen",
      }),
    );
    expect(screen.queryByRole("menuitem", { name: "Resume" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Destroy" })).toBeDefined();
  });

  it.each([
    { role: "admin", offered: ["Open", "Destroy"] },
    { role: "editor", offered: ["Open", "Resume", "Destroy"] },
  ] as const)(
    "offers Resume on a team's out-of-credits sandbox as Settings does to its $role",
    async ({ role, offered }) => {
      const sandboxId = "sbx-team-frozen";
      // The person's role in the team's environment, as the list answers it.
      serveEnvironmentList(auth, {
        answer: { kind: "ready", role },
        environmentId: TEAM_ENV,
        team: { id: "team-1", slug: "acme" },
        onRead: null,
      });
      onTestFinished(() => useAuthStore.setState({ shareableTeams: [] }));
      Object.assign(auth, {
        fetchAuthenticatedUser: () =>
          Promise.resolve(
            createAuthenticatedUserFixture({
              teamSubscriptions: [teamSubscription(100)],
            }),
          ),
      });
      auth.getTeamEnvironment.mockResolvedValue({
        kind: "ok",
        environmentId: TEAM_ENV,
      });
      serveList([
        row(sandboxId, {
          state: "suspended",
          frozen: true,
          environmentId: TEAM_ENV,
        }),
      ]);
      mount(<CreateCallRegion sandboxId={sandboxId} />);
      await screen.findByRole("button", {
        name: `View usage for ${sandboxId}`,
      });

      await userEvent.click(
        region(sandboxId).getByRole("button", {
          name: `Actions for ${sandboxId}`,
        }),
      );
      expect(screen.queryByRole("menuitem", { name: "Resume" }) !== null).toBe(
        offered.some((label) => label === "Resume"),
      );
      expect(screen.getByRole("menuitem", { name: "Destroy" })).toBeDefined();
    },
  );
});

describe("a sandbox's line of the Sandboxes panel", () => {
  it("labels cold configured and growing capacity without presenting it as measured usage", async () => {
    serveList([
      row("fixed", { state: "awake", cpus: 4, memoryMb: 8192 }),
      row("growing", {
        state: "awake",
        cpus: 2,
        memoryMb: 4096,
        grows: { cpus: 8, memoryMb: 16384 },
      }),
      row("resting", { state: "suspended", cpus: 4, memoryMb: 8192 }),
    ]);
    mount(
      <>
        <PanelRowRegion sandboxId="fixed" />
        <PanelRowRegion sandboxId="growing" />
        <PanelRowRegion sandboxId="resting" />
      </>,
    );
    expect(
      await region("fixed").findByText(/Configured capacity: 4 vCPU · 8 GB/),
    ).toBeDefined();
    expect(
      region("growing").getByText(/Starting capacity: 2 vCPU · 4 GB/),
    ).toBeDefined();
    expect(region("resting").getByText(/Not running/)).toBeDefined();
    for (const id of ["fixed", "growing", "resting"]) {
      expect(region(id).queryByText(/% CPU/)).toBeNull();
    }
  });

  it("shows fresh guest readings only for the matching host and viewer, then clears on revocation or expiry", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
      now: NOW,
    });
    serveList([
      row("first", { state: "awake" }),
      row("second", { state: "awake" }),
    ]);
    mount(<CardRuntimeHarness />);
    await region("first").findByText(/Configured capacity/);
    const token = {};
    const reading = {
      viewerId: "u1",
      instanceId: "instance-first",
      transportIdentity: remoteAwareOwnerIdentity(CARD_HOST, "u1"),
      token,
      receivedAt: NOW,
      carriedAt: null,
      trackedCount: 2,
      guest: {
        sampledAt: NOW,
        cpuPercent: 25,
        memoryUsedBytes: 1024,
        memoryTotalBytes: 2048,
      },
    };
    act(() => {
      useGuestResourceReadings.getState().claim("host-first", token, false);
      useGuestResourceReadings.getState().put("host-first", reading, token);
    });
    expect(
      region("first").getByText(/CPU 25% · Memory 1.0 KB of 2.0 KB/),
    ).toBeDefined();
    expect(region("first").getByText(/2 running/)).toBeDefined();
    expect(region("second").getByText(/Configured capacity/)).toBeDefined();
    for (const label of [
      "Replace stream",
      "Change host",
      "Remove stream",
      "Rotate key",
      "Change attach",
    ]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(region("first").queryByText(/CPU 25%/)).toBeNull();
      expect(region("first").queryByText(/2 running/)).toBeNull();
      expect(region("first").getByText(/Configured capacity/)).toBeDefined();
    }
    fireEvent.click(screen.getByRole("button", { name: "Restore stream" }));
    expect(region("first").getByText(/CPU 25%/)).toBeDefined();
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "Other" },
      }),
    );
    expect(region("first").queryByText(/CPU 25%/)).toBeNull();
    expect(region("first").queryByText(/2 running/)).toBeNull();
    await region("first").findByText(/Configured capacity/);
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "u1", username: "ada" },
      }),
    );
    await region("first").findByText(/CPU 25%/);
    act(() =>
      useGuestResourceReadings.getState().put("host-first", null, token),
    );
    expect(region("first").getByText(/Configured capacity/)).toBeDefined();
    act(() =>
      useGuestResourceReadings.getState().put("host-first", reading, token),
    );
    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(region("first").getByText(/Configured capacity/)).toBeDefined();
  });

  it.each([
    {
      label: "configured",
      grows: undefined,
      copy: /Configured capacity: 2 vCPU · 4 GB/,
    },
    {
      label: "starting",
      grows: { cpus: 8, memoryMb: 16384 },
      copy: /Starting capacity: 2 vCPU · 4 GB/,
    },
  ])(
    "uses $label capacity when a live guest frame has no CPU or memory reading",
    async ({ grows, copy }) => {
      serveList([row("first", { state: "awake", grows })]);
      const client = cardStreamClient("instance-first");
      recordStreamClientViewer(client, "u1");
      recordStreamClientIdentity(
        client,
        remoteAwareOwnerIdentity(CARD_HOST, "u1"),
      );
      mount(
        <StreamRuntimeContext
          value={{ hostId: "host-first", wsStreamClient: client, retain: null }}
        >
          <PanelRowRegion sandboxId="first" />
        </StreamRuntimeContext>,
      );
      await region("first").findByText(copy);
      expect(boundary.streams).toHaveLength(0);
      const lease = acquireSharedGlobalResourceStream(client, "host-first", {
        onSnapshot: () => undefined,
        onUpdate: () => undefined,
        onConnectionStatus: () => undefined,
        onScopeSupport: () => undefined,
      });
      onTestFinished(() => lease.close());
      lease.setDemand("interactive");
      const stream = boundary.streams.at(0);
      if (stream === undefined) throw new Error("missing shared stream");
      act(() => {
        stream.callbacks.onConnectionStatus("open", null);
        stream.callbacks.onSnapshot({
          epicId: "epic-card",
          sampledAt: NOW,
          app: null,
          owners: [],
          epic: null,
          epics: [],
          hostTree: null,
          other: null,
          restricted: null,
          guest: {
            sampledAt: NOW,
            cpuPercent: null,
            memoryUsedBytes: null,
            memoryTotalBytes: null,
          },
        });
      });
      expect(region("first").getByText(copy)).toBeDefined();
      expect(region("first").getByText(/0 running/)).toBeDefined();
      expect(region("first").queryByText(/CPU unavailable/)).toBeNull();
    },
  );

  it("uses the shared cost list for each card and reports missing and failed costs as unavailable", async () => {
    const costRow = {
      sandboxId: "sbx-cost",
      currentRateMillicreditsPerHour: 0,
      state: "awake" as const,
      frozen: false,
      charged: {
        computeMillicredits: 0,
        storageMillicredits: 0,
        sinceCreatedAt: NOW,
      },
      pendingMillicredits: 0,
      segments: [],
      todayMillicredits: 1250,
      todayAwakeMs: null,
      history: [],
      keptFilesMillicredits: null,
    };
    const getCosts = vi
      .fn()
      .mockResolvedValueOnce({
        kind: "ok",
        costs: {
          sandboxes: [costRow],
          awakeBurnMillicreditsPerHour: 0,
          todayYoursMillicredits: 0,
          todayByEnvironment: [],
        },
      })
      .mockResolvedValue(refusal(404, "sandbox_not_found"));
    Object.assign(auth, { getSandboxCosts: getCosts });
    serveList([
      row("sbx-cost", { state: "awake" }),
      row("sbx-missing", { state: "suspended" }),
    ]);
    mount(
      <>
        <PanelRowRegion sandboxId="sbx-cost" />
        <PanelRowRegion sandboxId="sbx-missing" />
      </>,
    );
    await region("sbx-cost").findByText(/Estimated today · \$1\.25/);
    expect(
      region("sbx-cost").getByText(/Configured capacity: 2 vCPU · 4 GB/),
    ).toBeDefined();
    expect(region("sbx-missing").getByText("Not running")).toBeDefined();
    expect(region("sbx-missing").getByText("Cost unavailable")).toBeDefined();
    expect(getCosts).toHaveBeenCalledTimes(1);
    await act(() =>
      queryClient.refetchQueries({
        queryKey: sandboxQueryKeys.costs(auth, "u1"),
      }),
    );
    await region("sbx-cost").findByText(/Cost unavailable/);
    expect(
      region("sbx-cost").queryByText(/Estimated today · \$1\.25/),
    ).toBeNull();
  });

  it("tags the idle period only while the idle clock runs", async () => {
    const states = ["awake", "suspended", "stopped", "failed"] as const;
    serveList(
      states.map((state) =>
        row(`sbx-${state}`, { state, burst: true, idleMinutes: 12 }),
      ),
    );
    mount(
      <>
        {states.map((state) => (
          <PanelRowRegion key={state} sandboxId={`sbx-${state}`} />
        ))}
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-awake" });

    const shape = ["Linux", "2 vCPU", "4 GB"];
    expect(states.map((state) => tagsOf(`sbx-${state}`))).toEqual([
      [...shape, "Suspends after 12 idle min"],
      shape,
      shape,
      [...shape, "Destroys itself after 12 idle min"],
    ]);
  });

  it.each([null, "boot-timeout", "stop:provider-error"])(
    "gives a failed setup build's sandbox its build lifetime (%s)",
    async (failureCode) => {
      serveList([
        row("sbx-build", {
          state: "failed",
          burst: true,
          setupBuild: true,
          failureCode,
          idleMinutes: 12,
        }),
        row("sbx-ordinary", {
          state: "failed",
          burst: true,
          setupBuild: false,
          failureCode,
          idleMinutes: 12,
        }),
      ]);
      mount(
        <>
          <PanelRowRegion sandboxId="sbx-build" />
          <PanelRowRegion sandboxId="sbx-ordinary" />
        </>,
      );
      await screen.findByRole("button", { name: "View usage for sbx-build" });
      expect(tagsOf("sbx-build")).toContain(
        "Removed when the setup build ends",
      );
      expect(tagsOf("sbx-ordinary")).toContain(
        "Destroys itself after 12 idle min",
      );
    },
  );

  it("shows build lifetime only on the failed nonburst setup build", async () => {
    serveList([
      row("sbx-build-nonburst", {
        state: "failed",
        burst: false,
        setupBuild: true,
        idleMinutes: null,
      }),
      row("sbx-control-nonburst", {
        state: "failed",
        burst: false,
        setupBuild: false,
        idleMinutes: null,
      }),
      row("sbx-automation", {
        kind: "automation",
        state: "awake",
        burst: false,
        setupBuild: false,
        idleMinutes: null,
      }),
    ]);
    mount(
      <>
        <PanelRowRegion sandboxId="sbx-build-nonburst" />
        <PanelRowRegion sandboxId="sbx-control-nonburst" />
        <PanelRowRegion sandboxId="sbx-automation" />
      </>,
    );
    await screen.findByRole("button", {
      name: "View usage for sbx-build-nonburst",
    });

    const shape = ["Linux", "2 vCPU", "4 GB"];
    expect(tagsOf("sbx-build-nonburst")).toEqual([
      ...shape,
      "Removed when the setup build ends",
    ]);
    expect(tagsOf("sbx-control-nonburst")).toEqual(shape);
    expect(tagsOf("sbx-automation")).toEqual(shape);
  });

  it("tags a setup build's sandbox as removed when the build ends, while its idle clock runs", async () => {
    serveList([
      row("sbx-build", {
        state: "awake",
        burst: true,
        setupBuild: true,
        idleMinutes: 12,
      }),
      row("sbx-build-rest", {
        state: "suspended",
        burst: true,
        setupBuild: true,
        idleMinutes: 12,
      }),
      row("sbx-kept-build", {
        state: "awake",
        burst: false,
        setupBuild: true,
        idleMinutes: 12,
      }),
    ]);
    mount(
      <>
        <PanelRowRegion sandboxId="sbx-build" />
        <PanelRowRegion sandboxId="sbx-build-rest" />
        <PanelRowRegion sandboxId="sbx-kept-build" />
      </>,
    );
    await screen.findByRole("button", { name: "View usage for sbx-build" });

    const shape = ["Linux", "2 vCPU", "4 GB"];
    expect(tagsOf("sbx-build")).toEqual([
      ...shape,
      "Removed when the setup build ends",
    ]);
    expect(tagsOf("sbx-build-rest")).toEqual(shape);
    expect(tagsOf("sbx-kept-build")).toEqual([
      ...shape,
      "Removed when the setup build ends",
    ]);
  });

  it.each([
    {
      source: "the row's own period over the saved default",
      sandboxId: "sbx-idle-own",
      idleMinutes: 12,
      burst: false,
      savedDefault: 45,
      idleTags: ["Suspends after 12 idle min"],
    },
    {
      source: "an agent's sandbox's own period, as a suspend",
      sandboxId: "sbx-idle-burst",
      idleMinutes: 12,
      burst: true,
      savedDefault: null,
      idleTags: ["Suspends after 12 idle min"],
    },
    {
      source: "the built-in default when the created row has no idle period",
      sandboxId: "sbx-idle-default",
      idleMinutes: null,
      burst: false,
      savedDefault: 45,
      idleTags: [`Suspends after ${STAGE_DEFAULT_IDLE_MINUTES} idle min`],
    },
    {
      source:
        "the built-in default when the row and the configuration set none",
      sandboxId: "sbx-idle-unknown",
      idleMinutes: null,
      burst: false,
      savedDefault: null,
      idleTags: [`Suspends after ${STAGE_DEFAULT_IDLE_MINUTES} idle min`],
    },
  ])(
    "tags the idle period with $source, and never the region",
    async ({ sandboxId, idleMinutes, burst, savedDefault, idleTags }) => {
      if (savedDefault !== null) {
        savedItems = [
          configurationItem({
            kind: "sandbox_defaults",
            key: "sandbox",
            value: {
              os: "linux",
              cpus: 2,
              memoryMb: 4096,
              diskMb: 20_480,
              idleMinutes: savedDefault,
              restingMinutes: null,
            },
          }),
        ];
      }
      serveList([
        row(sandboxId, { idleMinutes, burst, regionLabel: "Frankfurt" }),
      ]);

      mount(<PanelRowRegion sandboxId={sandboxId} />);

      await screen.findByRole("button", {
        name: `View usage for ${sandboxId}`,
      });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await waitFor(() =>
        expect(tagsOf(sandboxId)).toEqual([
          "Linux",
          "2 vCPU",
          "4 GB",
          ...idleTags,
        ]),
      );
      expect(region(sandboxId).queryByText(/Frankfurt/)).toBeNull();
    },
  );
});

describe("a card of several sandboxes", () => {
  const cardRegion = (sandboxIds: readonly string[]) => (
    <section aria-label="card">{card(sandboxIds)}</section>
  );
  /** A group that a second sandbox joins. */
  function Growing(): ReactNode {
    const [ids, setIds] = useState<readonly string[]>(["a"]);
    return (
      <>
        <button type="button" onClick={() => setIds(["a", "b"])}>
          Create another
        </button>
        {cardRegion(ids)}
      </>
    );
  }
  const names = () =>
    region("card")
      .getAllByTestId("sandbox-status-row-name")
      .map((name) => name.textContent);

  it("is one closed line until it is pressed, and keeps what was pressed when it draws again", async () => {
    serveList([row("a", {}), row("b", { state: "suspended" })]);
    mountClosed(cardRegion(["a", "b"]));

    await waitFor(() =>
      expect(lineOf("card")).toBe("2 sandboxes·1 awake·1 suspended"),
    );
    expect(region("card").queryAllByTestId("sandbox-tile")).toEqual([]);

    const line = () => region("card").getByRole("button", { name: GROUP_LINE });
    await userEvent.click(line());
    expect(names()).toEqual(["a", "b"]);

    // As a row the transcript drops while it is scrolled away.
    cleanup();
    mountClosed(cardRegion(["a", "b"]));
    expect(line().getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(line());
    expect(region("card").queryAllByTestId("sandbox-tile")).toEqual([]);
  });

  it("says on the closed line which sandboxes failed, ran out of credits or are gone", async () => {
    serveList([
      row("a", { state: "failed" }),
      row("b", { state: "suspended", frozen: true }),
    ]);
    useEndedSandboxHostsStore.setState({
      byHostId: {
        "host-c": {
          name: "c",
          at: NOW,
          actor: { userId: "u1", displayName: "Ada" },
        },
      },
    });
    mountClosed(cardRegion(["a", "b", "c"]));

    await waitFor(() =>
      expect(lineOf("card")).toBe(
        "3 sandboxes·1 suspended·1 failed·1 destroyed·1 out of credits",
      ),
    );
  });

  it("counts a destroyed sandbox once, whether or not the list still holds its row", async () => {
    const getSandboxCosts = vi.fn(() =>
      Promise.resolve(refusal(404, "sandbox_not_found")),
    );
    Object.assign(auth, { getSandboxCosts });
    serveList([row("a", { state: "destroyed" })]);
    useEndedSandboxHostsStore.setState({
      byHostId: {
        "host-b": {
          name: "b",
          at: NOW,
          actor: { userId: "u1", displayName: "Ada" },
        },
      },
    });
    mountClosed(cardRegion(["a", "b"]));

    await waitFor(() => expect(lineOf("card")).toBe("2 sandboxes·Destroyed"));
    // The line has no total to show, so it asks for no costs.
    expect(getSandboxCosts).not.toHaveBeenCalled();
  });

  it("says the status is unavailable for rows kept through a failed refresh", async () => {
    serveList([row("a", {}), row("b", {})]);
    mountClosed(cardRegion(["a", "b"]));
    await waitFor(() => expect(lineOf("card")).toBe("2 sandboxes·Awake"));
    auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "network-error", detail: "offline" }),
    );

    await act(() => queryClient.refetchQueries());

    await waitFor(() =>
      expect(lineOf("card")).toBe("2 sandboxes·Status unavailable"),
    );
  });

  it("keeps the focus on the line when another sandbox joins it", () => {
    serveList([row("a", {}), row("b", {})]);
    mountClosed(<Growing />);
    const line = region("card").getByRole("button", { name: GROUP_LINE });
    line.focus();

    fireEvent.click(screen.getByRole("button", { name: "Create another" }));

    expect(lineOf("card")).toMatch(/^2 sandboxes/);
    expect(document.activeElement).toBe(line);
  });

  it("counts them, states their shared size once, and totals what they cost", async () => {
    Object.assign(auth, {
      getSandboxCosts: () =>
        Promise.resolve({
          kind: "ok",
          costs: {
            sandboxes: [
              sandboxCostFixture({ sandboxId: "a", todayMillicredits: 19 }),
              sandboxCostFixture({ sandboxId: "b", todayMillicredits: 18 }),
              sandboxCostFixture({ sandboxId: "other", todayMillicredits: 90 }),
            ],
            awakeBurnMillicreditsPerHour: 0,
            todayYoursMillicredits: 0,
            todayByEnvironment: [],
          },
        }),
    });
    serveList([row("a", {}), row("b", { state: "creating" })]);
    mount(cardRegion(["a", "b"]));

    await waitFor(() =>
      expect(lineOf("card")).toBe(
        "2 sandboxes·1 awake·1 creating·$0.037 today",
      ),
    );
    expect(
      region("card").getByText("Linux · 2 vCPU · 4 GB each"),
    ).toBeDefined();
    expect(names()).toEqual(["a", "b"]);

    serveList([row("a", {}), row("b", {})]);
    await act(() => queryClient.refetchQueries());

    await waitFor(() =>
      expect(lineOf("card")).toBe("2 sandboxes·Awake·$0.037 today"),
    );
    expect(
      region("card")
        .getAllByTestId("sandbox-tile-cost")
        .map((cost) => cost.textContent),
    ).toEqual(["$0.019", "$0.018"]);

    // The cost list drops a destroyed sandbox, so the rest are no total.
    serveList([row("a", {})]);
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(names()).toEqual(["a", "stamped-b"]));
    expect(lineOf("card")).toBe("2 sandboxes·1 awake");
  });

  it("puts the size on each tile when they differ", async () => {
    serveList([row("a", {}), row("b", { cpus: 8, memoryMb: 16_384 })]);
    mount(cardRegion(["a", "b"]));

    await region("card").findByRole("button", { name: "View usage for b" });
    expect(region("card").queryByTestId("sandbox-group-shape")).toBeNull();
    expect(
      region("card")
        .getAllByTestId("sandbox-tile-shape")
        .map((shape) => shape.textContent),
    ).toEqual([" · Linux · 2 vCPU · 4 GB", " · Linux · 8 vCPU · 16 GB"]);
  });

  it("keeps its tiles while one sandbox is left, and lists what ended each once all were destroyed", async () => {
    const ended = (name: string) => ({
      name,
      at: NOW,
      actor: { userId: "u1", displayName: "Ada" },
    });
    serveList([row("b", {})]);
    useEndedSandboxHostsStore.setState({ byHostId: { "host-a": ended("a") } });
    mount(cardRegion(["a", "b"]));

    await region("card").findByRole("button", { name: "Actions for b" });
    expect(names()).toEqual(["stamped-a", "b"]);
    expect(statesOf("card")).toEqual(["Destroyed", "By you", "Awake"]);

    serveList([]);
    act(() =>
      useEndedSandboxHostsStore.setState({
        byHostId: { "host-a": ended("a"), "host-b": ended("b") },
      }),
    );
    await act(() => queryClient.refetchQueries());

    // A jump to either sandbox's block still finds where to land.
    await region("card").findByText("2 sandboxes");
    for (const blockId of ["block-a", "block-b"]) {
      expect(
        region("card")
          .getByTestId("sandbox-group-card")
          .contains(queryMountedChatBlock(document.body, blockId)),
      ).toBe(true);
    }
    expect(await destroyedLinesOf("card")).toEqual([
      "stamped-aBy you",
      "stamped-bBy you",
    ]);
    await userEvent.click(
      region("card").getByRole("button", { name: "View usage for stamped-b" }),
    );
    expect(useSandboxUsageNavigation.getState().request?.sandboxId).toBe("b");
  });

  it("names the working worker on each sandbox and opens its chat", async () => {
    const chat = (id: string, hostId: string, createdAt: number) => ({
      id,
      title: `Worker ${id}`,
      hostId,
      archivedAt: null,
      createdAt,
    });
    epic.chats = [
      chat("one", "host-a", 1),
      chat("two", "host-a", 2),
      { ...chat("three", "host-b", 3), archivedAt: 4 },
      chat("elsewhere", "host-other", 5),
    ];
    epic.working.add("one");
    serveList([row("a", {}), row("b", {}), row("c", {})]);
    mount(cardRegion(["a", "b", "c"]));

    await region("card").findByRole("button", { name: "View usage for c" });
    expect(
      region("card")
        .getAllByRole("button", { name: /^Open / })
        .map((link) => link.textContent),
    ).toEqual(["Worker one", "Worker three"]);
    expect(
      region("card").getAllByTestId("sandbox-tile")[2].textContent,
    ).toMatch(/^cAwake/);
    expect(region("card").getByText("+1")).toBeDefined();

    await userEvent.click(
      region("card").getByRole("button", { name: "Open Worker one" }),
    );
    expect(epic.openTile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ node: { id: "one", name: "Worker one" } }),
      "user",
    );
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("says how long beside the state it counts, before what else holds", async () => {
    serveList([
      row("a", { frozen: true, lastTransitionAt: NOW - 180 * 60_000 }),
    ]);
    mount(
      <>
        {cardRegion(["a"])}
        <PanelRowRegion sandboxId="a" />
      </>,
    );

    await waitFor(() =>
      expect(statesOf("card")).toEqual(["Awake", "Out of credits"]),
    );
    expect(region("card").getByTestId("sandbox-tile").textContent).toMatch(
      /Awake \d.* · Out of credits/,
    );
    expect(screen.getByRole("region", { name: "a" }).textContent).toMatch(
      /Awake\d.*Out of credits/,
    );
  });

  it.each([
    { panelAnimations: true, opened: ["b"] },
    { panelAnimations: false, opened: [] },
  ])(
    "brings in only a tile added after the line opened, with panel animations $panelAnimations",
    async ({ panelAnimations, opened }) => {
      const before = useThemeLibraryStore.getState().panelAnimations;
      useThemeLibraryStore.setState({ panelAnimations });
      const animated: (string | null | undefined)[] = [];
      const animate = vi.fn(function (this: HTMLElement) {
        animated.push(
          this.querySelector('[data-testid="sandbox-status-row-name"]')
            ?.textContent,
        );
      });
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        value: animate,
      });
      onTestFinished(() => {
        useThemeLibraryStore.setState({ panelAnimations: before });
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      });
      serveList([row("a", {}), row("b", {})]);
      mount(<Growing />);
      await region("card").findByRole("button", { name: "View usage for a" });
      expect(animated).toEqual([]);

      await userEvent.click(
        screen.getByRole("button", { name: "Create another" }),
      );
      expect(names()).toEqual(["a", "b"]);
      expect(animated).toEqual(opened);
    },
  );
});
