import { AutomationTerminalPane } from "@/components/home/terminal-panel/automation-terminal-pane";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxCreateAccepted,
  SandboxPod,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxRowPod } from "@/lib/sandboxes/sandbox-row-lines";
import { DrawnSandboxRowActions } from "@/components/settings/panels/__tests__/drawn-sandbox-row-actions-fixture";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import {
  chooseInRowMenu,
  menuLines,
  openRowMenu,
} from "@/components/settings/panels/__tests__/sandbox-row-menu-fixture";
import {
  SandboxCreateError,
  type SandboxCreateSubmit,
} from "@/hooks/sandboxes/use-sandbox-create-mutation";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT } from "@traycer/protocol/host/sandbox-control";
import {
  liveSessionReport,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxFailedRowRetryStore } from "@/stores/sandboxes/sandbox-failed-row-retry-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { terminalFocusOwnsInstance } from "@/lib/terminals/terminal-focus-registry";
import { clearSandboxFailedRowRetryStorage } from "@/stores/sandboxes/__tests__/sandbox-failed-row-retry-storage";
import {
  created,
  deferredCreateHarness,
  NEW_HOST_ID,
  PERSONAL_NEW,
  SANDBOX_ID,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

const SURFACE = composerSurfaceKey("window-test");

const createMutateAsync = vi.hoisted(() =>
  vi.fn<(variables: SandboxCreateSubmit) => Promise<SandboxCreateAccepted>>(),
);
const destroyMutate = vi.hoisted(() => vi.fn());
const verbMutate = vi.hoisted(() => vi.fn());
const personalPeriod = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  usePersonalRestingPeriod: personalPeriod,
}));
const patchMutate = vi.hoisted(() => vi.fn());

// The auth service is the network boundary of the Automations open and read.
const automation = vi.hoisted(() => ({
  chosenSignIn: () => ({ userId: null }),
  signInCurrent: () => true,
  openSandboxAutomation: vi.fn(),
  getSandboxAutomation: vi.fn(),
  close: vi.fn(),
  navigate: vi.fn(),
  activateTab: vi.fn(),
  toastFromAuthError: vi.fn(),
  request: vi.fn(),
}));

const terminalClient = {
  getActiveHostId: () => "host-automations",
  getRequestContextUserId: () => "u1",
  request: automation.request,
  requestWithSignal: automation.request,
};
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => terminalClient,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null
      ? null
      : {
          hostId,
          kind: "local",
          transportDialability: "dialable",
          websocketUrl: "wss://host.test",
        },
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-composer",
  useDerivedEffectiveHostId: () => "host-composer",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async () => ({
  ...(await vi.importActual<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >("@/hooks/sandboxes/use-sandbox-list-query")),
  useSandboxList: () => ({ data: undefined }),
}));

vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: automation.toastFromAuthError,
}));

// The tab strip is the router's side of the door the row opens.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: automation.activateTab,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => automation.navigate,
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => SURFACE,
}));
// The dialogs' read of the account and its teams; no row here has one.
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: null,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: () => ({ mutate: verbMutate, isPending: false }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-destroy-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-destroy-mutation")
    >()),
    useSandboxDestroy: () => ({ mutate: destroyMutate, isPending: false }),
  }),
);
// A patch that is sent and not yet answered.
vi.mock("@/hooks/sandboxes/use-sandbox-patch-mutation", async () => {
  const { useState } = await import("react");
  return {
    useSandboxPatch: () => {
      const [isPending, setPending] = useState(false);
      return {
        mutate: (variables: unknown) => {
          patchMutate(variables);
          setPending(true);
        },
        isPending,
      };
    },
  };
});
vi.mock(
  "@/hooks/sandboxes/use-sandbox-create-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-create-mutation")
    >()),
    useSandboxCreate: () => ({
      mutateAsync: createMutateAsync,
      isPending: false,
    }),
  }),
);
type SettingsMutate = (variables: Record<string, never>) => void;
// The combined retry and the legacy guest-only repair are the network
// boundary; whether the host negotiated the combined retry is the gate.
const settings = vi.hoisted(() => ({
  retry: vi.fn<SettingsMutate>(),
  legacy: vi.fn<SettingsMutate>(),
  retrySupported: { value: false },
  legacySupported: { value: false },
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfigurationOnHost: () => ({
      mutate: settings.retry,
      isPending: false,
    }),
    useSandboxRepairGuestSetupOnHost: () => ({
      mutate: settings.legacy,
      isPending: false,
    }),
    useSandboxRetryApplyingSupported: () => settings.retrySupported.value,
    useSandboxGuestSetupRepairSupported: () => settings.legacySupported.value,
    useSandboxSettingsOperation: () => null,
  }),
);
// The run is the network boundary: it creates or wakes the sandbox.
const runStagedSandbox = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/sandboxes/staged-sandbox-run", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >()),
  runStagedSandbox,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: automation,
    directory: { refresh: vi.fn(), findById: () => null },
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://example.test" }),
  useRunnerHostOrNull: () => ({ signInUrl: "https://example.test" }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: liveSessionReport({ agents: [], terminals: [] }, true),
    failed: false,
  }),
}));
vi.mock(
  "@/components/hosts/sandbox-confirm-dialogs",
  async (importOriginal) => {
    const { SandboxRenameDialog, SandboxStopDialog, SandboxSuspendDialog } =
      await importOriginal<
        typeof import("@/components/hosts/sandbox-confirm-dialogs")
      >();
    const { useState } = await import("react");
    // Real from its first opening, so no row here reads for a dialog it never
    // opens.
    function onceOpened(Dialog: typeof SandboxRenameDialog) {
      return function Opened(props: Parameters<typeof Dialog>[0]) {
        const [opened, setOpened] = useState(false);
        if (props.open && !opened) setOpened(true);
        return opened ? <Dialog {...props} /> : null;
      };
    }
    return {
      SandboxStopDialog: (props: Parameters<typeof SandboxStopDialog>[0]) =>
        props.sandbox.kind === "automation" ? (
          <SandboxStopDialog {...props} />
        ) : null,
      SandboxDestroyDialog: ({
        open,
        name,
      }: {
        readonly open: boolean;
        readonly name: string;
      }) =>
        open ? (
          <div role="alertdialog" aria-label="Destroy sandbox confirmation">
            Destroy {name}?
          </div>
        ) : null,
      SandboxIdleSettingsDialog: () => null,
      SandboxKeepDialog: () => null,
      SandboxRenameDialog: onceOpened(SandboxRenameDialog),
      SandboxSuspendDialog: onceOpened(SandboxSuspendDialog),
      SandboxSuspendAnywayDialog: () => null,
    };
  },
);
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: automation.close }),
}));

beforeEach(() => {
  clearSandboxFailedRowRetryStorage();
  resetNegotiatedManifests();
  recordNegotiatedHostMethods("host-automations", ["terminal.plain.create"]);
  automation.openSandboxAutomation.mockReset();
  automation.getSandboxAutomation.mockReset();
  automation.close.mockClear();
  automation.navigate.mockReset();
  automation.activateTab.mockReset();
  automation.toastFromAuthError.mockReset();
  automation.request.mockReset();
  automation.request.mockImplementation(
    (method: string, params: { terminalId: string; cwd: string }) => {
      if (method === "terminal.list") {
        return Promise.reject(
          new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            requestId: "legacy-list",
            method,
            message: "Unsupported",
            fatalDetails: null,
          }),
        );
      }
      if (method === "worktree.listBindingsForEpic")
        return Promise.resolve({ rows: [], folderlessCwd: "/automation/work" });
      if (method === "terminal.plain.list")
        return Promise.resolve({
          coverage: "complete-local",
          scope: { kind: "independent" },
          terminals: [],
        });
      if (method === "terminal.plain.create")
        return Promise.resolve({
          terminal: {
            record: {
              hostId: "host-automations",
              terminalId: params.terminalId,
              scope: { kind: "independent" },
              launch: { cwd: params.cwd },
              manualTitle: null,
              revision: 1,
              createdAt: "2026-10-27T00:00:00Z",
              updatedAt: "2026-10-27T00:00:00Z",
            },
            runtime: {
              status: "running",
              sessionId: params.terminalId,
              currentCwd: params.cwd,
              activeProcessName: "zsh",
              cols: 80,
              rows: 24,
            },
          },
        });
      return Promise.reject(new Error(`Unexpected RPC ${method}`));
    },
  );
  automation.navigate.mockReturnValue(new Promise<void>(() => undefined));
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  createMutateAsync.mockReset();
  createMutateAsync.mockImplementation(() => new Promise(() => undefined));
  destroyMutate.mockClear();
  verbMutate.mockClear();
  patchMutate.mockClear();
  settings.retry.mockReset();
  settings.legacy.mockReset();
  settings.retrySupported.value = false;
  settings.legacySupported.value = false;
  runStagedSandbox.mockClear();
  useStagedSandboxStore.setState({
    bySurface: {},
    pick: useStagedSandboxStore.getInitialState().pick,
  });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLandingPanelStore.getState().resetForTests();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  useSandboxFailedRowRetryStore.setState({
    byAccountAndRow: {},
    knownAttempts: {},
  });
});

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({
    bySurface: {},
    pick: useStagedSandboxStore.getInitialState().pick,
  });
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  setSystemTabModalApi(null);
  useSandboxFailedRowRetryStore.setState({
    byAccountAndRow: {},
    knownAttempts: {},
  });
  clearSandboxFailedRowRetryStorage();
});

function TerminalPaneHarness() {
  const placeholder = useLandingPanelStore((state) => state.placeholder);
  return placeholder?.automation === undefined ? null : (
    <AutomationTerminalPane
      request={placeholder.automation}
      instanceId={placeholder.instanceId}
    />
  );
}

function renderRowIn(client: QueryClient, element: ReactElement): void {
  render(
    <QueryClientProvider client={client}>
      {element}
      <TerminalPaneHarness />
    </QueryClientProvider>,
  );
}

function renderRow(element: ReactElement): void {
  renderRowIn(new QueryClient(), element);
}

/** The row's two status lines, the second `null` where there is none. */
function statusLines(): readonly [string | null, string | null] {
  return [
    screen.getByTestId("sandboxes-row-state").textContent,
    screen.queryByTestId("sandboxes-row-next")?.textContent ?? null,
  ];
}

function menuButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Actions for ${name}` });
}

async function rowMenu(name: string): Promise<readonly string[]> {
  return menuLines(await openRowMenu(name));
}

describe("<SandboxRowActions />", () => {
  const SETTINGS_ROW = {
    pod: null,
    configuration: { kind: "personal" },
    credits: { kind: "personal" },
    payerLost: false,
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
  } as const;
  const DESTROY_ONLY = ["Destroy"];

  it.each<{
    readonly row: string;
    readonly summary: Partial<SandboxSummary>;
    readonly unreachable: boolean;
    readonly menu: readonly string[];
  }>([
    {
      row: "creating",
      summary: { state: "creating" },
      unreachable: false,
      menu: DESTROY_ONLY,
    },
    {
      row: "suspending",
      summary: { state: "suspending" },
      unreachable: false,
      menu: DESTROY_ONLY,
    },
    {
      row: "stopping",
      summary: { state: "stopping" },
      unreachable: false,
      menu: DESTROY_ONLY,
    },
    {
      row: "failed",
      summary: { state: "failed" },
      unreachable: false,
      menu: ["Retry", "—", "Destroy"],
    },
    {
      row: "a failed agent's",
      summary: { state: "failed", burst: true },
      unreachable: false,
      menu: DESTROY_ONLY,
    },
    {
      row: "awake",
      summary: { state: "awake", burst: false, guestConfigured: true },
      unreachable: false,
      menu: [
        "Suspend",
        "Open terminal",
        "New task here",
        "—",
        "Rename",
        "Idle settings…",
        "Stop",
        "—",
        "Destroy",
      ],
    },
    {
      row: "unreachable",
      summary: { state: "awake", burst: false, guestConfigured: true },
      unreachable: true,
      menu: ["Stop", "—", "Rename", "—", "Destroy"],
    },
    {
      row: "suspended",
      summary: { state: "suspended", burst: false, frozen: false },
      unreachable: false,
      menu: [
        "Resume",
        "Open terminal",
        "New task here",
        "—",
        "Rename",
        "Idle settings…",
        "—",
        "Destroy",
      ],
    },
    {
      row: "stopped",
      summary: { state: "stopped", burst: false, frozen: false },
      unreachable: false,
      menu: ["Start", "—", "Rename", "Idle settings…", "—", "Destroy"],
    },
    {
      row: "frozen",
      summary: { state: "suspended", burst: false, frozen: true },
      unreachable: false,
      menu: ["Resume", "—", "Rename", "—", "Destroy"],
    },
  ])(
    "offers one button on a $row sandbox, its whole menu behind it",
    async ({ summary, unreachable, menu }) => {
      renderRow(
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={sandboxSummaryFixture(summary)}
          unreachable={unreachable}
          now={Date.now()}
        />,
      );

      expect(screen.getAllByRole("button")).toEqual([menuButton("build-box")]);
      expect(screen.queryByRole("link")).toBeNull();
      expect(await rowMenu("build-box")).toEqual(menu);
    },
  );

  it.each(["resuming", "starting", "destroying"] as const)(
    "offers nothing to press on a %s sandbox",
    (state) => {
      renderRow(
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={sandboxSummaryFixture({ state })}
          now={Date.now()}
        />,
      );

      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
    },
  );

  it("offers only Destroy on a failed sandbox that is out of credits", async () => {
    renderRow(
      <DrawnSandboxRowActions
        {...SETTINGS_ROW}
        summary={sandboxSummaryFixture({ state: "failed", frozen: true })}
        now={Date.now()}
      />,
    );

    const menu = await openRowMenu("build-box");
    expect(menuLines(menu)).toEqual(DESTROY_ONLY);
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Destroy" }),
    );

    expect(
      screen.getByRole("alertdialog", {
        name: "Destroy sandbox confirmation",
      }),
    ).toBeTruthy();
  });

  it.each(["Suspend", "Rename"])(
    "puts focus back on the row's menu button when %s is closed with Escape",
    async (item) => {
      renderRow(
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={sandboxSummaryFixture({ state: "awake" })}
          now={Date.now()}
        />,
      );
      await chooseInRowMenu("build-box", item);
      const dialog = screen.getByRole("dialog");

      await userEvent.keyboard("{Escape}");

      await waitFor(() => expect(dialog.isConnected).toBe(false));
      await waitFor(() =>
        expect(document.activeElement).toBe(menuButton("build-box")),
      );
    },
  );

  it("leaves focus where it was put while a row's dialog was closing", async () => {
    renderRow(
      <>
        <input aria-label="Elsewhere" />
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={sandboxSummaryFixture({ state: "awake" })}
          now={Date.now()}
        />
      </>,
    );
    const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
    await chooseInRowMenu("build-box", "Rename");
    const dialog = screen.getByRole("dialog");
    const returning = vi.fn();
    dialog.addEventListener("focusScope.autoFocusOnUnmount", returning, {
      once: true,
    });
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    // Placed before the dialog gets to return focus, which it does a tick later.
    fireEvent.keyDown(dialog, { key: "Escape" });
    act(() => elsewhere.focus());
    await act(() => vi.advanceTimersByTimeAsync(50));

    expect(returning).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(elsewhere);
  });

  it.each([
    { change: "the clock enters the renewal window", burst: false },
    { change: "another client keeps the burst sandbox", burst: true },
  ])("preserves the Rename draft when $change", async ({ burst }) => {
    personalPeriod.mockReturnValue(undefined);
    const client = new QueryClient();
    const now = Date.now();
    const original = sandboxSummaryFixture({
      state: burst ? "awake" : "suspended",
      burst,
      createdByAgentId: "bot",
      frozen: false,
      destroyAfterRestingMinutes: burst ? null : 720,
      destroyAt: burst ? null : now + 61 * 60_000,
    });
    const row = (summary: SandboxSummary, time: number) => (
      <QueryClientProvider client={client}>
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={summary}
          now={time}
        />
      </QueryClientProvider>
    );
    const view = render(row(original, now));
    await chooseInRowMenu("build-box", "Rename");
    const input = within(screen.getByRole("dialog")).getByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "my draft");
    expect(screen.getByDisplayValue("my draft")).toBe(input);

    const updated = burst
      ? { ...original, burst: false, destroyAfterRestingMinutes: 10080 }
      : original;
    view.rerender(row(updated, now + 60_000));

    expect(screen.getByDisplayValue("my draft")).toBe(input);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(input.isConnected).toBe(false));
    expect(await rowMenu("build-box")).toContain(
      burst ? "Suspend" : "Give it another 12 hours",
    );
  });

  it.each([
    [720, undefined, 720, "Give it another 12 hours"],
    [720, 10080, 10080, "Give it another 7 days"],
    [20160, 1440, 20160, "Give it another 14 days"],
    [720, 0, 0, "Keep without automatic deletion"],
  ] as const)(
    "sends the period shown on one press (row %i, Personal %s)",
    async (period, minutes, expected, label) => {
      personalPeriod.mockReturnValue(minutes);
      const now = Date.now();
      const summary = sandboxSummaryFixture({
        state: "stopped",
        burst: false,
        createdByAgentId: "bot",
        frozen: false,
        destroyAfterRestingMinutes: period,
        destroyAt: now + 1000,
      });
      renderRow(
        <DrawnSandboxRowActions
          {...SETTINGS_ROW}
          summary={summary}
          now={now}
        />,
      );
      const menu = await openRowMenu("build-box");
      await userEvent.click(
        within(menu).getByRole("menuitem", { name: label }),
      );
      expect(patchMutate).toHaveBeenCalledExactlyOnceWith({
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
        renewRestingMinutes: expected,
      });
    },
  );

  it("keeps the row's own lines, its menu held, while Give it another period is sent", async () => {
    const now = Date.now();
    const summary = sandboxSummaryFixture({
      state: "stopped",
      burst: false,
      frozen: false,
      destroyAfterRestingMinutes: 60,
      destroyAt: now + 1_000,
    });
    renderRow(
      <DrawnSandboxRowActions {...SETTINGS_ROW} summary={summary} now={now} />,
    );
    const before = statusLines();

    const menu = await openRowMenu("build-box");
    expect(menuLines(menu).slice(0, 3)).toEqual([
      "Give it another 1 hour",
      "—",
      "Start",
    ]);
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Give it another 1 hour" }),
    );

    expect(patchMutate).toHaveBeenCalledExactlyOnceWith({
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: 60,
    });
    expect(menuButton("build-box").getAttribute("aria-disabled")).toBe("true");
    expect(statusLines()).toEqual(before);
  });

  it("puts Retry destroy first on a failed create whose Destroy failed, and asks again", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-failed", "destroy", "u1");
    renderRowIn(
      client,
      <DrawnSandboxRowActions
        {...SETTINGS_ROW}
        summary={sandboxSummaryFixture({ id: "sbx-failed", state: "failed" })}
        now={Date.now()}
      />,
    );

    expect(screen.getByTestId("sandboxes-row-state").textContent).toBe(
      "Couldn't destroy",
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    const menu = await openRowMenu("build-box");
    expect(menuLines(menu)).toEqual(["Retry destroy", "—", "Retry"]);
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Retry destroy" }),
    );
    expect(screen.getByRole("alertdialog").textContent).toBe(
      "Destroy build-box?",
    );
    expect(destroyMutate).not.toHaveBeenCalled();
  });

  /** A Stop another surface left refused as the sandbox was changing. */
  async function leaveConflictedStop(client: QueryClient): Promise<void> {
    const mutation = client.getMutationCache().build(client, {
      mutationKey: sandboxMutationKeys.verb("sbx-failed"),
      mutationFn: () =>
        Promise.reject(
          new SandboxOperationError(
            refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
          ),
        ),
      onMutate: () => ({ userId: "u1" }),
      retry: false,
    });
    await act(async () => {
      await mutation.execute("stop").catch(() => undefined);
    });
  }

  it.each([
    {
      name: "a Stop it cannot offer again, refused as it was changing",
      leave: leaveConflictedStop,
      updating: false,
    },
    {
      name: "a failed Destroy while it updates",
      leave: (client: QueryClient) =>
        leaveFailedSandboxOperation(client, "sbx-failed", "destroy", "u1"),
      updating: true,
    },
  ])("tells a failed create's row nothing of $name", async (row) => {
    const client = new QueryClient();
    await row.leave(client);
    renderRowIn(
      client,
      <DrawnSandboxRowActions
        {...SETTINGS_ROW}
        summary={sandboxSummaryFixture({
          id: "sbx-failed",
          state: "failed",
          updating: row.updating,
        })}
        now={Date.now()}
      />,
    );

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops the landing composer's staged New sandbox when a row opens its own sandbox there", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "",
      wakeString: null,
    });
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-build",
          hostId: "host-build",
          state: "awake",
          burst: false,
          guestConfigured: true,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );

    await chooseInRowMenu("build-box", "New task here");

    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
      "host-build",
    );
  });

  it.each([
    { state: "awake" as const, sameCreatedRow: true },
    { state: "awake" as const, sameCreatedRow: false },
    { state: "suspended" as const, sameCreatedRow: true },
    { state: "suspended" as const, sameCreatedRow: false },
  ])(
    "keeps the selected created row and stops only an abandoned create when Settings opens a $state row (same row: $sameCreatedRow)",
    async ({ state, sameCreatedRow }) => {
      const selectedSandboxId = sameCreatedRow ? SANDBOX_ID : "sbx-selected";
      const selectedHostId = sameCreatedRow ? NEW_HOST_ID : "host-selected";
      const pending = deferredCreateHarness(Date.now(), "awake");
      const settingsRequested = Promise.withResolvers<void>();
      const settingsAnswer = Promise.withResolvers<"unsupported">();
      const stop = vi.spyOn(pending.auth, "runSandboxVerb").mockResolvedValue({
        kind: "ok",
        settled: false,
        state: "stopped",
      });
      const { runStagedSandbox: runActual } = await vi.importActual<
        typeof import("@/lib/sandboxes/staged-sandbox-run")
      >("@/lib/sandboxes/staged-sandbox-run");
      const deps = {
        ...pending.deps,
        userId: "u1",
        readSettings: () => {
          settingsRequested.resolve();
          return settingsAnswer.promise;
        },
      };
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, PERSONAL_NEW);
      const running = runActual(
        SURFACE,
        false,
        { taskId: null, resume: false },
        deps,
      );
      onTestFinished(() => settingsAnswer.resolve("unsupported"));
      await pending.createDispatched;
      pending.resolveCreate(created);
      await settingsRequested.promise;
      expect(readStagedSandbox(SURFACE)?.createdSandboxId).toBe(SANDBOX_ID);

      const retirement = Promise.withResolvers<void>();
      const currentStore = useStagedSandboxStore.getState();
      const pick = currentStore.pick;
      vi.spyOn(currentStore, "pick").mockImplementation((...args) => {
        const retired = pick(...args);
        retirement.resolve(retired);
        return retired;
      });
      renderRow(
        <DrawnSandboxRowActions
          pod={null}
          summary={sandboxSummaryFixture({
            id: selectedSandboxId,
            hostId: selectedHostId,
            displayName: "build-box",
            state,
            burst: false,
            guestConfigured: true,
          })}
          configuration={{ kind: "personal" }}
          credits={{ kind: "personal" }}
          unreachable={false}
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />,
      );

      await chooseInRowMenu("build-box", "New task here");

      useStagedSandboxStore.setState({ pick });
      await retirement.promise;
      settingsAnswer.resolve("unsupported");
      await running;
      if (sameCreatedRow) expect(stop).not.toHaveBeenCalled();
      else
        expect(stop).toHaveBeenCalledExactlyOnceWith(
          SANDBOX_ID,
          "stop",
          null,
          expect.any(Number),
        );
      if (state === "awake") {
        expect(readStagedSandbox(SURFACE)).toBeNull();
      } else {
        expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
          kind: "existing",
          hostId: selectedHostId,
          sandboxId: selectedSandboxId,
          verb: "resume",
        });
      }
    },
  );

  it("stages a suspended sandbox to resume when a row opens it there, so the first send wakes it", async () => {
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-build",
          hostId: "host-build",
          displayName: "build-box",
          state: "suspended",
          burst: false,
          frozen: false,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );

    await chooseInRowMenu("build-box", "New task here");

    expect(readStagedSandbox(SURFACE)?.target).toEqual({
      kind: "existing",
      hostId: "host-build",
      sandboxId: "sbx-build",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
      "host-build",
    );
  });

  it.each([
    { item: "New task here", request: null },
    { item: "Open terminal", request: "host-build" },
  ])(
    "asks the landing panel for a terminal on an awake sandbox from $item: $request",
    async ({ item, request }) => {
      // An earlier press's ask that was never served; this one replaces it.
      useLandingPanelStore.getState().requestTerminal(SURFACE, "host-earlier");
      renderRow(
        <DrawnSandboxRowActions
          pod={null}
          summary={sandboxSummaryFixture({
            id: "sbx-build",
            hostId: "host-build",
            state: "awake",
            burst: false,
            guestConfigured: true,
          })}
          configuration={{ kind: "personal" }}
          credits={{ kind: "personal" }}
          unreachable={false}
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />,
      );

      await chooseInRowMenu("build-box", item);

      expect(
        useLandingPanelStore.getState().terminalRequest?.hostId ?? null,
      ).toBe(request);
    },
  );

  it("wakes a suspended sandbox from Open terminal at once, marked to open its terminal and send nothing", async () => {
    useLandingPanelStore.getState().requestTerminal(SURFACE, "host-earlier");
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-build",
          hostId: "host-build",
          state: "suspended",
          burst: false,
          frozen: false,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );

    await chooseInRowMenu("build-box", "Open terminal");

    expect(readStagedSandbox(SURFACE)).toMatchObject({
      target: { kind: "existing", hostId: "host-build", verb: "resume" },
      openTerminal: true,
      sendTaken: false,
    });
    expect(runStagedSandbox).toHaveBeenCalledTimes(1);
    expect(runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      true,
      { taskId: null, resume: false },
      expect.anything(),
    );
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
  });

  it("asks a send's wake of this sandbox on its way for the terminal too, keeping the send and starting no second wake", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, {
      kind: "existing",
      hostId: "host-build",
      sandboxId: "sbx-build",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.begin(SURFACE, false, 1_000, false);
    store.report(SURFACE, { ownerId: "draft-1", sendTaken: true });
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-build",
          hostId: "host-build",
          state: "suspended",
          burst: false,
          frozen: false,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );

    await chooseInRowMenu("build-box", "Open terminal");

    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "creating",
      ownerId: "draft-1",
      sendTaken: true,
      openTerminal: true,
    });
    expect(runStagedSandbox).not.toHaveBeenCalled();
  });

  it.each([
    { period: null, sent: 0 },
    { period: 4_320, sent: 4_320 },
  ])(
    "retries a failed create with its resting period ($period rests for $sent)",
    async ({ period, sent }) => {
      renderRow(
        <DrawnSandboxRowActions
          pod={null}
          summary={sandboxSummaryFixture({
            state: "failed",
            destroyAfterRestingMinutes: period,
          })}
          configuration={{ kind: "personal" }}
          credits={{ kind: "personal" }}
          unreachable={false}
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />,
      );

      await chooseInRowMenu("build-box", "Retry");

      expect(createMutateAsync).toHaveBeenCalledTimes(1);
      expect(statusLines()[0]).toBe("Retrying…");
      expect(screen.getByRole("status")).toBeTruthy();
      expect(menuButton("build-box").getAttribute("aria-disabled")).toBe(
        "true",
      );
      expect(
        createMutateAsync.mock.calls[0]?.[0].request.destroyAfterRestingMinutes,
      ).toBe(sent);
    },
  );

  it("reuses the Retry key after a live row is accepted", async () => {
    const answers: Array<{
      readonly onSuccess: () => void;
      readonly onError: (error: Error) => void;
    }> = [];
    createMutateAsync.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answers.push({
            onSuccess: () =>
              resolve({
                sandboxId: "created-sandbox",
                hostId: "created-host",
                sandbox: sandboxSummaryFixture({
                  id: "created-sandbox",
                  hostId: "created-host",
                  state: "creating",
                }),
              }),
            onError: reject,
          });
        }),
    );
    const summary = sandboxSummaryFixture({ state: "failed" });
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={summary}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );
    const press = async (): Promise<{
      readonly key: string | null;
      readonly answer: {
        readonly onSuccess: () => void;
        readonly onError: (error: Error) => void;
      };
    }> => {
      const expectedCallCount = createMutateAsync.mock.calls.length + 1;
      // The menu opens again once the row has taken the last answer.
      await waitFor(() =>
        expect(menuButton("build-box").getAttribute("aria-disabled")).toBe(
          "false",
        ),
      );
      await chooseInRowMenu("build-box", "Retry");
      await waitFor(() =>
        expect(createMutateAsync).toHaveBeenCalledTimes(expectedCallCount),
      );
      const call = createMutateAsync.mock.calls[expectedCallCount - 1];
      const answer = answers.at(-1);
      if (answer === undefined) throw new Error("expected a pending create");
      return { key: call[0].request.clientRequestId, answer };
    };
    const refusal = (failure: SandboxControlFailure) =>
      new SandboxCreateError("no", null, null, failure);

    const first = await press();
    // The answer never came: the create may have been accepted.
    act(() =>
      first.answer.onError(
        refusal({ kind: "network-error", detail: "timeout" }),
      ),
    );
    await waitFor(() =>
      expect(
        useSandboxFailedRowRetryStore.getState().byAccountAndRow[
          `u1:${summary.id}`
        ],
      ).toBeUndefined(),
    );
    const second = await press();
    expect(second.key).toBe(first.key);

    act(() =>
      second.answer.onError(
        refusal({
          kind: "refused",
          status: 402,
          code: "insufficient_credit",
          reason: null,
          shortfallMc: 100,
          newRateMcPerHour: null,
          currentAwakeBurnMcPerHour: null,
          message: null,
        }),
      ),
    );
    await waitFor(() =>
      expect(
        useSandboxFailedRowRetryStore.getState().byAccountAndRow[
          `u1:${summary.id}`
        ],
      ).toBeUndefined(),
    );
    const third = await press();
    expect(third.key).not.toBe(second.key);

    act(() => third.answer.onSuccess());
    await waitFor(() =>
      expect(
        useSandboxFailedRowRetryStore.getState().byAccountAndRow[
          `u1:${summary.id}`
        ],
      ).toBeUndefined(),
    );
    const fourth = await press();
    expect(fourth.key).toBe(third.key);
  });

  describe("an Automations row", () => {
    const TEAM_POD_ID = "sbx-pod";
    const TEAM = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
      environmentId: "env-acme",
    } as const;

    function automationsRow(
      state: "creating" | "awake" | "stopped" | "suspended" | "failed",
      environmentId: string | null,
    ): SandboxSummary {
      return sandboxSummaryFixture({
        id: TEAM_POD_ID,
        hostId: "host-automations",
        displayName: "Automations",
        kind: "automation",
        environmentId,
        state,
        burst: false,
        frozen: false,
      });
    }

    function stageNewSandbox(): void {
      useStagedSandboxStore.getState().stage(SURFACE, {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        },
        name: "",
        wakeString: null,
      });
    }

    /** The team's pod list as the page reads it, the pod at `ordinal`. */
    function answerPods(ordinal: number): void {
      automation.getSandboxAutomation.mockResolvedValue({
        kind: "ok",
        automation: {
          available: true,
          sandbox: null,
          pods: [
            {
              sandbox: automationsRow("suspended", "env-acme"),
              ordinal,
              liveShells: 0,
              headroom: 1,
            },
          ],
        },
      });
    }

    function renderAutomations(
      client: QueryClient,
      summary: SandboxSummary,
      configuration: React.ComponentProps<
        typeof DrawnSandboxRowActions
      >["configuration"],
    ): void {
      renderRowIn(
        client,
        <DrawnSandboxRowActions
          pod={null}
          summary={summary}
          configuration={configuration}
          credits={configuration}
          unreachable={false}
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />,
      );
    }

    /** The composer is on another host with a New sandbox staged: Automations never moves it. */
    beforeEach(() => {
      stageNewSandbox();
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(SURFACE, "host-composer");
    });

    function expectNothingFiledOrClosed(): void {
      expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
      expect(automation.close).not.toHaveBeenCalled();
      expect(automation.activateTab).not.toHaveBeenCalled();
    }

    function expectTerminalOnAutomationsHost(): void {
      expect(useLandingPanelStore.getState().tabs).toEqual([
        expect.objectContaining({
          kind: "terminal",
          hostId: "host-automations",
          cwd: "/automation/work",
        }),
      ]);
      expect(automation.close).toHaveBeenCalledTimes(1);
      expect(automation.activateTab).toHaveBeenCalledTimes(1);
      // The composer is left exactly as it was.
      expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
        "host-composer",
      );
      expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new");
    }

    it("creates and reveals a requested Automations terminal when legacy terminal.list is unsupported", async () => {
      renderAutomations(
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        automationsRow("awake", null),
        { kind: "personal" },
      );
      await chooseInRowMenu("Automations", "Open terminal");

      await waitFor(() =>
        expect(useLandingPanelStore.getState().tabs).toHaveLength(1),
      );
      const state = useLandingPanelStore.getState();
      const tab = state.tabs[0];
      expect(tab).toMatchObject({
        kind: "terminal",
        hostId: "host-automations",
        cwd: "/automation/work",
        pendingCreate: false,
        hostAuthorityAcknowledged: true,
      });
      expect(automation.request).toHaveBeenCalledWith(
        "terminal.plain.create",
        expect.objectContaining({
          terminalId: tab.sessionId,
          cwd: "/automation/work",
          scope: { kind: "independent" },
        }),
      );
      expect(
        automation.request.mock.calls.some(
          ([method]) => method === "terminal.list",
        ),
      ).toBe(false);
      expect(state.activeInstanceId).toBe(tab.instanceId);
      expect(state.panelReveal).toBe(tab.instanceId);
      expect(terminalFocusOwnsInstance(tab.instanceId)).toBe(true);
      expect(automation.close).toHaveBeenCalledTimes(1);
    });

    it("keeps an explicit Retry in the terminal pane when the Automations terminal list fails", async () => {
      const success = automation.request.getMockImplementation();
      automation.request.mockImplementation(
        (method: string, ...params: unknown[]): unknown =>
          method === "terminal.plain.list"
            ? Promise.reject(new Error("List failed"))
            : success?.(method, ...params),
      );
      renderAutomations(
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        automationsRow("awake", null),
        { kind: "personal" },
      );
      await chooseInRowMenu("Automations", "Open terminal");

      await screen.findByText("Couldn't open a terminal on Automations.");
      expect(automation.close).toHaveBeenCalledTimes(1);
      expect(useLandingPanelStore.getState().tabs).toHaveLength(0);
      if (success !== undefined) automation.request.mockImplementation(success);
      await userEvent.click(screen.getByRole("button", { name: /^Retry$/ }));
      await waitFor(() =>
        expect(useLandingPanelStore.getState().tabs).toHaveLength(1),
      );
      expect(automation.close).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        state: "awake",
        configuration: { kind: "personal" },
        environmentId: null,
      },
      {
        state: "creating",
        configuration: TEAM,
        environmentId: TEAM.environmentId,
      },
    ] as const)(
      "offers Open terminal and Rename, with no lifecycle action, while $state",
      async ({ state, configuration, environmentId }) => {
        renderAutomations(
          new QueryClient(),
          automationsRow(state, environmentId),
          configuration,
        );

        expect(await rowMenu("Automations")).toEqual([
          "Open terminal",
          "—",
          "Rename",
        ]);
      },
    );

    it("starts Personal's released Automations naming no target, then asks for a terminal on it", async () => {
      automation.openSandboxAutomation.mockResolvedValue({
        kind: "ok",
        sandbox: automationsRow("awake", null),
        settled: false,
      });
      renderAutomations(new QueryClient(), automationsRow("stopped", null), {
        kind: "personal",
      });

      await chooseInRowMenu("Automations", "Open terminal");

      await waitFor(() => {
        expect(automation.openSandboxAutomation).toHaveBeenCalledWith(null);
      });
      expect(automation.openSandboxAutomation).toHaveBeenCalledTimes(1);
      await waitFor(expectTerminalOnAutomationsHost);
    });

    it("starts a released team pod by its environment and the ordinal its pod list names", async () => {
      automation.openSandboxAutomation.mockResolvedValue({
        kind: "ok",
        sandbox: automationsRow("awake", "env-acme"),
        settled: true,
      });
      answerPods(2);
      const client = new QueryClient();
      renderAutomations(client, automationsRow("suspended", "env-acme"), TEAM);
      await waitFor(() => {
        expect(automation.getSandboxAutomation).toHaveBeenCalledWith(
          "env-acme",
        );
      });
      await waitFor(() => {
        expect(client.isFetching()).toBe(0);
      });

      await chooseInRowMenu("Automations", "Open terminal");

      await waitFor(() => {
        expect(automation.openSandboxAutomation).toHaveBeenCalledWith({
          environmentId: "env-acme",
          ordinal: 2,
        });
      });
      await waitFor(expectTerminalOnAutomationsHost);
    });

    it("asks for the terminal on a running Automations host without starting anything", async () => {
      renderAutomations(new QueryClient(), automationsRow("awake", null), {
        kind: "personal",
      });

      await chooseInRowMenu("Automations", "Open terminal");

      expect(automation.openSandboxAutomation).not.toHaveBeenCalled();
      await waitFor(expectTerminalOnAutomationsHost);
    });
    it("keeps the terminal pane when starting a released Automations fails", async () => {
      automation.openSandboxAutomation.mockResolvedValue(
        refusal(503, "provider_unavailable"),
      );
      renderAutomations(new QueryClient(), automationsRow("stopped", null), {
        kind: "personal",
      });

      await chooseInRowMenu("Automations", "Open terminal");

      await screen.findByText("Couldn't open a terminal on Automations.");
      expect(automation.toastFromAuthError).not.toHaveBeenCalled();
      expect(automation.close).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("automation-terminal-pane")).toBeTruthy();
    });

    it("offers a failed row Retry and Rename", async () => {
      renderAutomations(new QueryClient(), automationsRow("failed", null), {
        kind: "personal",
      });

      expect(await rowMenu("Automations")).toEqual(["Retry", "—", "Rename"]);
    });

    it("retries a failed row by starting Automations again, and opens no terminal", async () => {
      automation.openSandboxAutomation.mockResolvedValue({
        kind: "ok",
        sandbox: automationsRow("awake", null),
        settled: true,
      });
      renderAutomations(new QueryClient(), automationsRow("failed", null), {
        kind: "personal",
      });

      await chooseInRowMenu("Automations", "Retry");

      await waitFor(() => {
        expect(automation.openSandboxAutomation).toHaveBeenCalledWith(null);
      });
      expect(automation.openSandboxAutomation).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(automation.openSandboxAutomation).toHaveResolved();
      });
      expectNothingFiledOrClosed();
    });

    describe("a failed team pod's Retry reads the pod list first", () => {
      /** Ordinal 2 is the clicked row's pod; any other is a different sandbox on its own host. */
      function podAt(ordinal: number): SandboxPod {
        const clicked = automationsRow("failed", "env-acme");
        return {
          sandbox:
            ordinal === 2
              ? clicked
              : {
                  ...clicked,
                  id: `sbx-pod-${ordinal}`,
                  hostId: `host-pod-${ordinal}`,
                },
          ordinal,
          liveShells: 0,
          headroom: 1,
        };
      }

      function answerWith(pods: readonly SandboxPod[]) {
        return {
          kind: "ok",
          automation: { available: true, sandbox: null, pods },
        };
      }

      function renderFailedPod(): QueryClient {
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        renderAutomations(client, automationsRow("failed", "env-acme"), TEAM);
        return client;
      }

      beforeEach(() => {
        automation.openSandboxAutomation.mockResolvedValue({
          kind: "ok",
          sandbox: automationsRow("awake", "env-acme"),
          settled: true,
        });
      });

      it("stays pending through a cold lookup, then wakes the clicked ordinal once and opens no terminal", async () => {
        let answer: (result: unknown) => void = () => undefined;
        automation.getSandboxAutomation.mockImplementation(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        renderFailedPod();
        await waitFor(() => {
          expect(automation.getSandboxAutomation).toHaveBeenCalledWith(
            "env-acme",
          );
        });

        await chooseInRowMenu("Automations", "Retry");
        await userEvent.click(menuButton("Automations"));
        expect(screen.queryByRole("menu")).toBeNull();
        expect(automation.openSandboxAutomation).not.toHaveBeenCalled();
        expect(statusLines()[0]).toBe("Retrying…");
        expect(menuButton("Automations").getAttribute("aria-disabled")).toBe(
          "true",
        );

        answer(answerWith([podAt(2)]));
        await waitFor(() => {
          expect(automation.openSandboxAutomation).toHaveBeenCalledTimes(1);
        });
        expect(automation.openSandboxAutomation).toHaveBeenCalledWith({
          environmentId: "env-acme",
          ordinal: 2,
        });
        await waitFor(() => {
          expect(automation.openSandboxAutomation).toHaveResolved();
        });
        expectNothingFiledOrClosed();
      });

      it("shows a failed lookup on the row without waking, and Retry refetches then wakes the exact pod", async () => {
        let answer: (result: unknown) => void = () => undefined;
        automation.getSandboxAutomation.mockImplementation(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        renderFailedPod();
        await waitFor(() => {
          expect(automation.getSandboxAutomation).toHaveBeenCalledTimes(1);
        });

        await chooseInRowMenu("Automations", "Retry");
        answer({ kind: "network-error", detail: "offline" });
        await screen.findByRole("alert");
        expect(statusLines()).toEqual([
          "Failed to start",
          "Couldn't look up this host. Try again.",
        ]);
        expect(automation.openSandboxAutomation).not.toHaveBeenCalled();

        automation.getSandboxAutomation.mockImplementation(() =>
          Promise.resolve(answerWith([podAt(1), podAt(2)])),
        );
        await chooseInRowMenu("Automations", "Retry");

        await waitFor(() => {
          expect(automation.openSandboxAutomation).toHaveBeenCalledTimes(1);
        });
        // The Retry asked for a fresh lookup before it woke; the wake's own
        // refresh may read once more.
        expect(
          automation.getSandboxAutomation.mock.calls.length,
        ).toBeGreaterThanOrEqual(2);
        expect(automation.openSandboxAutomation).toHaveBeenCalledWith({
          environmentId: "env-acme",
          ordinal: 2,
        });
        expectNothingFiledOrClosed();
      });

      it("says the host is gone when the settled list lacks the pod, and wakes nothing", async () => {
        const row = automationsRow("failed", "env-acme");
        let answer: (result: unknown) => void = () => undefined;
        automation.getSandboxAutomation.mockImplementation(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        renderFailedPod();
        await waitFor(() => {
          expect(automation.getSandboxAutomation).toHaveBeenCalledTimes(1);
        });

        await chooseInRowMenu("Automations", "Retry");
        answer(
          answerWith([{ ...podAt(1), sandbox: { ...row, id: "sbx-other" } }]),
        );

        expect(
          await screen.findByText("This host no longer exists."),
        ).toBeTruthy();
        expect(automation.openSandboxAutomation).not.toHaveBeenCalled();
        expectNothingFiledOrClosed();
      });

      it("wakes nothing when the account changes before the cold lookup answers, and shows the new account no old state", async () => {
        const answers: Array<(result: unknown) => void> = [];
        automation.getSandboxAutomation.mockImplementation(
          () =>
            new Promise((resolve) => {
              answers.push(resolve);
            }),
        );
        const client = renderFailedPod();
        await waitFor(() => {
          expect(automation.getSandboxAutomation).toHaveBeenCalledTimes(1);
        });
        await chooseInRowMenu("Automations", "Retry");

        act(() => {
          useAuthStore.setState({
            status: "signed-in",
            contextMetadata: { userId: "u2", username: "grace" },
          });
        });
        await waitFor(() => {
          expect(automation.getSandboxAutomation).toHaveBeenCalledTimes(2);
        });
        for (const answer of answers) answer(answerWith([podAt(2)]));
        await waitFor(() => {
          expect(client.isFetching()).toBe(0);
        });

        expect(automation.openSandboxAutomation).not.toHaveBeenCalled();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(
          menuButton("Automations").getAttribute("aria-disabled"),
        ).not.toBe("true");
        expectNothingFiledOrClosed();
      });
    });

    it("closes Settings onto the reserved pane while the start is still pending", async () => {
      let finishStart: (result: {
        kind: "ok";
        sandbox: SandboxSummary;
        settled: boolean;
      }) => void = () => undefined;
      automation.openSandboxAutomation.mockReturnValue(
        new Promise((resolve) => {
          finishStart = resolve;
        }),
      );
      renderAutomations(new QueryClient(), automationsRow("stopped", null), {
        kind: "personal",
      });

      await chooseInRowMenu("Automations", "Open terminal");
      await waitFor(() => {
        expect(automation.openSandboxAutomation).toHaveBeenCalledTimes(1);
      });
      expect(automation.close).toHaveBeenCalledTimes(1);
      expect(
        useLandingPanelStore.getState().placeholder?.automation?.existing
          ?.hostId,
      ).toBe("host-automations");

      await act(async () => {
        finishStart({
          kind: "ok",
          sandbox: automationsRow("awake", null),
          settled: true,
        });
        await Promise.resolve();
      });

      await waitFor(expectTerminalOnAutomationsHost);
    });
  });

  it("still pins the composer to a running agent sandbox's host from its Open terminal", async () => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(SURFACE, "host-composer");
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-build",
          hostId: "host-build",
          state: "awake",
          burst: false,
          guestConfigured: true,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );

    await chooseInRowMenu("build-box", "Open terminal");

    expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
      "host-build",
    );
  });
});

describe("<SandboxRowActions /> a sandbox whose settings did not apply", () => {
  const REPAIR_METHOD = "host.sandbox.repairGuestConfiguration";
  /** The awake menu under the retry its host knows. */
  const UNREPAIRED = [
    "Open terminal",
    "Suspend",
    "Stop",
    "Choose another host",
    "—",
    "Rename",
    "—",
    "Destroy",
  ];
  function renderFailed(
    overrides: Partial<SandboxSummary>,
    settingsFailed: boolean,
  ): void {
    renderRow(
      <DrawnSandboxRowActions
        pod={null}
        summary={sandboxSummaryFixture({
          id: "sbx-failed",
          hostId: "host-failed",
          burst: false,
          guestConfigured: false,
          ...overrides,
        })}
        configuration={{ kind: "personal" }}
        credits={{ kind: "personal" }}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={settingsFailed}
      />,
    );
  }

  describe("on a host that negotiated the combined retry", () => {
    beforeEach(() => {
      settings.retrySupported.value = true;
      recordNegotiatedHostMethods("host-failed", [REPAIR_METHOD]);
    });

    it.each([
      { guestConfigured: false, settingsFailed: false },
      { guestConfigured: true, settingsFailed: true },
    ])(
      "puts Retry applying first for guestConfigured=$guestConfigured, settingsFailed=$settingsFailed",
      async ({ guestConfigured, settingsFailed }) => {
        renderFailed({ state: "awake", guestConfigured }, settingsFailed);

        expect(await rowMenu("build-box")).toEqual([
          "Retry applying",
          "—",
          ...UNREPAIRED,
        ]);
      },
    );

    it("retries with the combined retry, never the guest-only repair", async () => {
      renderFailed({ state: "awake" }, false);

      await chooseInRowMenu("build-box", "Retry applying");

      expect(settings.retry).toHaveBeenCalledTimes(1);
      expect(settings.retry.mock.calls[0][0]).toEqual({});
      expect(settings.legacy).not.toHaveBeenCalled();
    });

    it("leaves for a new task without the sandbox on Choose another host", async () => {
      useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
      renderFailed({ state: "awake" }, false);

      await chooseInRowMenu("build-box", "Choose another host");

      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(automation.close).toHaveBeenCalledTimes(1);
      expect(automation.activateTab).toHaveBeenCalledTimes(1);
    });
  });

  describe("on a host without the combined retry", () => {
    beforeEach(() => {
      settings.retrySupported.value = false;
      settings.legacySupported.value = true;
      recordNegotiatedHostMethods("host-failed", [REPAIR_METHOD]);
    });

    it("offers Repair setup for a sandbox whose setup really failed", async () => {
      renderFailed({ state: "awake" }, false);

      expect(await rowMenu("build-box")).toEqual([
        "Repair setup",
        "—",
        ...UNREPAIRED,
      ]);
    });

    it("runs the guest-only repair, never the combined retry", async () => {
      renderFailed({ state: "awake" }, false);

      await chooseInRowMenu("build-box", "Repair setup");

      expect(settings.retry).not.toHaveBeenCalled();
      expect(settings.legacy).toHaveBeenCalledTimes(1);
      expect(settings.legacy.mock.calls[0][0]).toEqual({});
    });

    it("offers no guest repair for an environment-only failure whose guest is fine", async () => {
      renderFailed({ state: "awake", guestConfigured: true }, true);

      expect(await rowMenu("build-box")).toEqual(UNREPAIRED);
    });

    it("offers no guest repair while the guest fact is unknown", async () => {
      renderFailed({ state: "awake", guestConfigured: null }, true);

      expect(await rowMenu("build-box")).toEqual(UNREPAIRED);
    });

    it("offers no repair when the repair method is present but its version is not known to be 1.0", async () => {
      settings.legacySupported.value = false;
      recordNegotiatedHostMethods("host-failed", [REPAIR_METHOD]);
      renderFailed({ state: "awake" }, false);

      expect(await rowMenu("build-box")).toEqual(UNREPAIRED);
    });

    it("offers no repair when the host has no repair method at all", async () => {
      settings.legacySupported.value = false;
      recordNegotiatedHostMethods("host-failed", ["terminal.plain.create"]);
      renderFailed({ state: "awake" }, false);

      expect(await rowMenu("build-box")).toEqual(UNREPAIRED);
    });
  });

  describe("keeps the lifecycle's own actions", () => {
    beforeEach(() => {
      settings.retrySupported.value = true;
      recordNegotiatedHostMethods("host-failed", [REPAIR_METHOD]);
    });

    it("starts a stopped sandbox and cannot stop or open a terminal on it", async () => {
      renderFailed({ state: "stopped" }, false);

      expect(await rowMenu("build-box")).toEqual([
        "Start",
        "Choose another host",
        "—",
        "Rename",
        "Idle settings…",
        "—",
        "Destroy",
      ]);
    });

    it("offers nothing to press on a sandbox being destroyed", () => {
      renderFailed({ state: "destroying" }, false);

      expect(screen.queryByRole("button")).toBeNull();
    });

    it.each(["stopping", "suspending"] as const)(
      "offers Destroy and another host while a sandbox is %s",
      async (state) => {
        renderFailed({ state }, false);

        expect(await rowMenu("build-box")).toEqual([
          "Choose another host",
          "—",
          "Destroy",
        ]);
      },
    );

    it("opens the Destroy confirmation from a failed ordinary sandbox row", async () => {
      renderFailed({ state: "failed", guestConfigured: true }, false);

      await chooseInRowMenu("build-box", "Destroy");

      expect(
        screen.getByRole("alertdialog", {
          name: "Destroy sandbox confirmation",
        }),
      ).toBeTruthy();
      expect(destroyMutate).not.toHaveBeenCalled();
    });

    it("still resumes a suspended sandbox", async () => {
      renderFailed({ state: "suspended" }, false);

      await chooseInRowMenu("build-box", "Resume");

      expect(verbMutate).toHaveBeenCalledExactlyOnceWith(
        "resume",
        expect.any(Object),
      );
    });
  });
});

describe("<SandboxRowActions /> a team pod's row", () => {
  const TEAM = {
    kind: "team",
    teamId: "team-acme",
    teamName: "Acme",
    environmentId: "env-acme",
  } as const;
  const LABEL = "Auto (Pod 2)";

  function pod(state: SandboxSummary["state"]): SandboxSummary {
    return sandboxSummaryFixture({
      id: "sbx-pod",
      displayName: "Auto",
      kind: "automation",
      state,
      environmentId: "env-acme",
    });
  }

  function renderPod(
    client: QueryClient,
    summary: SandboxSummary,
    rowPod: SandboxRowPod,
  ): void {
    renderRowIn(
      client,
      <DrawnSandboxRowActions
        summary={summary}
        pod={rowPod}
        configuration={TEAM}
        credits={TEAM}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={Date.now()}
        settingsFailed={false}
      />,
    );
  }

  it("offers Stop and Destroy on an awake pod, headed by its label, with no Resume or Suspend", async () => {
    renderPod(new QueryClient(), pod("awake"), {
      name: LABEL,
      lifecycle: true,
    });

    const menu = await openRowMenu(LABEL);
    expect(menuLines(menu)).toEqual([
      "Open terminal",
      "—",
      "Rename",
      "Stop",
      "—",
      "Destroy",
    ]);
    expect(within(menu).getByText(LABEL)).toBeTruthy();
  });

  it.each([
    { settingsFailed: true, guestConfigured: true },
    { settingsFailed: false, guestConfigured: false },
  ])(
    "confirms Stop from the menu on an awake pod with setup failure (%j)",
    async ({ settingsFailed, guestConfigured }) => {
      renderRowIn(
        new QueryClient(),
        <DrawnSandboxRowActions
          summary={{ ...pod("awake"), guestConfigured }}
          pod={{ name: LABEL, lifecycle: true }}
          configuration={TEAM}
          credits={TEAM}
          unreachable={false}
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={settingsFailed}
        />,
      );

      await chooseInRowMenu(LABEL, "Stop");

      const dialog = screen.getByTestId("sandbox-confirm-stop");
      expect(within(dialog).getByText(`Stop ${LABEL}?`)).toBeTruthy();
      expect(
        within(dialog).getByText(
          "Running shells stop. Files are kept. The next shell starts it again.",
        ),
      ).toBeTruthy();
      expect(verbMutate).not.toHaveBeenCalled();

      await userEvent.click(
        within(dialog).getByRole("button", { name: "Stop" }),
      );
      expect(verbMutate).toHaveBeenCalledTimes(1);
      expect(verbMutate).toHaveBeenCalledWith("stop", expect.any(Object));
    },
  );

  it.each([
    {
      name: "offers Start and Destroy on a released pod",
      state: "released",
      lifecycle: true,
      menu: ["Open terminal", "—", "Rename", "Start", "—", "Destroy"],
    },
    {
      name: "offers a pod no lifecycle action without lifecycle access",
      state: "awake",
      lifecycle: false,
      menu: ["Open terminal", "—", "Rename"],
    },
  ] as const)("$name", async ({ state, lifecycle, menu }) => {
    renderPod(new QueryClient(), pod(state), { name: LABEL, lifecycle });
    expect(await rowMenu(LABEL)).toEqual(menu);
  });

  it("shows no failure and no Retry for a Destroy that failed elsewhere while this row does not offer Destroy", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-pod", "destroy", "u1");
    renderPod(client, pod("awake"), { name: LABEL, lifecycle: false });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await rowMenu(LABEL)).toEqual(["Open terminal", "—", "Rename"]);
  });

  it("reopens the Destroy confirmation, naming the label, on Retry of a failed Destroy, and sends nothing", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-pod", "destroy", "u1");
    renderPod(client, pod("awake"), { name: LABEL, lifecycle: true });
    await chooseInRowMenu(LABEL, "Retry destroy");
    expect(screen.getByRole("alertdialog").textContent).toBe(
      "Destroy Auto (Pod 2)?",
    );
    expect(destroyMutate).not.toHaveBeenCalled();
    expect(verbMutate).not.toHaveBeenCalled();
  });

  it("reopens the Stop confirmation, naming the label, on Retry of a failed Stop, and sends nothing", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-pod", "stop", "u1");
    renderPod(client, pod("awake"), { name: LABEL, lifecycle: true });
    await chooseInRowMenu(LABEL, "Retry stop");
    expect(screen.getByRole("dialog", { name: `Stop ${LABEL}?` })).toBeTruthy();
    expect(verbMutate).not.toHaveBeenCalled();
    expect(destroyMutate).not.toHaveBeenCalled();
  });

  it("names the label in the menu button and the Destroy confirmation", async () => {
    renderPod(new QueryClient(), pod("awake"), {
      name: LABEL,
      lifecycle: true,
    });
    await chooseInRowMenu(LABEL, "Destroy");
    expect(screen.getByRole("alertdialog").textContent).toBe(
      "Destroy Auto (Pod 2)?",
    );
  });
});
