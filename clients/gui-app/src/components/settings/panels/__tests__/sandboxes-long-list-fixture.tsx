/* oxlint-disable react/only-export-components -- a test module, which fast refresh never loads */
/**
 * The real Settings › Sandboxes panel with a long list: only the control
 * plane, the host directory's rows and the host messenger are faked, so every
 * per-row hook runs for real. Import it before anything it mocks.
 */
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { notifyManager, type Query } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, vi } from "vitest";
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
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxesPanelBinding } from "./sandboxes-panel-binding";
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
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { clearSandboxPageRequest } from "@/stores/sandboxes/sandbox-page-request-store";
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
    const value = {
      ...sandboxesPanelBinding(authnBinding, sandboxBinding),
      directory: authnBinding.directory,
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

import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";

const TEAM_ENV = "env-acme";
export const PAGE_ROWS = 10;

/** How often each row has rendered, by sandbox id. */
export const rowRenders = mocks.rowRenders;
export const toastSuccess = mocks.toastSuccess;

/** Starts each test of a suite on a fake clock and a page nobody has used. */
export function installLongListPage(): void {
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
}

export function rowId(index: number): string {
  return `sbx_${String(index).padStart(4, "0")}`;
}

export function hostOf(index: number): string {
  return `host-${rowId(index)}`;
}

/** The first `pods` rows are the team's pods. */
function rowsOf(count: number, pods: number): SandboxSummary[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, index) =>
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
  setupAttempts?: import("@traycer/protocol/host/environment-schemas").SetupAttempt[];
  rows: SandboxSummary[];
  /** What a host's `host.status` answers; a promise holds the answer. */
  hostStatus: (hostId: string) => unknown;
}

export interface World {
  readonly harness: TeamPageHarness;
  readonly binding: FakeSandboxBinding;
  readonly state: WorldState;
  /** Lists a sandbox's host in the directory, with what it answers. */
  readonly addHost: (hostId: string) => void;
  /** Takes it out of the directory, so the app can't connect to it. */
  readonly removeHost: (hostId: string) => void;
}

export const ONE_TERMINAL = {
  busy: true,
  busySessionCount: 1,
  sessions: {
    agents: [],
    terminals: [{ sessionId: "t1", name: "build-shell" }],
  },
};

/** A team with `count` awake sandboxes, the first `pods` of them its pods. */
export function longListWorld(count: number, pods: number): World {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  resetNegotiatedManifests();
  const entries = new Map<string, HostDirectoryEntry>();
  const rows = rowsOf(count, pods);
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
    "host.status": () => {
      // The call being answered is the last one recorded.
      const call = harness.messenger.calls.at(-1);
      if (call === undefined) throw new Error("no host.status call");
      return state.hostStatus(call.authority.endpoint.hostId) as never;
    },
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
    "environment.setup.attempts": () => ({
      attempts: state.setupAttempts ?? [],
    }),
    "environment.setup.log": () => ({ text: "only this run", before: null }),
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
export async function advanceUntil(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!ready() && Date.now() < deadline) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
  expect(ready()).toBe(true);
}

export async function mountPanel(w: World): Promise<void> {
  act(() => {
    render(<SandboxesSettingsPanel />, { wrapper: w.harness.Wrapper });
  });
  await advanceUntil(
    () => screen.queryAllByTestId("sandboxes-row").length === PAGE_ROWS,
  );
}

export function goToPage(page: number): void {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: `Page ${page}` }));
  });
}

/** The ids of the rows drawn, top to bottom. */
export function drawnRows(): (string | null)[] {
  return screen
    .queryAllByTestId("sandboxes-row")
    .map((row) => row.getAttribute("data-sandbox-row"));
}

export function queryRow(index: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-sandbox-row="${rowId(index)}"]`,
  );
}

export function statusReaders(w: World, method: string): Set<string> {
  return new Set(
    w.harness.messenger.calls
      .filter((call) => call.method === method)
      .map((call) => call.authority.endpoint.hostId),
  );
}

export function rowOf(index: number): HTMLElement {
  const row = queryRow(index);
  if (row === null) throw new Error(`no row ${index}`);
  return row;
}

/** How many times a host was asked for `method`, however long ago. */
export function readsOf(w: World, method: string, hostId: string): number {
  return w.harness.messenger.calls.filter(
    (call) =>
      call.method === method && call.authority.endpoint.hostId === hostId,
  ).length;
}

export function stateOf(index: number): string {
  return within(rowOf(index)).getByTestId("sandboxes-row-state").textContent;
}

/** Opens the row's "⋯" from the keyboard, which needs no timer. */
export function openMenu(index: number): HTMLElement {
  const trigger = within(rowOf(index)).getByRole("button", {
    name: `Actions for box-${index}`,
  });
  act(() => trigger.focus());
  act(() => {
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  return screen.getByRole("menu");
}

/** Presses the row on what it says, away from its name and its "⋯". */
export function pressRow(index: number): void {
  act(() => {
    fireEvent.click(within(rowOf(index)).getByTestId("sandboxes-row-state"));
  });
}

export function click(element: HTMLElement): void {
  act(() => {
    fireEvent.click(element);
  });
}

export function listRowWith(
  w: World,
  index: number,
  change: Partial<SandboxSummary>,
): void {
  w.state.rows = w.state.rows.map((row) =>
    row.id === rowId(index) ? { ...row, ...change } : row,
  );
}

export function listRowAs(
  w: World,
  index: number,
  state: SandboxSummary["state"],
): void {
  listRowWith(w, index, { state });
}

/** Wait for the list's queued observer notifications before counting renders. */
export async function readList(w: World): Promise<void> {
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

export function isHostStatus(query: Query): boolean {
  return query.queryKey.includes("host.status");
}

/** Every host has answered, and each drawn row its settings: the page has settled. */
export async function everyRowRead(w: World): Promise<void> {
  await advanceUntil(() => {
    const read = statusReaders(w, "host.status");
    const settings = statusReaders(w, "environment.status");
    return (
      w.state.rows.every((row) => read.has(row.hostId)) &&
      settings.size >= PAGE_ROWS &&
      w.harness.queryClient.isFetching() === 0
    );
  });
}

/** The host's poll of `host.status` while something reads it live. */
export const POLL_MS = 10_000;

export function hostRange(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => hostOf(from + index));
}

export function hostsAsked(w: World): string[] {
  return [...statusReaders(w, "host.status")].sort();
}

/** How often each of `hostIds` has been asked for its sessions. */
export function readCounts(w: World, hostIds: readonly string[]): number[] {
  return hostIds.map((hostId) => readsOf(w, "host.status", hostId));
}

export function offFirstPage(hostId: string): boolean {
  return !hostRange(0, PAGE_ROWS).includes(hostId);
}

/**
 * Holds the answers of the hosts `held` picks, each until it is answered; the
 * rest answer as before.
 */
export function holdAnswers(w: World, held: (hostId: string) => boolean) {
  const before = w.state.hostStatus;
  const waiting = new Map<string, PromiseWithResolvers<unknown>>();
  w.state.hostStatus = (hostId) => {
    if (!held(hostId)) return before(hostId);
    const answer = waiting.get(hostId) ?? Promise.withResolvers<unknown>();
    waiting.set(hostId, answer);
    return answer.promise;
  };
  return async (hostId: string, value: unknown): Promise<void> => {
    const answer = waiting.get(hostId);
    if (answer === undefined) throw new Error(`${hostId} was not asked`);
    waiting.delete(hostId);
    await act(async () => {
      answer.resolve(value);
      await vi.advanceTimersByTimeAsync(0);
    });
  };
}

/**
 * Moves the clock on in steps shorter than a host's time to answer: React runs
 * a row's effects, which end its turn, only between them.
 */
export async function passTime(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= POLL_MS) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, POLL_MS));
    });
  }
}

/** The figure the strip shows for "Awake with nothing running". */
export function nothingRunningCount(): number {
  const label = within(screen.getByTestId("sandboxes-summary")).getByText(
    "Awake with nothing running",
  );
  return Number.parseInt(label.nextElementSibling?.textContent ?? "", 10);
}
