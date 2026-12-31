import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT } from "@traycer/protocol/host/sandbox-control";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import {
  resolveChatSandbox,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SandboxBillingRuntime } from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@/lib/host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  environmentRole: "admin" as "admin" | "editor",
  requestFleetRefresh: vi.fn(),
  useRuntimeBinding: false,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () =>
      mocks.useRuntimeBinding ? actual.useHostBinding() : mocks.binding,
  };
});
// The pod Stop dialog reads the host's running sessions; this suite has no
// host runtime.
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));
vi.mock("@/lib/host/fleet-refresh", () => ({
  requestFleetRefresh: mocks.requestFleetRefresh,
}));

const FROZEN_AT = Date.UTC(2026, 9, 20, 6, 21);
const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "billing-host",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "1.2.3",
  pid: 4242,
  systemHostName: "test-machine",
  displayName: "test-machine",
  availability: "available",
};

const environmentListRequests: number[] = [];

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
    shareableTeams: [],
  });
}

function renderFooter(state: ChatSandboxState): {
  readonly queryClient: QueryClient;
  readonly rerenderState: (nextState: ChatSandboxState) => void;
} {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  if (
    state.kind === "resting" &&
    state.configuration !== null &&
    state.configuration.kind === "team"
  ) {
    mocks.binding?.auth.getTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: "team-a",
    });
  }
  mocks.useRuntimeBinding = true;
  const renderTree = (currentState: ChatSandboxState) => (
    <SandboxBillingRuntime
      answer={{ kind: "ready", role: mocks.environmentRole }}
      environmentId="team-a"
      hostId="billing-host"
      queryClient={queryClient}
      onBinding={(runtimeBinding: HostRuntimeBinding<HostRpcRegistry>) => {
        const fakeBinding = mocks.binding;
        if (fakeBinding === null) {
          throw new Error("the fake AuthService answers were not prepared");
        }
        vi.spyOn(runtimeBinding.auth, "getTeamEnvironment").mockImplementation(
          (teamId) => fakeBinding.auth.getTeamEnvironment(teamId),
        );
        vi.spyOn(runtimeBinding.auth, "runSandboxVerb").mockImplementation(
          (sandboxId, verb, gesture, timeoutMs) =>
            fakeBinding.auth.runSandboxVerb(
              sandboxId,
              verb,
              gesture,
              timeoutMs,
            ),
        );
        vi.spyOn(runtimeBinding.auth, "listSandboxes").mockImplementation(() =>
          fakeBinding.auth.listSandboxes(),
        );
      }}
      onEnvironmentListRead={() => {
        environmentListRequests.push(1);
      }}
    >
      <ChatSandboxFooter
        line={
          resolveChatSandbox(currentState, {
            reachable: false,
            ownedByViewer: true,
            environmentOwned: false,
            startAsked: false,
          }).line
        }
        typingStarts
        changeHost={null}
      />
    </SandboxBillingRuntime>
  );
  const view = render(renderTree(state));
  return {
    queryClient,
    rerenderState: (nextState) => view.rerender(renderTree(nextState)),
  };
}

function renderUnreachableFooter(state: ChatSandboxState): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: LOCAL_HOST,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  mocks.useRuntimeBinding = false;
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <ChatSandboxFooter
          line={
            resolveChatSandbox(state, {
              reachable: false,
              ownedByViewer: true,
              environmentOwned: false,
              startAsked: false,
            }).line
          }
          typingStarts
          changeHost={null}
        />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

function unreachable(): ChatSandboxState {
  return {
    kind: "unreachable",
    configuration: null,
    sandbox: sandboxSummaryFixture({
      id: "sbx-unreachable",
      displayName: "e2e-sbx-live",
      state: "awake",
    }),
    lastSeenAt: Date.now() - 7 * 60_000 - 20_000,
  };
}

function frozenTeam(
  state: "stopped" | "suspended" | "awake",
): ChatSandboxState {
  return {
    kind: "resting",
    sandbox: sandboxSummaryFixture({
      id: "sbx-frozen-team",
      displayName: "e2e-sbx-team",
      state,
      environmentId: "team-a",
      frozen: true,
      frozenAt: FROZEN_AT,
    }),
    configuration: { kind: "team", teamId: "team-a", teamName: "Acme" },
  };
}

async function waitForEnvironmentList(queryClient: QueryClient): Promise<void> {
  await waitFor(() => {
    expect(environmentListRequests.length).toBeGreaterThan(0);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            query.queryKey.includes("environment.list") &&
            query.state.status === "success",
        ),
    ).toBe(true);
  });
}

function insufficientCreditRefusal(): Extract<
  SandboxControlFailure,
  { readonly kind: "refused" }
> {
  return {
    kind: "refused",
    status: 402,
    code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
    reason: null,
    shortfallMc: 1_250,
    creditSource: "team-allowance",
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

beforeEach(() => {
  mocks.binding = createFakeSandboxBinding();
  mocks.environmentRole = "admin";
  mocks.useRuntimeBinding = false;
  environmentListRequests.length = 0;
  mocks.requestFleetRefresh.mockReset();
  clearSandboxPageRequest();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  signedInAs("viewer");
});

afterEach(() => {
  cleanup();
  mocks.binding = null;
  mocks.useRuntimeBinding = false;
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
  });
});

describe("<ChatSandboxFooter /> lifecycle failures", () => {
  it("shows a team's frozen refusal without a HostRuntimeProvider", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <QueryClientProvider client={queryClient}>
          <SandboxOperationFailure
            sandboxId="sbx-frozen-team"
            name="e2e-sbx-team"
            configuration={{
              kind: "team",
              teamId: "team-a",
              teamName: "Acme",
            }}
            operation={{
              kind: "failed",
              verb: "resume",
              error: new SandboxOperationError(refusal(402, "sandbox_frozen")),
              code: "sandbox_frozen",
              reference: "SBX-0507",
              record: 1,
            }}
            busy={false}
            onDetails={null}
            onRetry={null}
          />
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't resume e2e-sbx-team. This sandbox is out of credits. Acme's bundle is out.",
    );
    expect(screen.queryByRole("button", { name: "Add credits ↗" })).toBeNull();
  });

  it("shows a refused Stop with Retry, hides it for another account, and retries the same Stop", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("the sandbox binding is missing");
    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(409, "sandbox_busy"),
    );

    renderUnreachableFooter(unreachable());
    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't stop e2e-sbx-live");
    expect(alert.textContent).toContain("SBX-0701");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await userEvent.click(
      within(alert).getByRole("button", { name: "Details" }),
    );
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-unreachable",
      created: null,
      returnTo: null,
    });

    signedInAs("other-viewer");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    signedInAs("viewer");
    await screen.findByRole("alert");

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(binding.auth.runSandboxVerb.mock.calls).toEqual([
      [
        "sbx-unreachable",
        "stop",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      ],
      [
        "sbx-unreachable",
        "stop",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      ],
    ]);
  });

  it("asks again in the pod Stop dialog on Retry of an unreachable pod's refused Stop, and sends no second Stop", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("the sandbox binding is missing");
    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(409, "sandbox_busy"),
    );

    renderUnreachableFooter({
      kind: "unreachable",
      configuration: null,
      sandbox: sandboxSummaryFixture({
        id: "sbx-unreachable",
        displayName: "e2e-pod",
        kind: "automation",
        state: "awake",
      }),
      lastSeenAt: null,
    });
    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await screen.findByRole("alert");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Stop e2e-pod?");
    expect(dialog.textContent).toContain(
      "Running shells stop. Files are kept. The next shell starts it again.",
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("shows a failed Stop with the same action-level Retry", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("the sandbox binding is missing");
    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      kind: "network-error",
      detail: "the host did not answer",
    });

    renderUnreachableFooter(unreachable());
    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't stop e2e-sbx-live");
    expect(alert.textContent).toContain("SBX-0701");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await userEvent.click(
      within(alert).getByRole("button", { name: "Details" }),
    );
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-unreachable",
      created: null,
      returnTo: null,
    });
  });

  it.each([
    { state: "stopped", verb: "start" },
    { state: "suspended", verb: "resume" },
  ] as const)(
    "shows the team credit refusal and retries the same $verb action for a frozen $state sandbox",
    async ({ state, verb }) => {
      const binding = mocks.binding;
      if (binding === null) throw new Error("the sandbox binding is missing");
      binding.auth.runSandboxVerb
        .mockResolvedValueOnce(insufficientCreditRefusal())
        .mockResolvedValueOnce({
          kind: "ok",
          settled: true,
          state: "awake",
        });

      const { queryClient } = renderFooter(frozenTeam(state));
      const action = await screen.findByRole("button", {
        name: "Resume",
      });
      await userEvent.click(action);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(`Couldn't ${verb} e2e-sbx-team`);
      expect(alert.textContent).toContain("Acme allowance");
      expect(alert.textContent).toContain("$1.25");
      expect(alert.textContent).toContain("wakes it for an hour");
      await waitForEnvironmentList(queryClient);
      expect(
        screen.getByRole("button", { name: "Add credits ↗" }),
      ).toBeTruthy();

      await userEvent.click(
        within(alert).getByRole("button", { name: "Details" }),
      );
      expect(useSandboxPageRequestStore.getState().request).toEqual({
        sandboxId: "sbx-frozen-team",
        created: null,
        returnTo: null,
      });

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(
        binding.auth.runSandboxVerb.mock.calls.map((call) => call[1]),
      ).toEqual([verb, verb]);
    },
  );

  it("keeps frozen-awake team Resume pending until the chat no longer reports frozen", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("the sandbox binding is missing");
    const resume = Promise.withResolvers<{
      kind: "ok";
      settled: boolean;
      state: "awake";
    }>();
    binding.auth.runSandboxVerb.mockImplementation(() => resume.promise);
    const { rerenderState } = renderFooter(frozenTeam("awake"));
    const action = await screen.findByRole("button", { name: "Resume" });
    await userEvent.click(action);
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );
    expect((action as HTMLButtonElement).disabled).toBe(true);
    expect(action.querySelector('[aria-hidden="true"]')).not.toBeNull();

    rerenderState({ kind: "none" });
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    await act(async () => {
      resume.resolve({ kind: "ok", settled: true, state: "awake" });
      await resume.promise;
    });
  });

  it("keeps Add credits off an Editor's frozen team refusal", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("the sandbox binding is missing");
    mocks.environmentRole = "editor";
    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      insufficientCreditRefusal(),
    );

    const { queryClient } = renderFooter(frozenTeam("suspended"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Resume" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Acme allowance");
    expect(alert.textContent).toContain("$1.25");
    expect(alert.textContent).toContain("wakes it for an hour");
    await waitForEnvironmentList(queryClient);
    expect(
      within(alert).queryByRole("button", { name: "Add credits ↗" }),
    ).toBeNull();
  });
});
