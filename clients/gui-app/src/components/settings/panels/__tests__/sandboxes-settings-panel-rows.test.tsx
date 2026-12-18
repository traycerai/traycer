/**
 * The real Settings › Sandboxes panel with a long list: only the control
 * plane, the host directory's rows and the host messenger are faked, so every
 * per-row hook runs for real.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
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
}));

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
const ROWS = 40;
// A 900 px Settings pane; every row 120 px, the list 400 px below its top.
// Rows within one pane height of the pane are live: rows 0-11 at first.
const PANE_PX = 900;
const ROW_PX = 120;
const LIST_TOP_PX = 400;
const FIRST_AT_REST = 12;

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
  /** What `environment.status` answers; a promise holds the answer. */
  status: () => unknown;
  paneScroll: number;
}

interface World {
  readonly harness: TeamPageHarness;
  readonly binding: FakeSandboxBinding;
  readonly state: WorldState;
}

const FAILED_SETTING = {
  items: [{ kind: "setup_script", status: "failed" }],
  setup: null,
  move: null,
};

function world(pods: number): World {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  resetNegotiatedManifests();
  const entries = new Map<string, HostDirectoryEntry>();
  const rows = rowsOf(pods);
  for (const row of rows) {
    entries.set(
      row.hostId,
      sandboxHostEntryFixture(row.hostId, "awake", false),
    );
    recordNegotiatedHostMethods(row.hostId, [
      "environment.status",
      "host.status",
    ]);
  }
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  const state: WorldState = {
    rows,
    status: () => ({ items: [], setup: null, move: null }),
    paneScroll: 0,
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
        available: true,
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
    "host.status": () =>
      ({
        busy: false,
        busySessionCount: 0,
        sessions: { agents: [], terminals: [] },
      }) as never,
    "environment.status": () => state.status() as never,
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
  return { harness, binding, state };
}

/** The fake layout: the pane and each row's box, from the scroll offset. */
function fakeGeometry(w: World): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function rect(this: HTMLElement): DOMRect {
      if (this.hasAttribute("data-settings-panel-pane")) {
        return new DOMRect(0, 0, 1000, PANE_PX);
      }
      if (
        this.hasAttribute("data-sandbox-row") &&
        this.parentElement !== null
      ) {
        const index = Array.prototype.indexOf.call(
          this.parentElement.children,
          this,
        );
        return new DOMRect(
          0,
          LIST_TOP_PX + index * ROW_PX - w.state.paneScroll,
          1000,
          ROW_PX,
        );
      }
      return new DOMRect(0, 0, 0, 0);
    },
  );
}

async function mountPanel(w: World): Promise<void> {
  fakeGeometry(w);
  act(() => {
    render(
      <div data-settings-panel-pane>
        <SandboxesSettingsPanel />
      </div>,
      { wrapper: w.harness.Wrapper },
    );
  });
  await vi.waitFor(() =>
    expect(screen.getAllByTestId("sandboxes-row")).toHaveLength(ROWS),
  );
}

async function scrollPaneTo(w: World, offset: number): Promise<void> {
  w.state.paneScroll = offset;
  const pane = document.querySelector("[data-settings-panel-pane]");
  await act(async () => {
    pane?.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

function statusReaders(w: World, method: string): Set<string> {
  return new Set(
    w.harness.messenger.calls
      .filter((call) => call.method === method)
      .map((call) => call.authority.endpoint.hostId),
  );
}

function rowOf(index: number): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-sandbox-row="${rowId(index)}"]`,
  );
  if (row === null) throw new Error(`no row ${index}`);
  return row;
}

function controlNames(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);
}

/**
 * One list read. Its answer reaches React on TanStack's batch timer, after
 * the read itself resolves: flush that timer so the answer has rendered.
 */
async function readList(w: World): Promise<void> {
  await act(async () => {
    await w.harness.queryClient.refetchQueries({
      queryKey: sandboxQueryKeys.list(w.binding.auth, "u1"),
      exact: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function readsFromRowsInReach(w: World, last: number): Promise<void> {
  await vi.waitFor(() => {
    const readers = statusReaders(w, "environment.status");
    for (let index = 0; index <= last; index += 1) {
      expect(readers.has(hostOf(index))).toBe(true);
    }
  });
}

describe("Settings › Sandboxes with a long list", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mocks.binding = null;
    mocks.rowRenders.clear();
  });

  it("re-renders no row for a list read of the same rows, and only the row that changed", async () => {
    const w = world(0);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);

    mocks.rowRenders.clear();
    await readList(w);
    expect([...mocks.rowRenders.keys()]).toEqual([]);

    w.state.rows = w.state.rows.map((row, index) =>
      index === 5 ? { ...row, displayName: "renamed" } : row,
    );
    await readList(w);
    expect(screen.getByText("renamed")).toBeTruthy();
    expect([...mocks.rowRenders.keys()]).toEqual([rowId(5)]);
  });

  it("re-renders no team pod row for a list read of the same rows", async () => {
    const w = world(2);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);
    await vi.waitFor(() =>
      expect(
        within(rowOf(1)).getByTestId("sandboxes-row-name").textContent,
      ).toBe("Automations (Pod 2)"),
    );

    mocks.rowRenders.clear();
    await readList(w);
    expect([...mocks.rowRenders.keys()]).toEqual([]);
  });

  it("re-renders no row that still matches after a keystroke in search", async () => {
    const w = world(0);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);

    mocks.rowRenders.clear();
    act(() => {
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "box" },
      });
    });
    expect(screen.getAllByTestId("sandboxes-row")).toHaveLength(ROWS);
    expect([...mocks.rowRenders.keys()]).toEqual([]);
  });

  it("reads the host only for rows within one pane height of the pane, and starts the reads for rows that scroll into reach", async () => {
    const w = world(0);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);

    for (const method of ["environment.status", "host.status"]) {
      const readers = statusReaders(w, method);
      for (let index = FIRST_AT_REST; index < ROWS; index += 1) {
        expect(readers.has(hostOf(index))).toBe(false);
      }
    }

    await scrollPaneTo(w, PANE_PX);
    await vi.waitFor(() => {
      const readers = statusReaders(w, "environment.status");
      expect(readers.has(hostOf(FIRST_AT_REST))).toBe(true);
      expect(readers.has(hostOf(19))).toBe(true);
    });
    expect(statusReaders(w, "environment.status").has(hostOf(ROWS - 1))).toBe(
      false,
    );
  });

  it("shows a row's last answer at once when it comes back into reach, before the next answer", async () => {
    const w = world(0);
    w.state.status = () => FAILED_SETTING;
    await mountPanel(w);
    const failure = /settings didn't apply/;
    await vi.waitFor(() =>
      expect(within(rowOf(0)).getByText(failure)).toBeTruthy(),
    );

    await scrollPaneTo(w, 3000);
    w.state.status = () => new Promise<never>(() => undefined);
    await scrollPaneTo(w, 0);
    expect(within(rowOf(0)).getByText(failure)).toBeTruthy();
  });

  it("keeps focus on the same control when a row at rest goes live", async () => {
    const w = world(0);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);
    const row = rowOf(30);
    const names = controlNames(row);
    const index = names.findIndex((name) => /details/i.test(name));
    const target = within(row).getAllByRole("button")[Math.max(index, 0)];
    const name = names[Math.max(index, 0)];

    act(() => target.focus());

    await vi.waitFor(() =>
      expect(statusReaders(w, "environment.status").has(hostOf(30))).toBe(true),
    );
    const active = document.activeElement;
    expect(active?.isConnected).toBe(true);
    expect(row.contains(active)).toBe(true);
    expect(active?.getAttribute("aria-label") ?? active?.textContent).toBe(
      name,
    );
  });

  it("shows the same text and controls for a row at rest and the same row live", async () => {
    const w = world(0);
    await mountPanel(w);
    await readsFromRowsInReach(w, FIRST_AT_REST - 1);
    const atRest = {
      text: rowOf(30).textContent,
      controls: controlNames(rowOf(30)),
    };

    await scrollPaneTo(w, 2400);
    await vi.waitFor(() =>
      expect(statusReaders(w, "environment.status").has(hostOf(30))).toBe(true),
    );
    await vi.waitFor(() => {
      expect(rowOf(30).textContent).toBe(atRest.text);
      expect(controlNames(rowOf(30))).toEqual(atRest.controls);
    });
  });
});
