/**
 * The real Settings › Sandboxes panel with a long list: only the control
 * plane, the host directory's rows and the host messenger are faked, so every
 * per-row hook runs for real.
 */
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { notifyManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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
  sandboxCostFixture,
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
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
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { sandboxQueryKeys } from "@/lib/query-keys";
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
  useRunnerHost: () => ({ signInUrl: "https://platform.example.dev/sign-in" }),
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
  return { harness, binding, state, addHost };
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
    useSettingsSearchStore.getState().clearReveal();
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
});
