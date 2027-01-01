import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import {
  chatSandboxStateLine,
  sandboxWaitLine,
} from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import { DrawnSandboxRowActions } from "@/components/settings/panels/__tests__/drawn-sandbox-row-actions-fixture";
import { menuLines } from "@/components/settings/panels/__tests__/sandbox-row-menu-fixture";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import {
  resolveChatSandbox,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
import { sandboxMutationKeys } from "@/lib/query-keys";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  configurations: [] as SandboxPageConfiguration[],
  environments: undefined as EnvironmentListResponseV11 | undefined,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://example.test" }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
// The pod's Settings row reads its host's settings RPC; no host answers here.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: mocks.environments }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: mocks.configurations,
      teamEnvironmentIds: new Set<string>(),
      complete: false,
      personalEnvironmentId:
        mocks.environments?.environments.find(
          (environment) => environment.ownerKind === "user",
        )?.environmentId ?? null,
    }),
  }),
);

const TEAM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-acme",
  teamName: "Acme",
  environmentId: "env-acme",
};
/** The person's own environment, as the environment list names it. */
const PERSONAL_ENVIRONMENTS: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: "env-personal",
      ownerKind: "user",
      ownerId: "test-user",
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: "personal-handle",
    },
  ],
};
/** A team pod whose start failed, in Acme's environment. */
const FAILED_POD = sandboxSummaryFixture({
  id: "sbx-pod",
  displayName: "Auto",
  kind: "automation",
  state: "failed",
  environmentId: "env-acme",
});
let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  mocks.binding = createFakeSandboxBinding();
  mocks.configurations = [{ kind: "personal" }, TEAM];
  mocks.environments = undefined;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "test-user", username: "test-member" },
  });
  clearSandboxPageRequest();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  client.clear();
  mocks.binding = null;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  clearSandboxPageRequest();
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

function FailedChatLine(props: { readonly summary: SandboxSummary }) {
  const view = resolveChatSandbox(
    { kind: "failed", sandbox: props.summary },
    {
      reachable: false,
      ownedByViewer: true,
      environmentOwned: true,
      startAsked: false,
    },
  );
  const line = chatSandboxStateLine(view.line, null);
  return (
    <div>
      {line?.line}
      {line?.actions}
    </div>
  );
}

function mount(summary: SandboxSummary) {
  return render(
    <QueryClientProvider client={client}>
      <FailedChatLine summary={summary} />
    </QueryClientProvider>,
  );
}

/** Answers Acme's pod list with the failed pod in slot 1. */
function answerPodList(binding: FakeSandboxBinding): void {
  binding.auth.getSandboxAutomation.mockResolvedValue({
    kind: "ok",
    automation: {
      available: true,
      sandbox: null,
      pods: [{ sandbox: FAILED_POD, ordinal: 1, liveShells: 0, headroom: 1 }],
    },
  });
}

/** Holds the pod's open until the returned release answers it. */
function holdOpen(binding: FakeSandboxBinding): () => void {
  let answer: () => void = () => undefined;
  binding.auth.openSandboxAutomation.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = () =>
          resolve({
            kind: "ok",
            sandbox: { ...FAILED_POD, state: "awake" },
            settled: true,
          });
      }),
  );
  return () => answer();
}

async function openDestroyDialog(
  summary: SandboxSummary,
): Promise<HTMLElement> {
  await userEvent.click(
    screen.getByRole("button", { name: `Destroy ${summary.displayName}` }),
  );
  return screen.findByRole("dialog", {
    name: `Destroy ${summary.displayName}?`,
  });
}

describe("the chat's own actions beside a sandbox line", () => {
  const VIEWER = {
    reachable: false,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: false,
  } as const;
  const lineOf = (state: ChatSandboxState) =>
    chatSandboxStateLine(
      resolveChatSandbox(state, VIEWER).line,
      <button type="button">Change host</button>,
    );

  it.each([
    ["suspended", "Checking whose credits it uses before it can resume."],
    ["stopped", "Checking whose credits it uses before it can start."],
  ] as const)(
    "rides with a %s sandbox whose payer is not known yet, which says what it waits for",
    (state, waitsFor) => {
      const line = lineOf({
        kind: "resting",
        sandbox: sandboxSummaryFixture({ displayName: "build-box", state }),
        configuration: null,
      });

      expect(line?.line).toBe(`build-box is ${state}. ${waitsFor}`);
      render(<>{line?.actions}</>);
      expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    },
  );

  it("rides with a sandbox whose state is not known", () => {
    render(<>{lineOf({ kind: "pending", name: "build-box" })?.actions}</>);

    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
  });

  it("stays out while the sandbox moves by itself", () => {
    const line = lineOf({
      kind: "moving",
      sandbox: sandboxSummaryFixture({ state: "resuming" }),
      state: "resuming",
      configuration: null,
    });

    expect(line).not.toBeNull();
    expect(line?.actions).toBeNull();
  });

  it.each([
    ["resuming", true],
    ["starting", true],
    ["destroying", false],
  ] as const)(
    "%s counts as a wait the loading body says: %s, whoever pays for the sandbox",
    (state, waits) => {
      const { line } = resolveChatSandbox(
        {
          kind: "moving",
          sandbox: sandboxSummaryFixture({ state }),
          state,
          configuration: null,
        },
        VIEWER,
      );

      expect(line).not.toBeNull();
      expect(sandboxWaitLine(line)?.line).toBe(waits ? line?.text : undefined);
    },
  );
});

describe("a failed sandbox's chat actions", () => {
  it("allows a personal environment id only after the environment list identifies it as Personal", async () => {
    const summary = sandboxSummaryFixture({
      state: "failed",
      environmentId: "env-personal",
    });
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    const mounted = mount(summary);
    expect(
      screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
    ).toBe(true);

    mocks.environments = PERSONAL_ENVIRONMENTS;
    mounted.rerender(
      <QueryClientProvider client={client}>
        <FailedChatLine summary={summary} />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: "env-personal" }),
      ),
    );
  });

  it.each([null, { userId: "another-member", displayName: "Dana" }])(
    "holds Retry until the sandbox's own team resolves (creator %j)",
    async (createdBy) => {
      const summary = sandboxSummaryFixture({
        state: "failed",
        environmentId: "env-acme",
        createdBy,
      });
      const binding = mocks.binding;
      if (binding === null) throw new Error("expected the signed-in binding");
      const accepted = sandboxSummaryFixture({ state: "creating" });
      binding.auth.createSandbox.mockResolvedValue({
        kind: "ok",
        accepted: {
          sandboxId: accepted.id,
          hostId: accepted.hostId,
          sandbox: accepted,
        },
      });
      mocks.configurations = [
        { kind: "personal" },
        { ...TEAM, environmentId: "env-other" },
      ];
      mocks.environments = {
        environments: [
          {
            environmentId: "env-acme",
            ownerKind: "organization",
            ownerId: "team-acme",
            roomId: "room-acme",
            label: "Acme",
            effectiveRole: "admin",
            kind: "team",
            hostCount: 1,
            providerHandle: "acme-handle",
          },
        ],
      };
      const mounted = mount(summary);
      expect(
        screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
      ).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(binding.auth.createSandbox).not.toHaveBeenCalled();

      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
      const dialog = await openDestroyDialog(summary);
      expect(binding.auth.destroySandbox).not.toHaveBeenCalled();
      expect(
        within(dialog).getByTestId("confirm-action").hasAttribute("disabled"),
      ).toBe(true);
      await userEvent.keyboard("{Escape}");
      mocks.configurations = [{ kind: "personal" }, TEAM];
      mounted.rerender(
        <QueryClientProvider client={client}>
          <FailedChatLine summary={summary} />
        </QueryClientProvider>,
      );
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      expect(binding.auth.createSandbox.mock.calls[0]?.[0]).toMatchObject({
        os: summary.os,
        cpus: summary.cpus,
        memoryMb: summary.memoryMb,
        diskMb: summary.diskMb,
        region: summary.region,
        displayName: summary.displayName,
        idleMinutes: summary.idleMinutes,
        burst: false,
        createdByHostId: null,
        createdByAgentId: null,
        environmentId: "env-acme",
        destroyAfterRestingMinutes: 0,
        createdByTaskId: null,
      });
    },
  );

  it("keeps burst Retry suppressed while Details and confirmed Destroy act on this sandbox", async () => {
    const summary = sandboxSummaryFixture({ state: "failed", burst: true });
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    mount(summary);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: summary.id,
      created: null,
      returnTo: null,
    });

    const dialog = await openDestroyDialog(summary);
    expect(binding.auth.destroySandbox).not.toHaveBeenCalled();
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Type the name to confirm" }),
      summary.displayName,
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Destroy" }),
    );
    await waitFor(() =>
      expect(binding.auth.destroySandbox).toHaveBeenCalledWith(
        summary.id,
        false,
        true,
      ),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });

  it("keeps an ordinary failed sandbox's failed Destroy with a Retry that asks in the Destroy dialog first", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-failed",
      displayName: "build-box",
      state: "failed",
    });
    await leaveFailedSandboxOperation(
      client,
      summary.id,
      "destroy",
      "test-user",
    );
    mount(summary);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn't destroy build-box");
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Destroy build-box?",
    });
    expect(mocks.binding?.auth.destroySandbox).not.toHaveBeenCalled();

    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Type the name to confirm" }),
      summary.displayName,
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Destroy" }),
    );
    await waitFor(() =>
      expect(
        mocks.binding?.auth.destroySandbox,
      ).toHaveBeenCalledExactlyOnceWith(summary.id, false, true),
    );
  });

  it("retries a failed team pod by starting it through Automations, never asking for a new sandbox", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "ok",
      sandbox: { ...FAILED_POD, state: "awake" },
      settled: true,
    });
    mount(FAILED_POD);

    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: FAILED_POD.id,
      created: null,
      returnTo: null,
    });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledWith({
        environmentId: "env-acme",
        ordinal: 1,
      }),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });

  it("holds a failed team pod's Retry until its team resolves, then starts it through Automations", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "ok",
      sandbox: { ...FAILED_POD, state: "awake" },
      settled: true,
    });
    mocks.configurations = [{ kind: "personal" }];
    const mounted = mount(FAILED_POD);
    const held = screen.getByRole("button", { name: "Retry" });
    expect(held.hasAttribute("disabled")).toBe(true);
    await userEvent.click(held);
    expect(binding.auth.openSandboxAutomation).not.toHaveBeenCalled();
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();

    mocks.configurations = [{ kind: "personal" }, TEAM];
    mounted.rerender(
      <QueryClientProvider client={client}>
        <FailedChatLine summary={FAILED_POD} />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledWith({
        environmentId: "env-acme",
        ordinal: 1,
      }),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });

  it("retries a failed personal Automations host by starting it, never asking for a new sandbox", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    mocks.environments = PERSONAL_ENVIRONMENTS;
    const host = sandboxSummaryFixture({
      id: "sbx-automations",
      displayName: "Automations",
      kind: "automation",
      state: "failed",
      environmentId: "env-personal",
    });
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "ok",
      sandbox: { ...host, state: "awake" },
      settled: true,
    });
    mount(host);

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledWith(null),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });

  it("says nothing of a team pod's Destroy that failed on another surface, which this slot does not offer, and gives it no Retry", async () => {
    const pod = sandboxSummaryFixture({
      id: "sbx-pod",
      displayName: "Auto",
      kind: "automation",
      state: "failed",
    });
    await leaveFailedSandboxOperation(client, pod.id, "destroy", "test-user");
    mount(pod);

    expect(screen.queryByRole("button", { name: "Destroy Auto" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen
        .getAllByRole("button", { name: "Retry" })
        .map((button) => button.getAttribute("data-testid")),
    ).toEqual(["sandbox-row-retry"]);
    expect(mocks.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });
});

describe("one Retry per failed pod across surfaces", () => {
  const SETTINGS = "Settings row";

  function regionNamed(name: string): HTMLElement {
    return screen.getByRole("region", { name });
  }

  /** A chat slot's Retry button, or the Settings row's "⋯". */
  function controlIn(region: string): HTMLElement {
    const scope = within(regionNamed(region));
    return region === SETTINGS
      ? scope.getByRole("button", { name: "Actions for Auto (Pod 2)" })
      : scope.getByTestId("sandbox-row-retry");
  }

  function held(control: HTMLElement): boolean {
    return (
      control.hasAttribute("disabled") ||
      control.getAttribute("aria-disabled") === "true"
    );
  }

  /** Opens the Settings row's menu in the same tick, so fake timers hold. */
  function openSettingsMenu(): HTMLElement {
    fireEvent.keyDown(controlIn(SETTINGS), { key: "Enter" });
    return screen.getByRole("menu");
  }

  /** What a press of Retry clicks: on the Settings row, the menu's item. */
  function retryTarget(region: string): HTMLElement {
    return region === SETTINGS
      ? within(openSettingsMenu()).getByRole("menuitem", { name: "Retry" })
      : controlIn(region);
  }

  function pressRetry(region: string): void {
    fireEvent.click(retryTarget(region));
  }

  /** Presses both, lets the first open finish, and counts what was sent. */
  async function pressBoth(
    binding: FakeSandboxBinding,
    release: () => void,
    first: string,
    second: string,
  ): Promise<void> {
    const controls = [controlIn(first), controlIn(second)] as const;
    // Found before the act, so neither press sees the other drawn as pending.
    const firstTarget = retryTarget(first);
    const secondTarget = retryTarget(second);
    act(() => {
      fireEvent.click(firstTarget);
      fireEvent.click(secondTarget);
    });
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1),
    );
    expect(held(controls[1])).toBe(true);
    act(() => {
      release();
    });
    await waitFor(() => expect(held(controls[0])).toBe(false));
    expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
  }

  it("sends one open for two chat slots on the pod, and draws the other's Retry pending", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    const release = holdOpen(binding);
    render(
      <QueryClientProvider client={client}>
        <section aria-label="First chat">
          <FailedChatLine summary={FAILED_POD} />
        </section>
        <section aria-label="Second chat">
          <FailedChatLine summary={FAILED_POD} />
        </section>
      </QueryClientProvider>,
    );
    await pressBoth(binding, release, "First chat", "Second chat");
  });

  it("sends one open for a chat slot and the pod's Settings row", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    const release = holdOpen(binding);
    render(slotAndSettingsTree({ chat: true, settings: FAILED_POD }));
    await pressBoth(binding, release, "Chat", "Settings row");
  });

  /** The failed attempt's sentence: the Settings row says it on line 2. */
  function errorIn(region: string): string | null {
    const alert = within(regionNamed(region)).queryByRole("alert");
    if (alert === null) return null;
    return region === SETTINGS
      ? within(alert).getByTestId("sandboxes-row-next").textContent
      : alert.textContent;
  }

  function settingsState(): string | null {
    return within(regionNamed(SETTINGS)).getByTestId("sandboxes-row-state")
      .textContent;
  }

  it("ends the Settings row's Try again once the chat starts the pod, while in flight and after", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    const release = holdOpen(binding);
    binding.auth.openSandboxAutomation.mockResolvedValueOnce({
      kind: "network-error",
      detail: "offline",
    });
    render(slotAndSettingsTree({ chat: true, settings: FAILED_POD }));
    pressRetry("Settings row");
    await waitFor(() =>
      expect(errorIn("Settings row")).toBe(
        "Couldn't start Automations. Try again.",
      ),
    );

    pressRetry("Chat");
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(2),
    );
    expect(held(controlIn(SETTINGS))).toBe(true);
    expect(errorIn("Settings row")).toBeNull();
    expect(errorIn("Chat")).toBeNull();

    act(() => {
      release();
    });
    await waitFor(() => expect(held(controlIn("Chat"))).toBe(false));
    expect(errorIn("Settings row")).toBeNull();
    expect(errorIn("Chat")).toBeNull();
  });

  it("shows Try again only on the surface whose own attempt failed last", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    render(slotAndSettingsTree({ chat: true, settings: FAILED_POD }));
    pressRetry("Chat");
    await waitFor(() =>
      expect(errorIn("Chat")).toBe("Couldn't start Automations. Try again."),
    );
    expect(errorIn("Settings row")).toBeNull();
  });

  it("sends one open for two presses on one slot before it draws pending", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    const release = holdOpen(binding);
    mount(FAILED_POD);
    const retry = screen.getByTestId("sandbox-row-retry");
    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    await waitFor(() =>
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1),
    );
    act(() => {
      release();
    });
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
  });

  async function settleFakeTimerRetry(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }

  /** Advances past a timer boundary and flushes TanStack Query's 0ms notify batch. */
  async function advanceFakeTimersAndNotify(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.advanceTimersByTimeAsync(1);
    });
  }

  function cachedRetryCount(): number {
    return client.getMutationCache().findAll({
      mutationKey: sandboxMutationKeys.automationRetry(
        "test-user",
        "env-acme",
        FAILED_POD.id,
      ),
      exact: true,
    }).length;
  }

  function slotAndSettingsTree(shown: {
    readonly chat: boolean;
    readonly settings: SandboxSummary | null;
  }) {
    return (
      <QueryClientProvider client={client}>
        {shown.chat ? (
          <section aria-label="Chat">
            <FailedChatLine summary={FAILED_POD} />
          </section>
        ) : null}
        {shown.settings !== null ? (
          <section aria-label="Settings row">
            <DrawnSandboxRowActions
              summary={shown.settings}
              pod={{ name: "Auto (Pod 2)", lifecycle: true }}
              configuration={TEAM}
              credits={TEAM}
              unreachable={false}
              payerLost={false}
              frozenOffersAddCredits={false}
              now={Date.now()}
              settingsFailed={false}
            />
          </section>
        ) : null}
      </QueryClientProvider>
    );
  }

  it("releases the mutation cache subscription when the last retry surface closes", () => {
    const cache = client.getMutationCache();
    const view = mount(FAILED_POD);
    expect(screen.getByTestId("sandbox-row-retry")).toBeTruthy();
    view.unmount();
    expect(cache.hasListeners()).toBe(false);
  });

  it("drops the Settings retry error when the same pod refreshes to awake", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    const view = render(
      slotAndSettingsTree({ chat: false, settings: FAILED_POD }),
    );
    pressRetry("Settings row");
    await screen.findByRole("alert");
    expect(errorIn(SETTINGS)).toBe("Couldn't start Automations. Try again.");

    view.rerender(
      slotAndSettingsTree({
        chat: false,
        settings: { ...FAILED_POD, state: "awake" },
      }),
    );
    expect(settingsState()).toBe("Awake");
    expect(errorIn("Settings row")).toBeNull();

    view.rerender(slotAndSettingsTree({ chat: false, settings: FAILED_POD }));
    const menu = openSettingsMenu();
    expect(menuLines(menu)[0]).toBe("Retry");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(errorIn("Settings row")).toBeNull();
  });

  it("retires a Settings lookup error if the same pod starts and fails without reaching awake", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    client.setDefaultOptions({
      ...client.getDefaultOptions(),
      queries: { retry: false },
    });
    binding.auth.getSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    const view = render(
      slotAndSettingsTree({ chat: false, settings: FAILED_POD }),
    );
    pressRetry("Settings row");
    await screen.findByRole("alert");
    expect(errorIn(SETTINGS)).toBe("Couldn't look up this host. Try again.");

    view.rerender(
      slotAndSettingsTree({
        chat: false,
        settings: { ...FAILED_POD, state: "starting" },
      }),
    );
    expect(settingsState()).toBe("Starting…");
    expect(errorIn("Settings row")).toBeNull();

    view.rerender(slotAndSettingsTree({ chat: false, settings: FAILED_POD }));
    expect(errorIn("Settings row")).toBeNull();
    expect(binding.auth.openSandboxAutomation).not.toHaveBeenCalled();

    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    pressRetry("Settings row");
    await screen.findByRole("alert");
    expect(errorIn(SETTINGS)).toBe("Couldn't start Automations. Try again.");
    expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
  });

  it("keeps the Settings row's ended Try again hidden after the chat that started the pod unmounts and its attempt is collected", async () => {
    vi.useFakeTimers();
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation
      .mockResolvedValueOnce({ kind: "network-error", detail: "offline" })
      .mockResolvedValueOnce({
        kind: "ok",
        sandbox: { ...FAILED_POD, state: "awake" },
        settled: true,
      });
    const view = render(
      slotAndSettingsTree({ chat: true, settings: FAILED_POD }),
    );

    pressRetry("Settings row");
    await settleFakeTimerRetry();
    expect(errorIn("Settings row")).toBe(
      "Couldn't start Automations. Try again.",
    );

    pressRetry("Chat");
    await settleFakeTimerRetry();
    expect(errorIn("Settings row")).toBeNull();
    expect(cachedRetryCount()).toBe(2);

    view.rerender(slotAndSettingsTree({ chat: false, settings: FAILED_POD }));
    await advanceFakeTimersAndNotify(300_000);
    expect(cachedRetryCount()).toBe(1);
    expect(errorIn("Settings row")).toBeNull();
  });

  it("keeps Try again on the chat slot that failed last after its earlier attempt is collected", async () => {
    vi.useFakeTimers();
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    render(
      <QueryClientProvider client={client}>
        <section aria-label="First chat">
          <FailedChatLine summary={FAILED_POD} />
        </section>
        <section aria-label="Second chat">
          <FailedChatLine summary={FAILED_POD} />
        </section>
      </QueryClientProvider>,
    );

    pressRetry("First chat");
    await settleFakeTimerRetry();
    pressRetry("Second chat");
    await settleFakeTimerRetry();
    pressRetry("First chat");
    await settleFakeTimerRetry();
    expect(cachedRetryCount()).toBe(3);
    expect({
      first: errorIn("First chat"),
      second: errorIn("Second chat"),
    }).toEqual({
      first: "Couldn't start Automations. Try again.",
      second: null,
    });

    await advanceFakeTimersAndNotify(300_000);
    expect(cachedRetryCount()).toBe(2);
    expect({
      first: errorIn("First chat"),
      second: errorIn("Second chat"),
    }).toEqual({
      first: "Couldn't start Automations. Try again.",
      second: null,
    });
  });

  it("keeps the chat's Try again visible across both collections after Settings fails, unmounts, and the chat fails again", async () => {
    vi.useFakeTimers();
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    answerPodList(binding);
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    const view = render(
      slotAndSettingsTree({ chat: true, settings: FAILED_POD }),
    );

    pressRetry("Chat");
    await settleFakeTimerRetry();
    pressRetry("Settings row");
    await settleFakeTimerRetry();
    view.rerender(slotAndSettingsTree({ chat: true, settings: null }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    pressRetry("Chat");
    await settleFakeTimerRetry();
    expect(cachedRetryCount()).toBe(3);
    expect(errorIn("Chat")).toBe("Couldn't start Automations. Try again.");

    await advanceFakeTimersAndNotify(299_000);
    expect(cachedRetryCount()).toBe(2);
    expect(errorIn("Chat")).toBe("Couldn't start Automations. Try again.");

    await advanceFakeTimersAndNotify(1_000);
    expect(cachedRetryCount()).toBe(1);
    expect(errorIn("Chat")).toBe("Couldn't start Automations. Try again.");
  });
});
