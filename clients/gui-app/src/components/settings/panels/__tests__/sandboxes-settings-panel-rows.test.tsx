/**
 * The real Settings › Sandboxes panel with a long list: only the control
 * plane, the host directory's rows and the host messenger are faked, so every
 * per-row hook runs for real.
 */
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { notifyManager, type Query } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  mountTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  teamHostBoundary,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  agentSessionFixture,
  sandboxCostFixture,
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  requestPrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { menuLines } from "./sandbox-row-menu-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  resetSandboxesPage,
  sandboxSettingsRowAnchor,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { clearSandboxPageRequest } from "@/stores/sandboxes/sandbox-page-request-store";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT } from "@traycer/protocol/host/sandbox-control";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  merged: null as {
    authn: object;
    sandbox: object;
    value: object;
  } | null,
  rowRenders: new Map<string, number>(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  const toast = Object.assign(
    (...args: Parameters<typeof original.toast>) => original.toast(...args),
    original.toast,
    { success: mocks.toastSuccess },
  );
  return { ...original, toast };
});

// Runs once per row render: counts them.
vi.mock(
  "@/hooks/sandboxes/use-sandbox-row-unreachable",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-row-unreachable")
      >();
    return {
      ...original,
      useSandboxRowUnreachable: (
        ...args: Parameters<typeof original.useSandboxRowUnreachable>
      ) => {
        const id = args[0].id;
        mocks.rowRenders.set(id, (mocks.rowRenders.get(id) ?? 0) + 1);
        return original.useSandboxRowUnreachable(...args);
      },
    };
  },
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  // One merged binding per pair, as the provider's binding is one object.
  useHostBinding: () => {
    const authnBinding = requireTeamEnvironmentAuthnBinding();
    const sandboxBinding = mocks.binding;
    if (sandboxBinding === null) return authnBinding;
    const cached = mocks.merged;
    if (
      cached !== null &&
      cached.authn === authnBinding &&
      cached.sandbox === sandboxBinding
    ) {
      return cached.value;
    }
    const auth = Object.assign(sandboxBinding.auth, authnBinding.auth);
    Object.setPrototypeOf(
      auth,
      Object.getPrototypeOf(authnBinding.auth) as object | null,
    );
    const value = {
      ...authnBinding,
      ...sandboxBinding,
      directory: authnBinding.directory,
      auth,
    };
    mocks.merged = { authn: authnBinding, sandbox: sandboxBinding, value };
    return value;
  },
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "u1",
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => null,
  useNavigate: () => () => new Promise<void>(() => undefined),
}));
vi.mock(
  "@/hooks/sandbox-setup/use-sandbox-setup-reads",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandbox-setup/use-sandbox-setup-reads")
    >()),
    useSandboxSetupData: () => ({ kind: "idle" }),
    useSandboxSetupDecline: () => ({
      isError: false,
      data: { setup: { enabled: true, turnOnCount: 4 }, declined: false },
    }),
  }),
);
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => "landing:window-test",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "laptop",
  useDerivedEffectiveHostId: () => "laptop",
}));
vi.mock("@/providers/use-runner-host", () => ({
  // The page-request host also reads this machine's own host: there is none.
  useRunnerHost: () => ({
    signInUrl: "https://platform.example.dev/sign-in",
    onLocalHostChange: () => ({ dispose: () => undefined }),
    hostManagement: null,
  }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://platform.example.dev/sign-in",
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: vi.fn(), openSettings: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));

import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";

const TEAM_ENV = "env-acme";
const ROWS = 30;
const PAGE_ROWS = 10;
const LAST_PAGE = ROWS / PAGE_ROWS;

function rowId(index: number): string {
  return `sbx_${String(index).padStart(4, "0")}`;
}

function hostOf(index: number): string {
  return `host-${rowId(index)}`;
}

/** The first `pods` rows are the team's pods. */
function rowsOf(pods: number): SandboxSummary[] {
  const now = Date.now();
  return Array.from({ length: ROWS }, (_, index) =>
    sandboxSummaryFixture({
      id: rowId(index),
      hostId: hostOf(index),
      ...(index < pods
        ? { kind: "automation", displayName: "Automations" }
        : { displayName: `box-${index}` }),
      state: "awake",
      environmentId: TEAM_ENV,
      createdBy: { userId: "u1", displayName: "Ada" },
      guestConfigured: true,
      lastTransitionAt: now - index * 60_000,
      createdAt: now - 86_400_000,
      lastActivityAt: now - index * 30_000,
      idleMinutes: 30,
    }),
  );
}

function costsOf(rows: readonly SandboxSummary[]): UserSandboxCost {
  return {
    sandboxes: rows.map((row) =>
      sandboxCostFixture({
        sandboxId: row.id,
        state: "awake",
        frozen: false,
        currentRateMillicreditsPerHour: 120,
        todayMillicredits: 50,
      }),
    ),
    awakeBurnMillicreditsPerHour: 1000,
    todayYoursMillicredits: 100,
    todayByEnvironment: [],
  };
}

function descriptor(
  environmentId: string,
  ownerKind: "user" | "organization",
  ownerId: string,
  effectiveRole: "owner" | "admin",
): EnvironmentDescriptorV11 {
  return {
    environmentId,
    ownerKind,
    ownerId,
    roomId: `room-${environmentId}`,
    label: ownerId,
    effectiveRole,
    kind: ownerKind === "user" ? "personal" : "team",
    hostCount: 0,
    providerHandle: `handle-${environmentId}`,
  };
}

interface WorldState {
  rows: SandboxSummary[];
  /** What `host.status` answers; a promise holds the answer. */
  hostStatus: () => unknown;
}

interface World {
  readonly harness: TeamPageHarness;
  readonly binding: FakeSandboxBinding;
  readonly state: WorldState;
  /** Lists a sandbox's host in the directory, with what it answers. */
  readonly addHost: (hostId: string) => void;
  /** Takes it out of the directory, so the app can't connect to it. */
  readonly removeHost: (hostId: string) => void;
}

const ONE_TERMINAL = {
  busy: true,
  busySessionCount: 1,
  sessions: {
    agents: [],
    terminals: [{ sessionId: "t1", name: "build-shell" }],
  },
};

function world(pods: number): World {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  resetNegotiatedManifests();
  const entries = new Map<string, HostDirectoryEntry>();
  const rows = rowsOf(pods);
  const addHost = (hostId: string): void => {
    entries.set(hostId, sandboxHostEntryFixture(hostId, "awake", false));
    recordNegotiatedHostMethods(hostId, ["environment.status", "host.status"]);
  };
  for (const row of rows) addHost(row.hostId);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  const state: WorldState = {
    rows,
    hostStatus: () => ({
      busy: false,
      busySessionCount: 0,
      sessions: { agents: [], terminals: [] },
    }),
  };
  // Every read answers with new objects, as a real response does.
  binding.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      response: { sandboxes: structuredClone(state.rows) },
    }),
  );
  // The team's pods, in slots 1..pods; every read answers new objects.
  binding.auth.getSandboxAutomation.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      automation: {
        // With no pods, no Automations row is listed ahead of the sandboxes.
        available: pods > 0,
        sandbox: null,
        pods: structuredClone(state.rows.slice(0, pods)).map(
          (sandbox, ordinal) => ({
            sandbox,
            ordinal,
            liveShells: 0,
            headroom: 4,
          }),
        ),
      },
    }),
  );
  binding.auth.getTeamEnvironment.mockResolvedValue({
    kind: "ok",
    environmentId: TEAM_ENV,
  });
  Object.assign(binding.auth, {
    getSandboxCatalogue: () =>
      Promise.resolve({ kind: "ok", catalogue: { providers: [] } }),
    getSandboxCosts: () =>
      Promise.resolve({ kind: "ok", costs: costsOf(state.rows) }),
  });
  const harness = mountTeamPage(poolSource("owner"), {
    // Where a sandbox's page is: every sandbox runs the team's settings.
    "environment.host.read": ({ hostId }) => ({
      hostId,
      environment: {
        environmentId: TEAM_ENV,
        ownerKind: "organization" as const,
        ownerId: "team-1",
        roomId: `room-${TEAM_ENV}`,
        label: "team-1",
      },
      explicit: true,
      enrolledByUserId: "u1",
      canUnbind: false,
      sharingGeneration: 1,
    }),
    "environment.host.list": () => ({
      hosts: state.rows.map((row) => ({
        ...reachableHost,
        hostLabel: row.hostId,
        hostId: row.hostId,
        kind: "sandbox" as const,
      })),
    }),
    "host.status": () => state.hostStatus() as never,
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
      }),
    "environment.list": () => ({
      environments: [
        descriptor("env-personal", "user", "u1", "owner"),
        descriptor(TEAM_ENV, "organization", "team-1", "admin"),
      ],
    }),
    "environment.configuration.items": () => ({ items: [] }),
  });
  const directory = teamHostBoundary.directory;
  if (directory === null) throw new Error("no directory");
  const findById = directory.findById.bind(directory);
  directory.findById = (hostId: string) =>
    entries.get(hostId) ?? findById(hostId);
  vi.spyOn(harness.auth, "fetchAuthenticatedUser").mockResolvedValue(
    userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [teamSubscription(100)],
    ),
  );
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: TEAM_ENV },
    defaultPick: PERSONAL_PICK,
  });
  const removeHost = (hostId: string): void => {
    entries.delete(hostId);
  };
  return { harness, binding, state, addHost, removeHost };
}

/** Drive host and React notifications until the observed state arrives. */
async function advanceUntil(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!ready() && Date.now() < deadline) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
  expect(ready()).toBe(true);
}

async function mountPanel(w: World): Promise<void> {
  act(() => {
    render(<SandboxesSettingsPanel />, { wrapper: w.harness.Wrapper });
  });
  await advanceUntil(
    () => screen.queryAllByTestId("sandboxes-row").length === PAGE_ROWS,
  );
}

/**
 * Draws the app root's page-request host beside the panel, over a Settings
 * that records what it is asked to open and is returned.
 */
function mountPageRequestHost(w: World) {
  const openSettings = vi.fn();
  act(() => {
    setSystemTabModalApi(systemTabModalApiFixture(openSettings));
    render(<SandboxPageRequestHost />, { wrapper: w.harness.Wrapper });
  });
  return openSettings;
}

function goToPage(page: number): void {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: `Page ${page}` }));
  });
}

/** The ids of the rows drawn, top to bottom. */
function drawnRows(): (string | null)[] {
  return screen
    .queryAllByTestId("sandboxes-row")
    .map((row) => row.getAttribute("data-sandbox-row"));
}

function queryRow(index: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-sandbox-row="${rowId(index)}"]`,
  );
}

function statusReaders(w: World, method: string): Set<string> {
  return new Set(
    w.harness.messenger.calls
      .filter((call) => call.method === method)
      .map((call) => call.authority.endpoint.hostId),
  );
}

function rowOf(index: number): HTMLElement {
  const row = queryRow(index);
  if (row === null) throw new Error(`no row ${index}`);
  return row;
}

/** How many times a host was asked for `method`, however long ago. */
function readsOf(w: World, method: string, hostId: string): number {
  return w.harness.messenger.calls.filter(
    (call) =>
      call.method === method && call.authority.endpoint.hostId === hostId,
  ).length;
}

function stateOf(index: number): string {
  return within(rowOf(index)).getByTestId("sandboxes-row-state").textContent;
}

/** Opens the row's "⋯" from the keyboard, which needs no timer. */
function openMenu(index: number): HTMLElement {
  const trigger = within(rowOf(index)).getByRole("button", {
    name: `Actions for box-${index}`,
  });
  act(() => trigger.focus());
  act(() => {
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  return screen.getByRole("menu");
}

function nameOf(index: number): HTMLElement {
  return within(rowOf(index)).getByRole("button", { name: `box-${index}` });
}

function menuButtonOf(index: number): HTMLElement {
  return within(rowOf(index)).getByRole("button", {
    name: `Actions for box-${index}`,
  });
}

function tickBoxOf(index: number): HTMLElement {
  return within(rowOf(index)).getByRole("checkbox", {
    name: `Select box-${index}`,
  });
}

function ticked(index: number): boolean {
  return tickBoxOf(index).getAttribute("aria-checked") === "true";
}

function foldOutOf(index: number): HTMLElement | null {
  return within(rowOf(index)).queryByTestId("sandboxes-row-quick-look");
}

function openFoldOutOf(index: number): HTMLElement {
  const foldOut = foldOutOf(index);
  if (foldOut === null) throw new Error(`row ${index} is not folded out`);
  return foldOut;
}

/** Refuses a Resume of the first row for want of $0.21. */
async function refuseResume(w: World, detail: object): Promise<void> {
  w.binding.auth.runSandboxVerb.mockResolvedValue({
    ...refusal(402, "insufficient_credit"),
    reason: "denied",
    shortfallMc: 210,
    ...detail,
  });
  await mountPanel(w);
  click(within(openMenu(0)).getByRole("menuitem", { name: "Resume" }));
  await advanceUntil(() => stateOf(0) === "Couldn't resume");
  pressRow(0);
}

/** Any text that names `part`. */
function containing(part: string): unknown {
  return expect.stringContaining(part);
}

function moreInHostsOf(index: number): HTMLElement {
  return within(openFoldOutOf(index)).getByRole("button", {
    name: "More in Hosts",
  });
}

/** As a browser does for the button it presses: focus, then the click. */
function pressButton(button: HTMLElement): void {
  act(() => button.focus());
  click(button);
}

/** Presses the row on what it says, away from its name and its "⋯". */
function pressRow(index: number): void {
  act(() => {
    fireEvent.click(within(rowOf(index)).getByTestId("sandboxes-row-state"));
  });
}

function click(element: HTMLElement): void {
  act(() => {
    fireEvent.click(element);
  });
}

function textsOfList(container: HTMLElement): (string | null)[] {
  return within(container)
    .queryAllByRole("listitem")
    .map((item) => item.textContent);
}

/** A suspended row whose paused session is lost within the week. */
function losingSession(w: World, index: number): void {
  w.state.rows = w.state.rows.map((row) =>
    row.id === rowId(index)
      ? {
          ...row,
          state: "suspended",
          suspendedSessionEndsAt: Date.now() + 2 * 86_400_000,
        }
      : row,
  );
}

function openSuspend(index: number): void {
  const item = within(openMenu(index)).getByRole("menuitem", {
    name: "Suspend",
  });
  act(() => {
    fireEvent.click(item);
  });
}

/** A sandbox the next list read adds, sorting ahead of every other row. */
function joinNewest(w: World): string {
  const created = "sbx_new";
  w.addHost(`host-${created}`);
  w.state.rows = [
    ...w.state.rows,
    {
      ...w.state.rows[0],
      id: created,
      hostId: `host-${created}`,
      displayName: "newest",
      lastActivityAt: Date.now() + 60_000,
    },
  ];
  return created;
}

/** Sends the open Suspend confirmation; the verb is then in flight. */
async function confirmSuspend(w: World): Promise<void> {
  const confirm = screen.getByTestId("sandbox-confirm-suspend-action");
  act(() => {
    fireEvent.click(confirm);
  });
  await advanceUntil(() => w.binding.auth.runSandboxVerb.mock.calls.length > 0);
  expect(w.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
}

async function suspendRow(w: World, index: number): Promise<void> {
  openSuspend(index);
  await confirmSuspend(w);
}

/** Sends the row's Destroy, with its name typed where the dialog asks. */
async function destroyFromMenu(index: number): Promise<void> {
  await chooseFromMenu(index, "Destroy");
  destroyInDialog(index);
}

/** Answers the open Destroy question, with the row's name typed if asked. */
function destroyInDialog(index: number): void {
  const dialog =
    screen.queryByRole("alertdialog") ?? screen.getByRole("dialog");
  const typed = within(dialog).queryByRole("textbox");
  if (typed !== null) {
    act(() => {
      fireEvent.change(typed, { target: { value: `box-${index}` } });
    });
  }
  click(within(dialog).getByRole("button", { name: "Destroy" }));
}

/** Leaves the next Suspend unanswered until the returned function is called. */
function holdSuspend(w: World): () => Promise<void> {
  const held = Promise.withResolvers<never>();
  w.binding.auth.runSandboxVerb.mockImplementation(() => held.promise);
  return async () => {
    await act(async () => {
      held.resolve({ kind: "ok", settled: true, state: "suspended" } as never);
      await held.promise;
    });
  };
}

function listAllAs(w: World, state: SandboxSummary["state"]): void {
  w.state.rows = w.state.rows.map((row) => ({ ...row, state }));
}

function listRowWith(
  w: World,
  index: number,
  change: Partial<SandboxSummary>,
): void {
  w.state.rows = w.state.rows.map((row) =>
    row.id === rowId(index) ? { ...row, ...change } : row,
  );
}

function listRowAs(
  w: World,
  index: number,
  state: SandboxSummary["state"],
): void {
  listRowWith(w, index, { state });
}

/** Has the row's Suspend refused as busy, which offers "Suspend anyway". */
async function refuseSuspendAsBusy(w: World, index: number): Promise<void> {
  w.binding.auth.runSandboxVerb.mockResolvedValue({
    ...refusal(409, "sandbox_busy"),
    forceSuspendSupported: true,
  });
  await suspendRow(w, index);
  await advanceUntil(() => stateOf(index) === "Couldn't suspend");
}

/** Lets a closed menu or dialog hand focus back, which it does a tick later. */
async function focusReturned(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

/** Opens a dialog from the row's menu, once the menu is done with focus. */
async function chooseFromMenu(
  index: number,
  name: string,
): Promise<HTMLElement> {
  const item = within(openMenu(index)).getByRole("menuitem", { name });
  act(() => {
    fireEvent.click(item);
  });
  await focusReturned();
  return screen.queryByRole("alertdialog") ?? screen.getByRole("dialog");
}

async function closeWithEscape(dialog: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.keyDown(dialog, { key: "Escape" });
  });
  await advanceUntil(() => !dialog.isConnected);
  await focusReturned();
}

/** Wait for the list's queued observer notifications before counting renders. */
async function readList(w: World): Promise<void> {
  let delivered = false;
  await act(async () => {
    await w.harness.queryClient.refetchQueries({
      queryKey: sandboxQueryKeys.list(w.binding.auth, "u1"),
      exact: true,
    });
    notifyManager.schedule(() => {
      delivered = true;
    });
  });
  await advanceUntil(() => delivered);
}

function isHostStatus(query: Query): boolean {
  return query.queryKey.includes("host.status");
}

/** Has the list start with an Automations row that has not started. */
function listUnstartedAutomations(w: World): void {
  w.binding.auth.getSandboxAutomation.mockResolvedValue({
    kind: "ok",
    automation: { available: true, sandbox: null, pods: [] },
  });
}

/** Asks every host for its sessions again. */
async function readHosts(w: World): Promise<void> {
  await act(async () => {
    await w.harness.queryClient.refetchQueries({ predicate: isHostStatus });
  });
}

/** Has every host report a chat, "Planner", and four terminals. */
function listFiveSessions(w: World): void {
  w.state.hostStatus = () => ({
    busy: true,
    busySessionCount: 5,
    sessions: {
      agents: [agentSessionFixture({})],
      terminals: ["one", "two", "three", "four"].map((session) =>
        terminalSessionFixture({ sessionId: session, name: session }),
      ),
    },
  });
}

/** Every row has asked its host for its settings: the page has settled. */
async function everyRowRead(w: World): Promise<void> {
  await advanceUntil(() => {
    const readers = statusReaders(w, "environment.status");
    return w.state.rows.every((row) => readers.has(row.hostId));
  });
}

describe("Settings › Sandboxes with a long list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSandboxesPage();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mocks.binding = null;
    mocks.rowRenders.clear();
    mocks.toastSuccess.mockClear();
    useSettingsSearchStore.setState({ pendingReveal: null });
    clearSandboxPageRequest();
    setSystemTabModalApi(null);
    useHostsPageStore.getState().reset();
    resetPrimaryFocusCoordinatorForTests();
    resetSandboxesPage();
    vi.useRealTimers();
  });

  it("re-renders no row for a list read of the same rows, and only the row that changed", async () => {
    const w = world(0);
    await mountPanel(w);
    await everyRowRead(w);

    mocks.rowRenders.clear();
    await readList(w);
    expect([...mocks.rowRenders.keys()]).toEqual([]);

    w.state.rows = [...w.state.rows].reverse();
    await readList(w);
    expect([...mocks.rowRenders.keys()]).toEqual([]);

    w.state.rows = w.state.rows.map((row) =>
      row.id === rowId(5) ? { ...row, displayName: "renamed" } : row,
    );
    await readList(w);
    expect(screen.getByText("renamed")).toBeTruthy();
    expect([...mocks.rowRenders.keys()]).toEqual([rowId(5)]);
  });

  it("re-renders no team pod row for a list read of the same rows", async () => {
    const w = world(2);
    await mountPanel(w);
    await everyRowRead(w);
    await advanceUntil(
      () =>
        within(rowOf(1)).getByTestId("sandboxes-row-name").textContent ===
        "Automations (Pod 2)",
    );

    mocks.rowRenders.clear();
    await readList(w);
    expect([...mocks.rowRenders.keys()]).toEqual([]);
  });

  it("re-renders no row that still matches after a keystroke in search", async () => {
    const w = world(0);
    await mountPanel(w);
    await everyRowRead(w);

    mocks.rowRenders.clear();
    act(() => {
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "box" },
      });
    });
    expect(screen.getAllByTestId("sandboxes-row")).toHaveLength(PAGE_ROWS);
    expect(
      screen.getByRole("navigation", { name: "Pages" }).parentElement
        ?.textContent,
    ).toContain(`of ${ROWS} sandboxes`);
    expect([...mocks.rowRenders.keys()]).toEqual([]);
  });

  it("keeps polling the host of a row on another page and shows its latest answer there", async () => {
    const w = world(0);
    const far = ROWS - 1;
    w.state.hostStatus = () => ONE_TERMINAL;
    await mountPanel(w);
    goToPage(LAST_PAGE);
    await advanceUntil(() => stateOf(far) === "1 session running");

    goToPage(1);
    expect(queryRow(far)).toBeNull();
    const before = readsOf(w, "host.status", hostOf(far));
    w.state.hostStatus = () => ({
      busy: false,
      busySessionCount: 0,
      sessions: { agents: [], terminals: [] },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await advanceUntil(() => readsOf(w, "host.status", hostOf(far)) > before);

    goToPage(LAST_PAGE);
    await advanceUntil(() => stateOf(far) === "Nothing running");
  });

  it("keeps polling the host of a row the search hides", async () => {
    const w = world(0);
    const hidden = ROWS - 1;
    await mountPanel(w);
    await everyRowRead(w);
    act(() => {
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "box-1" },
      });
    });
    expect(
      document.querySelector(`[data-sandbox-row="${rowId(hidden)}"]`),
    ).toBeNull();

    await advanceUntil(() => statusReaders(w, "host.status").size === ROWS);
    const before = readsOf(w, "host.status", hostOf(hidden));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await advanceUntil(
      () => readsOf(w, "host.status", hostOf(hidden)) > before,
    );
  });

  it("says a Suspend settled while its row is on another page", async () => {
    const w = world(0);
    const settle = holdSuspend(w);
    await mountPanel(w);
    await everyRowRead(w);
    await suspendRow(w, 0);

    goToPage(2);
    expect(queryRow(0)).toBeNull();
    await settle();
    await advanceUntil(() => mocks.toastSuccess.mock.calls.length > 0);
    expect(mocks.toastSuccess.mock.calls).toEqual([["Suspended box-0"]]);
  });

  it("keeps a failed Suspend's lines and its Retry on the row after six minutes on another page", async () => {
    const w = world(0);
    w.binding.auth.runSandboxVerb.mockImplementation(() =>
      Promise.resolve({ kind: "network-error", detail: "no route" } as never),
    );
    await mountPanel(w);
    await everyRowRead(w);
    await suspendRow(w, 0);
    await advanceUntil(() => stateOf(0) === "Couldn't suspend");
    const reference = within(rowOf(0)).getByTestId(
      "sandboxes-row-next",
    ).textContent;
    expect(reference).toMatch(/^SBX-\d{4}$/);

    goToPage(2);
    expect(queryRow(0)).toBeNull();
    // Expire the mutation collection window without settling every unrelated
    // host poll between ticks. The polling test above drives those answers.
    act(() => {
      vi.advanceTimersByTime(6 * 60_000);
    });
    goToPage(1);
    await advanceUntil(() => stateOf(0) === "Couldn't suspend");
    expect(within(rowOf(0)).getByTestId("sandboxes-row-next").textContent).toBe(
      reference,
    );
    expect(menuLines(openMenu(0))[0]).toBe("Retry suspend");
  });

  it("keeps an open Suspend confirmation when a link takes the list to another page", async () => {
    const w = world(0);
    holdSuspend(w);
    await mountPanel(w);
    await everyRowRead(w);
    openSuspend(0);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("sandboxes", sandboxSettingsRowAnchor(rowId(25)));
    });
    await advanceUntil(() => queryRow(25) !== null);
    expect(queryRow(0)).toBeNull();

    await confirmSuspend(w);
    expect(w.binding.auth.runSandboxVerb.mock.calls[0].slice(0, 2)).toEqual([
      rowId(0),
      "suspend",
    ]);
  });

  it("keeps a row in its place while its Suspend is in flight, then moves it to where it sorts", async () => {
    const w = world(0);
    const settle = holdSuspend(w);
    await mountPanel(w);
    await everyRowRead(w);
    await suspendRow(w, 3);

    listRowAs(w, 3, "suspending");
    const created = joinNewest(w);
    await readList(w);
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 3, 2, 4, 5, 6, 7, 8].map(rowId),
    ]);

    listRowAs(w, 3, "suspended");
    await settle();
    await readList(w);
    await advanceUntil(() => queryRow(3) === null);
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 2, 4, 5, 6, 7, 8, 9].map(rowId),
    ]);
    // The new sandbox starts a page of its own, for the row sorted last.
    goToPage(LAST_PAGE + 1);
    expect(drawnRows()).toEqual([rowId(3)]);
  });

  it("keeps a row whose menu is open on the page until the menu is closed", async () => {
    const w = world(0);
    await mountPanel(w);
    await everyRowRead(w);
    const last = PAGE_ROWS - 1;
    const menu = openMenu(last);

    const created = joinNewest(w);
    await readList(w);
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 2, 3, 4, 5, 6, 7, last].map(rowId),
    ]);
    expect(screen.getByRole("menu")).toBe(menu);

    act(() => {
      fireEvent.keyDown(menu, { key: "Escape" });
    });
    await advanceUntil(() => queryRow(last) === null);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(rowId),
    ]);
    goToPage(2);
    expect(drawnRows()[0]).toBe(rowId(last));
  });

  it("opens no menu and takes no focus when a row that had nothing to offer has again", async () => {
    const w = world(0);
    listAllAs(w, "suspended");
    await mountPanel(w);
    openMenu(0);

    listRowAs(w, 0, "resuming");
    await readList(w);
    expect(screen.queryByRole("menu")).toBeNull();
    const search = screen.getByTestId("sandboxes-search");
    act(() => search.focus());

    listRowAs(w, 0, "awake");
    await readList(w);
    await advanceUntil(() => stateOf(0) !== "Resuming…");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("lets go of a row whose open menu is left with nothing to offer", async () => {
    const w = world(0);
    // The one row asleep sorts last; waking, it sorts among the awake rows.
    const woken = PAGE_ROWS - 1;
    listRowAs(w, woken, "suspended");
    await mountPanel(w);
    goToPage(LAST_PAGE);
    openMenu(woken);

    listRowAs(w, woken, "resuming");
    await readList(w);
    await advanceUntil(() => queryRow(woken) === null);
    goToPage(1);
    expect(drawnRows()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, woken].map(rowId));
  });

  it("shows a row's menu closed when the list comes back to its page", async () => {
    const w = world(0);
    await mountPanel(w);
    await everyRowRead(w);
    openMenu(0);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("sandboxes", sandboxSettingsRowAnchor(rowId(25)));
    });
    await advanceUntil(() => queryRow(25) !== null);
    expect(queryRow(0)).toBeNull();

    goToPage(1);
    expect(queryRow(0)).not.toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    { choice: "Resume", state: "suspended" },
    { choice: "Suspend", state: "awake" },
  ] as const)(
    "keeps a row in its place when $choice is chosen from its open menu",
    async ({ choice, state }) => {
      const w = world(0);
      listAllAs(w, state);
      holdSuspend(w);
      await mountPanel(w);
      const last = PAGE_ROWS - 1;
      const menu = openMenu(last);
      const created = joinNewest(w);
      await readList(w);
      const held = [created, ...[0, 1, 2, 3, 4, 5, 6, 7, last].map(rowId)];
      expect(drawnRows()).toEqual(held);

      act(() => {
        fireEvent.click(within(menu).getByRole("menuitem", { name: choice }));
      });
      expect(drawnRows()).toEqual(held);

      if (choice === "Suspend") await confirmSuspend(w);
      else {
        await advanceUntil(
          () => w.binding.auth.runSandboxVerb.mock.calls.length > 0,
        );
      }
      await readList(w);
      expect(drawnRows()).toEqual(held);
    },
  );

  it.each<{
    readonly item: string;
    readonly listed: Partial<SandboxSummary>;
    readonly refused: boolean;
  }>([
    { item: "Stop", listed: {}, refused: false },
    { item: "Destroy", listed: {}, refused: false },
    { item: "Idle settings…", listed: {}, refused: false },
    { item: "Keep this sandbox", listed: { burst: true }, refused: false },
    { item: "Suspend anyway", listed: {}, refused: true },
    { item: "Destroy", listed: { state: "failed" }, refused: false },
  ])(
    "puts focus back on the row's menu button when $item is closed ($listed)",
    async ({ item, listed, refused }) => {
      const w = world(0);
      listRowWith(w, 0, listed);
      await mountPanel(w);
      // A row that is not awake sorts behind the awake ones.
      if (queryRow(0) === null) goToPage(LAST_PAGE);
      if (refused) await refuseSuspendAsBusy(w, 0);
      const trigger = within(rowOf(0)).getByRole("button", {
        name: "Actions for box-0",
      });

      await closeWithEscape(await chooseFromMenu(0, item));

      expect(document.activeElement).toBe(trigger);
    },
  );

  it("leaves focus off the menu button when another part of the app has asked for it", async () => {
    const w = world(0);
    await mountPanel(w);
    const trigger = within(rowOf(0)).getByRole("button", {
      name: "Actions for box-0",
    });
    const dialog = await chooseFromMenu(0, "Stop");

    act(() => {
      requestPrimaryFocus({ kind: "composer", surfaceId: "elsewhere" });
    });
    await closeWithEscape(dialog);

    expect(document.activeElement).not.toBe(trigger);
  });

  it("keeps a failed row whose menu is open on the page until the menu is closed", async () => {
    const w = world(0);
    listAllAs(w, "failed");
    await mountPanel(w);
    const last = PAGE_ROWS - 1;
    const menu = openMenu(last);

    const created = joinNewest(w);
    await readList(w);
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 2, 3, 4, 5, 6, 7, last].map(rowId),
    ]);

    act(() => {
      fireEvent.keyDown(menu, { key: "Escape" });
    });
    await advanceUntil(() => queryRow(last) === null);
  });

  it("keeps a row on the page while its Suspend anyway confirmation is open", async () => {
    const w = world(0);
    await mountPanel(w);
    await everyRowRead(w);
    const last = PAGE_ROWS - 1;
    await refuseSuspendAsBusy(w, last);
    const dialog = await chooseFromMenu(last, "Suspend anyway");

    const created = joinNewest(w);
    await readList(w);
    expect(drawnRows()).toEqual([
      created,
      ...[0, 1, 2, 3, 4, 5, 6, 7, last].map(rowId),
    ]);

    await closeWithEscape(dialog);
    await advanceUntil(() => queryRow(last) === null);
  });

  it("keeps a row under Awake until its own Suspend settles", async () => {
    const w = world(0);
    const settle = holdSuspend(w);
    await mountPanel(w);
    await everyRowRead(w);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Awake/ }));
    });
    await suspendRow(w, 0);

    listRowAs(w, 0, "suspending");
    await readList(w);
    expect(screen.getByRole("button", { name: /^Awake/ }).textContent).toBe(
      `Awake${ROWS - 1}`,
    );
    expect(drawnRows()[0]).toBe(rowId(0));

    listRowAs(w, 0, "suspended");
    await settle();
    await readList(w);
    await advanceUntil(() => queryRow(0) === null);
    expect(drawnRows()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(rowId));
  });

  describe("folding a row out", () => {
    it("folds out on a press and back in on a second, and its name says which", async () => {
      const w = world(0);
      await mountPanel(w);
      expect(nameOf(0).getAttribute("aria-expanded")).toBe("false");
      expect(nameOf(0).getAttribute("aria-controls")).toBeNull();

      pressRow(0);
      expect(nameOf(0).getAttribute("aria-expanded")).toBe("true");
      expect(nameOf(0).getAttribute("aria-controls")).toBe(openFoldOutOf(0).id);

      pressRow(0);
      expect(foldOutOf(0)).toBeNull();
      expect(nameOf(0).getAttribute("aria-expanded")).toBe("false");
      expect(nameOf(0).getAttribute("aria-controls")).toBeNull();
    });

    it("folds out once for Enter on the row's name", async () => {
      const w = world(0);
      await mountPanel(w);
      const user = userEvent.setup({
        advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      });
      act(() => nameOf(0).focus());

      // Testing Library waits a timer tick after the keys, on this clock too.
      await Promise.all([
        user.keyboard("{Enter}"),
        act(() => vi.advanceTimersByTimeAsync(10)),
      ]);

      expect(nameOf(0).getAttribute("aria-expanded")).toBe("true");
      expect(foldOutOf(0)).not.toBeNull();
    });

    it("stays as it is for a press on its menu button or on an item of the menu", async () => {
      const w = world(0);
      await mountPanel(w);

      click(menuButtonOf(0));
      expect(foldOutOf(0)).toBeNull();

      click(within(openMenu(0)).getByRole("menuitem", { name: "Rename" }));
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(document.querySelector("[aria-expanded=true]")).toBeNull();
      expect(screen.queryByTestId("sandboxes-row-quick-look")).toBeNull();
    });

    it("stays folded in for a press on its menu button while that is dimmed", async () => {
      const w = world(0);
      holdSuspend(w);
      await mountPanel(w);
      await suspendRow(w, 0);
      expect(menuButtonOf(0).getAttribute("aria-disabled")).toBe("true");

      click(menuButtonOf(0));

      expect(foldOutOf(0)).toBeNull();
    });

    it("keeps an open row open when it is ticked, and a ticked row ticked when it is folded in", async () => {
      const w = world(0);
      await mountPanel(w);
      pressRow(0);
      expect(ticked(0)).toBe(false);

      click(tickBoxOf(0));
      expect(ticked(0)).toBe(true);
      expect(foldOutOf(0)).not.toBeNull();

      pressRow(0);
      expect(ticked(0)).toBe(true);
      expect(foldOutOf(0)).toBeNull();
    });

    it("folds the open row in when another is opened", async () => {
      const w = world(0);
      await mountPanel(w);
      pressRow(0);

      pressRow(1);

      expect(foldOutOf(0)).toBeNull();
      expect(foldOutOf(1)).not.toBeNull();
    });

    it("keeps an open row in its place when it would sort elsewhere, until it is folded in", async () => {
      const w = world(0);
      await mountPanel(w);
      pressRow(3);

      listRowAs(w, 3, "suspended");
      const created = joinNewest(w);
      await readList(w);
      expect(drawnRows()).toEqual([
        created,
        ...[0, 1, 3, 2, 4, 5, 6, 7, 8].map(rowId),
      ]);

      pressRow(3);
      expect(drawnRows()).toEqual([
        created,
        ...[0, 1, 2, 4, 5, 6, 7, 8, 9].map(rowId),
      ]);
    });

    it("keeps an open row under a segment it no longer matches, until it is folded in", async () => {
      const w = world(0);
      await mountPanel(w);
      click(screen.getByRole("button", { name: /^Awake/ }));
      pressRow(0);

      listRowAs(w, 0, "suspended");
      await readList(w);
      expect(screen.getByRole("button", { name: /^Awake/ }).textContent).toBe(
        `Awake${ROWS - 1}`,
      );
      expect(drawnRows()[0]).toBe(rowId(0));

      pressRow(0);
      expect(drawnRows()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(rowId));
    });

    it("lists three sessions, named ones first, and on Show all every one the row counts", async () => {
      const w = world(0);
      const terminals = ["one", "two", "three", "four"];
      w.state.hostStatus = () => ({
        busy: true,
        busySessionCount: 6,
        sessions: {
          agents: [agentSessionFixture({ name: null })],
          terminals: [
            terminalSessionFixture({ sessionId: "unnamed", name: null }),
            ...terminals.map((name) =>
              terminalSessionFixture({ sessionId: name, name }),
            ),
          ],
        },
      });
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "6 sessions running");
      pressRow(0);
      expect(textsOfList(openFoldOutOf(0))).toEqual(
        ["one", "two", "three"].map(containing),
      );

      click(
        within(openFoldOutOf(0)).getByRole("button", { name: "Show all 6" }),
      );

      expect(textsOfList(openFoldOutOf(0))).toEqual([
        ...terminals.map(containing),
        "Agent",
        "Terminal",
      ]);
      expect(
        within(openFoldOutOf(0)).getByRole("button", {
          name: "More in Hosts",
        }),
      ).toBeTruthy();
    });

    it("lists a terminal the host sends no name for by its kind", async () => {
      const w = world(0);
      w.state.hostStatus = () => ({
        busy: true,
        busySessionCount: 1,
        sessions: {
          agents: [],
          terminals: [terminalSessionFixture({ sessionId: "t1", name: null })],
        },
      });
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "1 session running");

      pressRow(0);

      expect(textsOfList(openFoldOutOf(0))).toEqual(["Terminal"]);
    });

    it("offers only More in Hosts for a row with nothing running", async () => {
      const w = world(0);
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "Nothing running");

      pressRow(0);

      expect(openFoldOutOf(0).textContent).toBe("More in Hosts");
      expect(within(openFoldOutOf(0)).queryByRole("list")).toBeNull();
      expect(within(openFoldOutOf(0)).getAllByRole("button")).toHaveLength(1);
    });

    it("says what a row needs in place of its sessions, and its fix sends what the menu sends", async () => {
      const w = world(0);
      w.state.hostStatus = () => ONE_TERMINAL;
      w.binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(409, "a_refusal_with_no_words"),
      );
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "1 session running");
      pressRow(0);
      expect(textsOfList(openFoldOutOf(0))).toEqual([
        expect.stringContaining("build-shell"),
      ]);

      await suspendRow(w, 0);
      await advanceUntil(() => stateOf(0) === "Couldn't suspend");

      expect(openFoldOutOf(0).textContent).toContain(
        "Suspend did not finish, so this sandbox is still awake.",
      );
      expect(textsOfList(openFoldOutOf(0))).toEqual([]);
      click(
        within(openFoldOutOf(0)).getByRole("button", { name: "Retry suspend" }),
      );
      await advanceUntil(
        () => w.binding.auth.runSandboxVerb.mock.calls.length === 2,
      );
      expect(w.binding.auth.runSandboxVerb.mock.calls[1].slice(0, 2)).toEqual([
        rowId(0),
        "suspend",
      ]);
    });

    it("says no refusal while a Suspend asked about its open terminal goes through", async () => {
      const w = world(0);
      const open = {
        ...ONE_TERMINAL,
        busyBreakdown: {
          workingAgents: 0,
          activeTerminalAgents: 0,
          busyTerminals: 1,
          shells: 0,
          scheduledWakes: 0,
        },
      };
      w.state.hostStatus = () => open;
      const { runSandboxVerb } = w.binding.auth;
      runSandboxVerb.mockResolvedValueOnce({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "1 session running");
      pressRow(0);
      openSuspend(0);
      const status = Promise.withResolvers<unknown>();
      w.state.hostStatus = () => status.promise;
      const asked = readsOf(w, "host.status", hostOf(0));

      click(screen.getByRole("button", { name: "Suspend anyway" }));
      await advanceUntil(() => readsOf(w, "host.status", hostOf(0)) > asked);
      const said = [openFoldOutOf(0).textContent];

      const settle = holdSuspend(w);
      await act(async () => {
        status.resolve(open);
        await status.promise;
      });
      await advanceUntil(() => runSandboxVerb.mock.calls.length === 2);
      said.push(openFoldOutOf(0).textContent);
      expect(stateOf(0)).toBe("Suspending…");

      listRowAs(w, 0, "suspended");
      await settle();
      await readList(w);
      said.push(openFoldOutOf(0).textContent);

      expect(stateOf(0)).toBe("Suspended");
      expect(said).toEqual([
        "build-shellMore in Hosts",
        "build-shellMore in Hosts",
        "More in Hosts",
      ]);
    });

    it("says a Suspend was refused because the sandbox is in use", async () => {
      const w = world(0);
      w.binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(409, "sandbox_busy"),
      );
      await mountPanel(w);
      await suspendRow(w, 0);
      await advanceUntil(() => stateOf(0) === "Couldn't suspend");

      pressRow(0);

      expect(
        within(openFoldOutOf(0)).getByText(
          "It's in use (an agent turn or a running shell), so it stays awake.",
        ),
      ).toBeTruthy();
    });

    it("says the failure its row shows: an older one that still holds, then none", async () => {
      const w = world(0);
      const inUse =
        "It's in use (an agent turn or a running shell), so it stays awake.";
      w.binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(409, "sandbox_busy"),
      );
      w.binding.auth.destroySandbox.mockResolvedValue(
        refusal(500, "provider_unavailable"),
      );
      await mountPanel(w);
      await suspendRow(w, 0);
      await advanceUntil(() => stateOf(0) === "Couldn't suspend");
      pressRow(0);

      // Pressed on the way to suspended, so its failure belongs there.
      listRowAs(w, 0, "suspending");
      await readList(w);
      await destroyFromMenu(0);
      await advanceUntil(
        () =>
          w.harness.queryClient.getMutationCache().findAll({ status: "error" })
            .length === 2,
      );
      expect(openFoldOutOf(0).textContent).not.toContain(inUse);

      listRowAs(w, 0, "awake");
      await readList(w);
      expect(stateOf(0)).toBe("Couldn't suspend");
      expect(openFoldOutOf(0).textContent).toContain(inUse);

      listRowAs(w, 0, "suspended");
      await readList(w);
      listRowAs(w, 0, "awake");
      await readList(w);
      expect(stateOf(0)).not.toBe("Couldn't suspend");
      expect(openFoldOutOf(0).textContent).not.toContain(inUse);
    });

    it("says how short a team is when its credits refuse a Resume, naming the team", async () => {
      const w = world(0);
      listAllAs(w, "suspended");

      await refuseResume(w, { creditSource: "team" });

      expect(
        within(openFoldOutOf(0)).getByText(
          "acme's credits are short $0.21. $0.21 more wakes it for an hour.",
        ),
      ).toBeTruthy();
    });

    it("says the server's own sentence for a credit refusal that carries one", async () => {
      const w = world(0);
      listAllAs(w, "suspended");
      const seatWaiting =
        "Your seat on this team is waiting on payment. You can use team credits once the payment goes through.";

      await refuseResume(w, {
        creditSource: "team-allowance",
        message: seatWaiting,
      });

      expect(within(openFoldOutOf(0)).getByText(seatWaiting)).toBeTruthy();
    });

    it("says how short the person is when their own credits refuse a Resume, and offers to add some", async () => {
      const w = world(0);
      useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      w.state.rows = w.state.rows.map((row) => ({
        ...row,
        state: "suspended",
        // A person's own sandbox names no member who started it.
        environmentId: "env-personal",
        createdBy: null,
      }));

      await refuseResume(w, { creditSource: "personal" });

      expect(
        within(openFoldOutOf(0)).getByText(
          "Your credits are short $0.21. $0.21 more wakes it for an hour.",
        ),
      ).toBeTruthy();
      expect(
        within(openFoldOutOf(0))
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Add credits ↗", "More in Hosts"]);

      pressButton(
        within(openFoldOutOf(0)).getByRole("button", { name: "Add credits ↗" }),
      );

      expect(
        within(openFoldOutOf(0))
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Retry resume", "More in Hosts"]);
    });

    it.each([
      {
        refused: "out of credits, to someone who can buy",
        answer: refusal(402, "sandbox_frozen"),
        says: "This sandbox is out of credits. Add credits to wake it.",
      },
      {
        refused: "while the sandbox was changing state",
        answer: refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
        says: "Resume did not finish, so this sandbox is still suspended.",
      },
    ])("words a Resume refused $refused", async ({ answer, says }) => {
      const w = world(0);
      listAllAs(w, "suspended");
      w.binding.auth.runSandboxVerb.mockResolvedValue(answer);
      await mountPanel(w);
      click(within(openMenu(0)).getByRole("menuitem", { name: "Resume" }));
      await advanceUntil(() => stateOf(0) === "Couldn't resume");

      pressRow(0);

      await advanceUntil(
        () => within(openFoldOutOf(0)).queryByText(says) !== null,
      );
    });

    it("dims the fix while its action is in flight, and does not run it again", async () => {
      const w = world(0);
      w.removeHost(hostOf(0));
      holdSuspend(w);
      await mountPanel(w);
      await advanceUntil(() => stateOf(0) === "Can't connect");
      pressRow(0);
      const fix = within(openFoldOutOf(0)).getByRole("button", {
        name: "Stop",
      });
      expect(fix.getAttribute("aria-disabled")).toBe("false");

      click(fix);
      click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Stop",
        }),
      );
      await advanceUntil(() => screen.queryByRole("dialog") === null);

      await advanceUntil(() => fix.getAttribute("aria-disabled") === "true");
      click(fix);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("sends a failed create again from its fold-out's Retry", async () => {
      const w = world(0);
      listAllAs(w, "failed");
      await mountPanel(w);
      pressRow(0);

      click(within(openFoldOutOf(0)).getByRole("button", { name: "Retry" }));

      await advanceUntil(
        () => w.binding.auth.createSandbox.mock.calls.length > 0,
      );
      expect(w.binding.auth.createSandbox.mock.calls[0]).toContainEqual(
        expect.objectContaining({ displayName: "box-0" }),
      );
    });

    it.each([
      { state: "awake", from: "the fold-out" },
      { state: "awake", from: "the menu" },
      { state: "failed", from: "the fold-out" },
      { state: "failed", from: "the menu" },
    ] as const)(
      "asks before Retry destroy from $from of a row that is $state, and sends once on the answer",
      async ({ state, from }) => {
        const w = world(0);
        if (state === "failed") {
          // An agent's: no Retry create, so its only fix is Retry destroy.
          w.state.rows = w.state.rows.map((row) => ({
            ...row,
            state,
            burst: true,
          }));
        }
        const { destroySandbox } = w.binding.auth;
        destroySandbox.mockResolvedValueOnce(
          refusal(500, "provider_unavailable"),
        );
        await mountPanel(w);
        await destroyFromMenu(0);
        await advanceUntil(() => stateOf(0) === "Couldn't destroy");

        if (from === "the menu") {
          await chooseFromMenu(0, "Retry destroy");
        } else {
          pressRow(0);
          pressButton(
            within(openFoldOutOf(0)).getByRole("button", {
              name: "Retry destroy",
            }),
          );
        }
        await focusReturned();
        expect(destroySandbox).toHaveBeenCalledTimes(1);

        destroyInDialog(0);
        await advanceUntil(() => destroySandbox.mock.calls.length > 1);
        await focusReturned();
        expect(destroySandbox).toHaveBeenCalledTimes(2);
      },
    );

    it("drops a failed create's Destroy failure while the sandbox updates, and gives the row its fix's focus", async () => {
      const w = world(0);
      // An agent's: no Retry create, so its only fix is the failed Destroy's.
      w.state.rows = w.state.rows.map((row) => ({
        ...row,
        state: "failed",
        burst: true,
      }));
      w.binding.auth.destroySandbox.mockResolvedValue(
        refusal(500, "provider_unavailable"),
      );
      await mountPanel(w);
      await destroyFromMenu(0);
      await advanceUntil(() => stateOf(0) === "Couldn't destroy");
      pressRow(0);
      const fix = within(openFoldOutOf(0)).getByRole("button", {
        name: "Retry destroy",
      });
      act(() => fix.focus());

      w.state.rows = w.state.rows.map((row) => ({ ...row, updating: true }));
      await readList(w);

      expect(stateOf(0)).not.toBe("Couldn't destroy");
      expect(fix.isConnected).toBe(false);
      expect(document.activeElement).toBe(nameOf(0));
    });

    it.each([
      { from: "its sessions", to: "a need" },
      { from: "a need", to: "its sessions" },
    ] as const)(
      "keeps focus on More in Hosts when a row goes by itself from $from to $to",
      async ({ from }) => {
        const w = world(0);
        if (from === "a need") losingSession(w, 0);
        await mountPanel(w);
        if (from === "a need") goToPage(LAST_PAGE);
        pressRow(0);
        const link = moreInHostsOf(0);
        act(() => link.focus());

        if (from === "a need") listRowAs(w, 0, "awake");
        else losingSession(w, 0);
        await readList(w);

        expect(openFoldOutOf(0).textContent.includes("will be lost")).toBe(
          from === "its sessions",
        );
        expect(document.activeElement).toBe(link);
      },
    );

    it.each([
      { name: "Planner", change: "a need takes its place" },
      { name: "Show all 5", change: "a need takes its place" },
      { name: "Show all 5", change: "the row starts suspending" },
      { name: "Planner", change: "its session ends and others stay" },
    ] as const)(
      "gives the row the focus of $name when $change",
      async ({ name, change }) => {
        const w = world(0);
        listFiveSessions(w);
        await mountPanel(w);
        pressRow(0);
        await advanceUntil(() => textsOfList(openFoldOutOf(0)).length > 0);
        const part = within(openFoldOutOf(0)).getByRole("button", { name });
        act(() => part.focus());

        switch (change) {
          case "a need takes its place":
            losingSession(w, 0);
            await readList(w);
            break;
          case "the row starts suspending":
            listRowAs(w, 0, "suspending");
            await readList(w);
            break;
          case "its session ends and others stay":
            w.state.hostStatus = () => ONE_TERMINAL;
            await readHosts(w);
            await advanceUntil(() => !part.isConnected);
            expect(textsOfList(openFoldOutOf(0))).toHaveLength(1);
        }

        expect(part.isConnected).toBe(false);
        expect(document.activeElement).toBe(nameOf(0));
      },
    );

    it("takes no focus when a part of the fold-out that has none goes", async () => {
      const w = world(0);
      listFiveSessions(w);
      await mountPanel(w);
      pressRow(0);
      await advanceUntil(() => textsOfList(openFoldOutOf(0)).length > 0);

      losingSession(w, 0);
      await readList(w);

      expect(textsOfList(openFoldOutOf(0))).toEqual([]);
      expect(document.activeElement).toBe(document.body);
    });

    it("keeps focus on a session with no name when the host answers with a new id for it", async () => {
      const w = world(0);
      let sent = 0;
      w.state.hostStatus = () => ({
        busy: true,
        busySessionCount: 4,
        sessions: {
          agents: [],
          terminals: Array.from({ length: 4 }, () => {
            sent += 1;
            return terminalSessionFixture({
              sessionId: `terminal-${sent}`,
              name: null,
            });
          }),
        },
      });
      await mountPanel(w);
      pressRow(0);
      await advanceUntil(() => textsOfList(openFoldOutOf(0)).length > 0);
      click(
        within(openFoldOutOf(0)).getByRole("button", { name: "Show all 4" }),
      );
      const fourth = within(openFoldOutOf(0)).getAllByRole("listitem")[3];
      expect(document.activeElement).toBe(fourth);

      const reads = readsOf(w, "host.status", hostOf(0));
      await readHosts(w);
      let drawn = false;
      notifyManager.schedule(() => {
        drawn = true;
      });
      await advanceUntil(
        () => drawn && readsOf(w, "host.status", hostOf(0)) > reads,
      );

      expect(document.activeElement).toBe(fourth);
      expect(textsOfList(openFoldOutOf(0))).toEqual(
        Array.from({ length: 4 }, () => "Terminal"),
      );
    });

    it("takes no focus when a row that has none starts failing", async () => {
      const w = world(0);
      await mountPanel(w);
      pressRow(0);
      const drawn = nameOf(0);

      listRowAs(w, 0, "failed");
      await readList(w);

      expect(nameOf(0)).not.toBe(drawn);
      expect(document.activeElement).toBe(document.body);
    });

    it.each(["More in Hosts", "box-0", "its open menu"])(
      "moves focus from %s to the row's name when the row starts failing",
      async (name) => {
        const w = world(0);
        await mountPanel(w);
        pressRow(0);
        const focused =
          name === "its open menu"
            ? within(openMenu(0)).getAllByRole("menuitem")[0]
            : within(rowOf(0)).getByRole("button", { name });
        act(() => focused.focus());

        listRowAs(w, 0, "failed");
        await readList(w);
        await focusReturned();

        // The row is drawn anew, so what had focus is gone.
        expect(focused.isConnected).toBe(false);
        expect(document.activeElement).toBe(nameOf(0));
      },
    );

    it("takes no focus when a row that left the page with it is drawn again", async () => {
      const w = world(0);
      await mountPanel(w);
      act(() => nameOf(0).focus());

      goToPage(2);
      expect(queryRow(0)).toBeNull();
      goToPage(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("still shows every session after a need came and went", async () => {
      const w = world(0);
      const terminals = ["one", "two", "three", "four"];
      w.state.hostStatus = () => ({
        busy: true,
        busySessionCount: 4,
        sessions: {
          agents: [],
          terminals: terminals.map((name) =>
            terminalSessionFixture({ sessionId: name, name }),
          ),
        },
      });
      w.binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(409, "a_refusal_with_no_words"),
      );
      await mountPanel(w);
      pressRow(0);
      await advanceUntil(() => textsOfList(openFoldOutOf(0)).length > 0);
      click(
        within(openFoldOutOf(0)).getByRole("button", { name: "Show all 4" }),
      );
      await suspendRow(w, 0);
      await advanceUntil(() => stateOf(0) === "Couldn't suspend");
      expect(textsOfList(openFoldOutOf(0))).toEqual([]);

      holdSuspend(w);
      click(
        within(openFoldOutOf(0)).getByRole("button", { name: "Retry suspend" }),
      );
      await advanceUntil(() => textsOfList(openFoldOutOf(0)).length > 0);

      expect(textsOfList(openFoldOutOf(0))).toEqual(terminals.map(containing));
    });

    it.each([
      {
        press: "that ends a selection of the row's text",
        selected: 0,
        on: "the row",
        folds: false,
      },
      {
        press: "on the name, with the row's text still selected",
        selected: 0,
        on: "the name",
        folds: true,
      },
      {
        press: "on the row, with another row's text selected",
        selected: 1,
        on: "the row",
        folds: true,
      },
    ] as const)(
      "folds out for a press $press: $folds",
      async ({ selected, on, folds }) => {
        const w = world(0);
        await mountPanel(w);
        window
          .getSelection()
          ?.selectAllChildren(
            within(rowOf(selected)).getByTestId("sandboxes-row-state"),
          );

        if (on === "the name") click(nameOf(0));
        else pressRow(0);

        expect(foldOutOf(0) !== null).toBe(folds);
        window.getSelection()?.removeAllRanges();
      },
    );

    it.each([
      { from: ["its fold-out"], focused: "the row's name" },
      { from: ["its menu"], focused: "the menu button" },
      { from: ["its fold-out", "its menu"], focused: "the menu button" },
    ] as const)(
      "returns focus to $focused after cancelling dialogs opened from $from",
      async ({ from }) => {
        const w = world(0);
        w.removeHost(hostOf(0));
        await mountPanel(w);
        await advanceUntil(() => stateOf(0) === "Can't connect");
        pressRow(0);
        const stopDialog = (): HTMLElement | null =>
          screen.queryByRole("dialog", { name: "Stop box-0?" });

        for (const route of from) {
          if (route === "its menu") {
            click(within(openMenu(0)).getByRole("menuitem", { name: "Stop" }));
          } else {
            pressButton(
              within(openFoldOutOf(0)).getByRole("button", { name: "Stop" }),
            );
          }
          const dialog = stopDialog();
          if (dialog === null) throw new Error("no Stop dialog");
          // The menu gives focus back as it closes; let that pass first.
          await act(async () => {
            await vi.advanceTimersByTimeAsync(10);
          });
          expect(dialog.contains(document.activeElement)).toBe(true);
          click(within(dialog).getByRole("button", { name: "Cancel" }));
          await advanceUntil(() => stopDialog() === null);

          const target = route === "its menu" ? menuButtonOf(0) : nameOf(0);
          await advanceUntil(() => document.activeElement === target);
        }
      },
    );

    it("moves focus to the row's name when the focused fix goes away", async () => {
      const w = world(0);
      losingSession(w, 0);
      await mountPanel(w);
      goToPage(LAST_PAGE);
      pressRow(0);
      const fix = within(openFoldOutOf(0)).getByRole("button", {
        name: "Resume",
      });
      act(() => fix.focus());

      listRowAs(w, 0, "awake");
      await readList(w);

      expect(fix.isConnected).toBe(false);
      expect(document.activeElement).toBe(nameOf(0));
    });

    it("stays open when its sandbox fails", async () => {
      const w = world(0);
      await mountPanel(w);
      pressRow(0);

      listRowAs(w, 0, "failed");
      await readList(w);

      await advanceUntil(() => stateOf(0) === "Failed to start");
      expect(openFoldOutOf(0).textContent).toContain(
        "This sandbox did not start.",
      );
      expect(nameOf(0).getAttribute("aria-expanded")).toBe("true");
    });

    it("does not fold out the Automations row that has not started", async () => {
      const w = world(0);
      listUnstartedAutomations(w);
      act(() => {
        render(<SandboxesSettingsPanel />, { wrapper: w.harness.Wrapper });
      });
      await advanceUntil(
        () =>
          screen.queryByTestId("sandboxes-row-automations-unstarted") !== null,
      );
      const row = screen.getByTestId("sandboxes-row-automations-unstarted");

      click(within(row).getByTestId("sandboxes-row-state"));

      expect(
        within(row)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Actions for Automations"]);
      expect(screen.queryByTestId("sandboxes-row-quick-look")).toBeNull();
    });

    it("opens an awake sandbox's Overview in Hosts from More in Hosts, with the way back", async () => {
      const w = world(0);
      await mountPanel(w);
      const openSettings = mountPageRequestHost(w);
      useHostsPageStore.getState().selectTab("updates");
      pressRow(0);

      pressButton(moreInHostsOf(0));
      await advanceUntil(() => openSettings.mock.calls.length > 0);

      expect(openSettings.mock.calls).toEqual([
        [
          expect.objectContaining({
            section: "host",
            tab: "overview",
            hostId: hostOf(0),
          }),
        ],
      ]);
      expect(useHostsPageStore.getState()).toMatchObject({
        tab: "overview",
        returnTo: { section: "sandboxes", label: "Sandboxes" },
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("folds out a row being destroyed, whose More in Hosts says so and takes focus back on Close", async () => {
      const w = world(0);
      listAllAs(w, "destroying");
      await mountPanel(w);
      const openSettings = mountPageRequestHost(w);
      expect(
        within(rowOf(0)).queryByRole("button", { name: "Actions for box-0" }),
      ).toBeNull();
      pressRow(0);
      const link = moreInHostsOf(0);

      pressButton(link);
      const title = { name: "This sandbox is being destroyed" };
      await advanceUntil(() => screen.queryByRole("dialog", title) !== null);
      const dialog = screen.getByRole("dialog", title);
      await advanceUntil(() => dialog.contains(document.activeElement));
      click(within(dialog).getByRole("button", { name: "Close" }));

      await advanceUntil(() => screen.queryByRole("dialog") === null);
      await advanceUntil(() => document.activeElement === link);
      expect(openSettings).not.toHaveBeenCalled();
    });

    it("opens a failed sandbox's Overview from More in Hosts", async () => {
      const w = world(0);
      w.state.rows = w.state.rows.map((row) => ({
        ...row,
        state: "failed",
        failureCode: "boot-timeout",
      }));
      await mountPanel(w);
      const openSettings = mountPageRequestHost(w);
      pressRow(0);

      pressButton(moreInHostsOf(0));
      await advanceUntil(() => openSettings.mock.calls.length > 0);

      expect(openSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          section: "host",
          tab: "overview",
          hostId: hostOf(0),
        }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("shows the same row folded out on coming back to the page", async () => {
      const w = world(0);
      await mountPanel(w);
      goToPage(2);
      pressRow(PAGE_ROWS);

      cleanup();
      await mountPanel(w);

      expect(foldOutOf(PAGE_ROWS)).not.toBeNull();
      expect(nameOf(PAGE_ROWS).getAttribute("aria-expanded")).toBe("true");
    });
  });

  describe("coming back with a row left open", () => {
    /** Leaves the page; the list is read again before it is next shown. */
    async function leaveAndChange(w: World, change: () => void) {
      cleanup();
      change();
      await readList(w);
    }

    async function showList(w: World): Promise<void> {
      act(() => {
        render(<SandboxesSettingsPanel />, { wrapper: w.harness.Wrapper });
      });
      await advanceUntil(
        () => screen.queryAllByTestId("sandboxes-row").length > 0,
      );
    }

    async function showNothingRunning(): Promise<void> {
      await advanceUntil(() => stateOf(0) === "Nothing running");
      await advanceUntil(
        () => screen.queryByRole("button", { name: "Review" }) !== null,
      );
      click(screen.getByRole("button", { name: "Review" }));
    }

    /** Comes back with no host known, and each asked again answering `answer`. */
    async function leaveAndReturnUnanswered(
      w: World,
      answer: Promise<unknown>,
      change: () => void,
    ): Promise<void> {
      await leaveAndChange(w, () => {
        w.harness.queryClient.removeQueries({ predicate: isHostStatus });
        w.state.hostStatus = () => answer;
        change();
      });
      const asked = readsOf(w, "host.status", hostOf(0));
      act(() => {
        render(<SandboxesSettingsPanel />, { wrapper: w.harness.Wrapper });
      });
      await advanceUntil(() => readsOf(w, "host.status", hostOf(0)) > asked);
    }

    it("goes to the page the row is on now", async () => {
      const w = world(0);
      await mountPanel(w);
      goToPage(2);
      pressRow(PAGE_ROWS);

      await leaveAndChange(w, () => {
        w.state.rows = w.state.rows.map((row) =>
          row.id === rowId(PAGE_ROWS)
            ? { ...row, lastActivityAt: Date.now() + 60_000 }
            : row,
        );
      });
      await mountPanel(w);

      expect(drawnRows()[0]).toBe(rowId(PAGE_ROWS));
      expect(foldOutOf(PAGE_ROWS)).not.toBeNull();
    });

    it("counts the Automations row that has not started on the way to its page", async () => {
      const w = world(0);
      const { queryClient } = w.harness;
      // Kept while the page is away, as the app keeps it.
      queryClient.setDefaultOptions({
        queries: {
          ...queryClient.getDefaultOptions().queries,
          gcTime: Infinity,
        },
      });
      listUnstartedAutomations(w);
      await showList(w);
      await advanceUntil(() => drawnRows().length === PAGE_ROWS - 1);
      goToPage(2);
      const first = PAGE_ROWS - 1;
      expect(drawnRows()[0]).toBe(rowId(first));
      pressRow(first);

      await leaveAndChange(w, () => undefined);
      await showList(w);

      expect(drawnRows()[0]).toBe(rowId(first));
      expect(foldOutOf(first)).not.toBeNull();
    });

    it.each([
      "segment",
      "search",
      "list",
      "list under Nothing running",
    ] as const)(
      "folds it in once it has left the %s, so it returns folded in",
      async (left) => {
        const w = world(0);
        const rows = w.state.rows;
        await mountPanel(w);
        if (left === "list under Nothing running") await showNothingRunning();
        if (left === "segment") {
          click(screen.getByRole("button", { name: /^Awake/ }));
        }
        if (left === "search") {
          act(() => {
            fireEvent.change(screen.getByTestId("sandboxes-search"), {
              target: { value: "box-" },
            });
          });
        }
        pressRow(0);

        await leaveAndChange(w, () => {
          if (left === "segment") listRowAs(w, 0, "suspended");
          else if (left === "search") {
            w.state.rows = rows.map((row) =>
              row.id === rowId(0) ? { ...row, displayName: "renamed" } : row,
            );
          } else w.state.rows = rows.slice(1);
        });
        await showList(w);
        expect(queryRow(0)).toBeNull();
        w.state.rows = rows;
        await readList(w);
        await advanceUntil(() => queryRow(0) !== null);

        expect(foldOutOf(0)).toBeNull();
      },
    );

    it.each([
      { answers: "nothing running", terminals: 0, kept: true },
      { answers: "a terminal running", terminals: 1, kept: false },
    ])(
      "keeps the row open and ticked under Nothing running until its host answers, here $answers",
      async ({ terminals, kept }) => {
        const w = world(0);
        await mountPanel(w);
        await showNothingRunning();
        pressRow(0);
        click(tickBoxOf(0));
        const idle = w.state.hostStatus;
        const answer = Promise.withResolvers<unknown>();

        await leaveAndReturnUnanswered(w, answer.promise, () => undefined);
        expect(queryRow(0)).toBeNull();
        await act(async () => {
          answer.resolve(terminals === 0 ? idle() : ONE_TERMINAL);
          await answer.promise;
        });

        if (!kept) {
          // Its host goes quiet later: the row is listed again.
          await advanceUntil(() =>
            [...useSandboxesPageStore.getState().views.values()].every(
              (view) => view.openRow === null,
            ),
          );
          w.state.hostStatus = idle;
          await readHosts(w);
        }
        await advanceUntil(() => queryRow(0) !== null);
        expect(foldOutOf(0) !== null).toBe(kept);
        expect(ticked(0)).toBe(kept);
      },
    );

    it("drops the tick of a row the search hides, though its host has not answered", async () => {
      const w = world(0);
      const rows = w.state.rows;
      await mountPanel(w);
      await showNothingRunning();
      act(() => {
        fireEvent.change(screen.getByTestId("sandboxes-search"), {
          target: { value: "box-" },
        });
      });
      click(tickBoxOf(0));
      const idle = w.state.hostStatus;
      const answer = Promise.withResolvers<unknown>();

      await leaveAndReturnUnanswered(w, answer.promise, () => {
        w.state.rows = rows.map((row) =>
          row.id === rowId(0) ? { ...row, displayName: "renamed" } : row,
        );
      });
      w.state.rows = rows;
      await readList(w);
      await act(async () => {
        answer.resolve(idle());
        await answer.promise;
      });

      await advanceUntil(() => queryRow(0) !== null);
      expect(ticked(0)).toBe(false);
    });

    it("goes to no row the person folded in before its host answered", async () => {
      const w = world(0);
      await mountPanel(w);
      await showNothingRunning();
      goToPage(2);
      pressRow(PAGE_ROWS);
      await leaveAndReturnUnanswered(
        w,
        new Promise(() => undefined),
        () => undefined,
      );

      // A change of filter folds the open row in, and opens page 1.
      click(
        screen.getByRole("button", { name: "Remove filter: Nothing running" }),
      );

      expect(drawnRows()[0]).toBe(rowId(0));
      expect(screen.queryByTestId("sandboxes-row-quick-look")).toBeNull();
    });
  });
});
