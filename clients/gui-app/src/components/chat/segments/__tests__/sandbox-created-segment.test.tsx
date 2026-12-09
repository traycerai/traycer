import {
  RouterContextProvider,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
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
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../../../__tests__/create-fake-runner-host";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  ChatStatusReadOnlyContext,
  ChatViewerContext,
} from "@/components/chat/chat-status-capabilities";
import { SandboxDetailsDrawerHost } from "@/components/hosts/sandbox-details-drawer";
import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import { useApplyRequestedSandboxesConfiguration } from "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { configurationItem } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxVerbFailureLine } from "@/lib/sandboxes/sandbox-strings";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { serveEnvironmentList } from "@/hooks/sandboxes/__tests__/sandbox-environment-list-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { closeSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSystemTabModalState } from "@/stores/tabs/use-system-tab-modal";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

const NOW = 1_800_000_000_000;
const PERSONAL_ENV = "env-personal";
const TEAM_ENV = "env-team";
const SURFACE = composerSurfaceKey("window-test");

const boundary = vi.hoisted(() => ({
  binding: { current: null as FakeSandboxBinding | null },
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
  // Only the date: elapsed times are exact, and Testing Library's waits run.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const binding = createFakeSandboxBinding();
  boundary.binding.current = binding;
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
  closeSandboxDetails();
  resetSandboxesPage();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [] });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useEndedSandboxHostsStore.setState({ byHostId: {} });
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

/** The `traycer_sandbox_create` call as the transcript mounts it. */
function createCall(sandbox: ToolCallSandboxCreated | null): ReactNode {
  return (
    <ToolSegment
      id="tool-create"
      toolName="traycer_sandbox_create"
      managedCommand={null}
      inputSummary={null}
      inputDetail={null}
      error={null}
      agentMessageSend={null}
      agentMessageReceipt={null}
      agentMessageDelivery={null}
      botSendReceipt={null}
      isStreaming={false}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={null}
      startedAt={NOW - 42_000}
      durationMs={null}
      imageResults={[]}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      sandbox={sandbox}
      variant="card"
      headerFindUnitId={null}
    />
  );
}

/** One create call, in a region named by the sandbox it created. */
function CreateCallRegion(props: { readonly sandboxId: string }): ReactNode {
  return (
    <section aria-label={props.sandboxId}>
      {createCall(stamp(props.sandboxId))}
    </section>
  );
}

function SandboxSettingsDestination(): ReactNode {
  useApplyRequestedSandboxesConfiguration();
  useSettingsAnchorReveal("sandboxes");
  return <SandboxesSettingsPanel />;
}

function SandboxSettingsOverlay(): ReactNode {
  const { active } = useSystemTabModalState();
  if (active?.kind !== "settings" || active.section !== "sandboxes")
    return null;
  return (
    <>
      <SandboxSettingsDestination />
      <SandboxDetailsDrawerHost />
    </>
  );
}

function chatTile(children: ReactNode): ReactNode {
  return (
    <ChatExpansionTestProviders tileInstanceId="sandbox-card-tile">
      {children}
    </ChatExpansionTestProviders>
  );
}

function mount(children: ReactNode): void {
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

function mountWithSettings(children: ReactNode): void {
  const routeTree = createRootRoute({
    validateSearch: (search) => systemTabOverlaySearchSchema.parse(search),
    component: () => (
      <>
        {chatTile(children)}
        <SandboxSettingsOverlay />
      </>
    ),
  });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory(),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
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

function tagsOf(sandboxId: string): (string | null)[] {
  return region(sandboxId)
    .getAllByRole("listitem")
    .map((tag) => tag.textContent);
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
      name: `${label} ${sandboxId}`,
    }),
  );
  // A wake acts at once, as Settings' does.
  if (verb === "resume" || verb === "start") return;
  const dialog = await screen.findByRole("dialog", {
    name: `${label} ${sandboxId}?`,
  });
  if (verb === "destroy") {
    await userEvent.type(within(dialog).getByRole("textbox"), sandboxId);
  }
  await userEvent.click(within(dialog).getByRole("button", { name: label }));
  // The closing confirmation hides the cards from role queries until it goes.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

function buttonsOf(sandboxId: string): (string | null)[] {
  return region(sandboxId)
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
}

describe("the sandbox card of a create call", () => {
  it("replaces the generic tool row only for a call that stamps a sandbox", () => {
    mount(
      <>
        <section aria-label="stamped">
          {createCall(stamp("sbx-routed"))}
        </section>
        <section aria-label="unstamped">{createCall(null)}</section>
      </>,
    );

    expect(region("stamped").getByTestId("sandbox-created-card")).toBeDefined();
    expect(region("stamped").queryByText(/traycer_sandbox_create/)).toBeNull();
    expect(
      region("unstamped").getByText(/traycer_sandbox_create/),
    ).toBeDefined();
    expect(
      region("unstamped").queryByTestId("sandbox-created-card"),
    ).toBeNull();
  });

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
    await screen.findByRole("button", { name: "Open sbx-suspended" });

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

  it("offers Open, then Suspend, Stop, Resume or Start, then Destroy, as each sandbox allows", async () => {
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
        offered: ["Open"],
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
    await screen.findByRole("button", { name: "Open sbx-awake" });

    // An out-of-credits row's owner is known once the person's teams answer.
    await waitFor(() =>
      expect(cases.map(({ id }) => buttonsOf(id))).toEqual(
        cases.map(({ id, offered }) =>
          offered.map((label) => `${label} ${id}`),
        ),
      ),
    );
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

    await waitFor(() =>
      expect(statesOf(sandboxId)).toEqual([
        "Destroyed",
        "After 45 idle minutes",
      ]),
    );
    expect(buttonsOf(sandboxId)).toEqual([]);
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
    expect(statesOf(sandboxId)).toEqual(["Destroyed", "After 45 idle minutes"]);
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
    expect(tagsOf(sandboxId)).toEqual(["Linux", "4 vCPU", "8 GB"]);
    expect(statesOf(sandboxId)).toEqual([]);
    expect(region(sandboxId).queryByText("Destroyed")).toBeNull();
    expect(buttonsOf(sandboxId)).toEqual([]);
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
    expect(tagsOf(sandboxId)).toEqual(["Linux", "4 vCPU", "8 GB"]);
    expect(statesOf(sandboxId)).toEqual([]);
    expect(region(sandboxId).queryByText("Destroyed")).toBeNull();
    expect(buttonsOf(sandboxId)).toEqual([]);
  });

  it("does not ask for the row while the list holds it", async () => {
    const sandboxId = "sbx-listed-awake";
    serveList([row(sandboxId, { state: "awake" })]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);

    expect(await region(sandboxId).findByText("Awake")).toBeDefined();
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
    expect(await region(sandboxId).findByText("Destroying")).toBeDefined();

    serveList([]);
    await act(() => queryClient.refetchQueries());

    expect(await region(sandboxId).findByText("Destroyed")).toBeDefined();
    expect(statesOf(sandboxId)).toEqual(["Destroyed", "By you"]);
    expect(region(sandboxId).getByText(`stamped-${sandboxId}`)).toBeDefined();
    expect(buttonsOf(sandboxId)).toEqual([]);
    expect(auth.getSandbox).not.toHaveBeenCalled();
  });

  it("closes the Suspend confirmation, and sends no suspend, when the sandbox leaves Awake while it is open", async () => {
    const sandboxId = "sbx-leave-awake";
    serveList([row(sandboxId, { state: "awake" })]);
    mount(<CreateCallRegion sandboxId={sandboxId} />);

    await userEvent.click(
      await screen.findByRole("button", { name: `Suspend ${sandboxId}` }),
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

    expect(region(sandboxId).getByText("Suspended")).toBeDefined();
    expect(
      region(sandboxId).getByRole("button", { name: `Open ${sandboxId}` }),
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
      left: ["Open", "Destroy"],
    },
    {
      verb: "resume",
      from: "suspended",
      moving: "resuming",
      pill: "Resuming",
      left: ["Open"],
    },
    {
      verb: "start",
      from: "stopped",
      moving: "starting",
      pill: "Starting",
      left: ["Open"],
    },
  ] as const)(
    "takes $verb off the card once the list reports $moving, its request still in flight",
    async ({ verb, from, moving, pill, left }) => {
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
        left.map((label) => `${label} ${sandboxId}`),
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
    expect(tagsOf("sbx-unanswered")).toEqual(["Linux", "4 vCPU", "8 GB"]);
    expect(statesOf("sbx-unanswered")).toEqual([]);
  });

  it("says Status unavailable and offers nothing for a row kept through a failed refresh", async () => {
    serveList([row("sbx-stale", { displayName: "kept-name" })]);
    mount(<CreateCallRegion sandboxId="sbx-stale" />);
    await screen.findByRole("button", { name: "Open kept-name" });
    auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "network-error", detail: "offline" }),
    );

    await act(() => queryClient.refetchQueries());

    expect(
      await region("sbx-stale").findByText("Status unavailable"),
    ).toBeDefined();
    expect(statesOf("sbx-stale")).toEqual(["Status unavailable"]);
    expect(region("sbx-stale").getByText("kept-name")).toBeDefined();
    expect(buttonsOf("sbx-stale")).toEqual([]);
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
        await screen.findByRole("button", { name: `${label} sbx-rest` }),
      );
      const confirmation = await screen.findByTestId(`sandbox-confirm-${verb}`);
      expect(auth.runSandboxVerb).not.toHaveBeenCalled();
      await userEvent.click(
        within(confirmation).getByRole("button", { name: label }),
      );

      await waitFor(() =>
        expect(auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
          "sbx-rest",
          verb,
          null,
          expect.any(Number),
        ),
      );
    },
  );

  it("destroys the sandbox only after its name is typed into the Destroy confirmation", async () => {
    serveList([row("sbx-destroy", {})]);
    mount(<CreateCallRegion sandboxId="sbx-destroy" />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Destroy sbx-destroy" }),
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
      ),
    );
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it.each([
    { verb: "suspend", state: "awake", second: "suspend" },
    { verb: "destroy", state: "awake", second: "suspend" },
    { verb: "resume", state: "suspended", second: "resume" },
    { verb: "start", state: "stopped", second: "start" },
  ] as const)(
    "holds every verb, and leaves Open, while a $verb of a $state sandbox is in flight",
    async ({ verb, state, second }) => {
      const sandboxId = "sbx-in-flight";
      serveList([row(sandboxId, { state })]);
      auth.runSandboxVerb.mockImplementation(
        () => new Promise(() => undefined),
      );
      auth.destroySandbox.mockImplementation(
        () => new Promise(() => undefined),
      );
      mount(<CreateCallRegion sandboxId={sandboxId} />);

      await confirmOnCard(verb, sandboxId);

      const buttons = ["open", second, "destroy"].map((action) => {
        const button = region(sandboxId).getByTestId(
          `sandbox-status-row-${action}`,
        );
        return {
          action,
          disabled: button.hasAttribute("disabled"),
          // The spinner is the only decorative child a button can have.
          spinning: button.querySelector('[aria-hidden="true"]') !== null,
        };
      });
      expect(buttons).toEqual([
        { action: "open", disabled: false, spinning: false },
        { action: second, disabled: true, spinning: verb === second },
        { action: "destroy", disabled: true, spinning: verb === "destroy" },
      ]);
      expect(auth.runSandboxVerb.mock.calls.map(([, sent]) => sent)).toEqual(
        verb === "destroy" ? [] : [verb],
      );
    },
  );

  it.each([
    {
      owner: "Personal",
      environmentId: PERSONAL_ENV,
      state: "awake",
      initialPick: { kind: "team", environmentId: TEAM_ENV },
    },
    {
      owner: "team",
      environmentId: TEAM_ENV,
      state: "suspended",
      initialPick: PERSONAL_PICK,
    },
  ] as const)(
    "opens the $owner sandbox's Settings row and details without placing a task",
    async ({ environmentId, initialPick, state }) => {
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
      const sandbox = row("selected-sandbox", { state, environmentId });
      serveList([
        sandbox,
        row("other-sandbox", {
          environmentId: environmentId === TEAM_ENV ? PERSONAL_ENV : TEAM_ENV,
        }),
      ]);
      useSettingsEnvironmentPickStore.getState().setPick(initialPick);
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(SURFACE, "usual-host");
      // jsdom cannot report layout visibility for the real row reveal watcher.
      Object.defineProperty(Element.prototype, "checkVisibility", {
        configurable: true,
        value: () => true,
      });
      try {
        mountWithSettings(<CreateCallRegion sandboxId={sandbox.id} />);
        await userEvent.click(
          await screen.findByRole("button", {
            name: `Open ${sandbox.displayName}`,
          }),
        );

        await screen.findByRole("dialog", { name: sandbox.displayName });
        await waitFor(() => {
          const list = screen.getByTestId("sandboxes-list");
          const revealedRow = within(list).getByTestId("sandboxes-row");
          expect(
            within(revealedRow).getByText(sandbox.displayName),
          ).toBeDefined();
          expect(revealedRow.getAttribute("data-settings-anchor-flash")).toBe(
            "true",
          );
        });

        expect(useStagedSandboxStore.getState().bySurface).toEqual({});
        expect(useSurfaceHostSelectionStore.getState().selections).toEqual({
          [SURFACE]: "usual-host",
        });
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(auth.runSandboxVerb).not.toHaveBeenCalled();
        expect(auth.createSandbox).not.toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(Element.prototype, "checkVisibility");
      }
    },
  );

  it("lets a read-only surface open information and withholds every verb", async () => {
    const readOnly = ["awake", "suspended", "stopped"] as const;
    serveList([
      ...readOnly.map((state) => row(`sbx-readonly-${state}`, { state })),
      row("sbx-writable", {}),
    ]);
    mount(
      <>
        <ChatStatusReadOnlyContext value>
          {readOnly.map((state) => (
            <CreateCallRegion key={state} sandboxId={`sbx-readonly-${state}`} />
          ))}
        </ChatStatusReadOnlyContext>
        <CreateCallRegion sandboxId="sbx-writable" />
      </>,
    );
    await screen.findByRole("button", { name: "Open sbx-writable" });

    expect(statesOf("sbx-readonly-awake")).toEqual(["Awake"]);
    expect(readOnly.map((state) => buttonsOf(`sbx-readonly-${state}`))).toEqual(
      readOnly.map((state) => [`Open sbx-readonly-${state}`]),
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
          <ChatStatusReadOnlyContext value>
            <section aria-label="read-only">
              {createCall(stamp(sandboxId))}
            </section>
          </ChatStatusReadOnlyContext>
          <ChatViewerContext value>
            <section aria-label="viewer">
              {createCall(stamp(sandboxId))}
            </section>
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
      expect(
        within(failure).getByRole("button", { name: "Details" }),
      ).toBeDefined();
      for (const name of ["read-only", "viewer"]) {
        expect(buttonsOf(name)).toEqual([`Open ${sandboxId}`]);
        expect(region(name).queryByRole("alert")).toBeNull();
      }
    },
  );

  it.each([
    { verb: "suspend", state: "awake" },
    { verb: "resume", state: "suspended" },
    { verb: "destroy", state: "awake" },
  ] as const)("retries a failed $verb as a $verb", async ({ verb, state }) => {
    const sandboxId = "sbx-retry";
    serveList([row(sandboxId, { state })]);
    const offline = { kind: "network-error", detail: "offline" } as const;
    auth.runSandboxVerb.mockResolvedValueOnce(offline);
    auth.destroySandbox.mockResolvedValueOnce(offline);
    mount(<CreateCallRegion sandboxId={sandboxId} />);
    await confirmOnCard(verb, sandboxId);

    await userEvent.click(
      await region(sandboxId).findByRole("button", { name: "Retry" }),
    );

    await waitFor(() =>
      expect(region(sandboxId).queryByRole("alert")).toBeNull(),
    );
    expect({
      verbs: auth.runSandboxVerb.mock.calls.map(([, sent]) => sent),
      destroys: auth.destroySandbox.mock.calls.map(([id]) => id),
    }).toEqual(
      verb === "destroy"
        ? { verbs: [], destroys: [sandboxId, sandboxId] }
        : { verbs: [verb, verb], destroys: [] },
    );
  });

  it("says a guarded Destroy skipped a sandbox that woke, on no card that only shows", async () => {
    const sandboxId = "sbx-destroy-skipped";
    const sandbox = row(sandboxId, { state: "awake" });
    serveList([sandbox]);
    mount(
      <>
        <CreateCallRegion sandboxId={sandboxId} />
        <ChatStatusReadOnlyContext value>
          <section aria-label="read-only">
            {createCall(stamp(sandboxId))}
          </section>
        </ChatStatusReadOnlyContext>
      </>,
    );
    await region(sandboxId).findByRole("button", {
      name: `Open ${sandboxId}`,
    });
    // The idle-only destroy Settings sends for a sandbox it saw resting.
    const { result } = renderHook(() => useSandboxDestroy(sandbox), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    act(() => result.current.mutate({ idleOnly: true, startedBy: "u1" }));

    expect((await region(sandboxId).findByRole("status")).textContent).toBe(
      `Skipped ${sandboxId} · no longer idle, left as it is`,
    );
    expect(region("read-only").queryByRole("status")).toBeNull();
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
    await screen.findByRole("button", { name: "Open sbx-funded" });

    expect(statesOf("sbx-frozen")).toEqual(["Suspended", "Out of credits"]);
    // Personal's: Settings offers Add credits there, not Resume.
    await waitFor(() =>
      expect(buttonsOf("sbx-frozen")).toEqual([
        "Open sbx-frozen",
        "Destroy sbx-frozen",
      ]),
    );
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
      await screen.findByRole("button", { name: `Open ${sandboxId}` });

      await waitFor(() =>
        expect(buttonsOf(sandboxId)).toEqual(
          offered.map((label) => `${label} ${sandboxId}`),
        ),
      );
    },
  );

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
          <CreateCallRegion key={state} sandboxId={`sbx-${state}`} />
        ))}
      </>,
    );
    await screen.findByRole("button", { name: "Open sbx-awake" });

    const shape = ["Linux", "2 vCPU", "4 GB"];
    expect(states.map((state) => tagsOf(`sbx-${state}`))).toEqual([
      [...shape, "Destroys itself after 12 idle min"],
      shape,
      shape,
      [...shape, "Destroys itself after 12 idle min"],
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
      source: "a burst sandbox's own period, as a self-destroy",
      sandboxId: "sbx-idle-burst",
      idleMinutes: 12,
      burst: true,
      savedDefault: null,
      idleTags: ["Destroys itself after 12 idle min"],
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

      mount(<CreateCallRegion sandboxId={sandboxId} />);

      await screen.findByRole("button", { name: `Open ${sandboxId}` });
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
