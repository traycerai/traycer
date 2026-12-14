import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { chatSandboxStateLine } from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxUnansweredError } from "@/hooks/sandboxes/sandbox-operation-request";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { useChatSandboxEvidence } from "@/hooks/sandboxes/use-chat-sandbox-state";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxDetailsStore } from "@/stores/sandboxes/sandbox-details-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  beginSandboxRead,
  observeSandboxOperations,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";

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
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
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
  useSandboxDetailsStore.setState({ sandboxId: null });
});

afterEach(() => {
  cleanup();
  client.clear();
  mocks.binding = null;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSandboxDetailsStore.setState({ sandboxId: null });
  useEndedSandboxHostsStore.setState({ byHostId: {} });
});

function FailedChatLine(props: { readonly summary: SandboxSummary }) {
  const state = { kind: "failed", sandbox: props.summary } as const;
  const evidence = useChatSandboxEvidence(state);
  const view = resolveChatSandbox(
    state,
    {
      reachable: false,
      ownedByViewer: true,
      environmentOwned: true,
    },
    evidence,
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

    mocks.environments = {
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
    expect(useSandboxDetailsStore.getState().sandboxId).toBe(summary.id);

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
      ),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });
});

function UnconfiguredRestingLine(props: { readonly summary: SandboxSummary }) {
  const state = {
    kind: "resting",
    sandbox: props.summary,
    configuration: null,
  } as const;
  const evidence = useChatSandboxEvidence(state);
  const view = resolveChatSandbox(
    state,
    { reachable: false, ownedByViewer: true, environmentOwned: true },
    evidence,
  );
  const line = chatSandboxStateLine(view.line, null);
  return (
    <div>
      {line?.line}
      {line?.actions}
    </div>
  );
}

describe("a resting sandbox's slot line", () => {
  const summary = sandboxSummaryFixture({ state: "stopped" });

  async function checkAgain() {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    const read = Promise.withResolvers<SandboxListFetchResult>();
    const { listSandboxes, runSandboxVerb } = binding.auth;
    const reads = listSandboxes.mock.calls.length;
    const sent = runSandboxVerb.mock.calls.length;
    listSandboxes.mockReturnValueOnce(read.promise);
    await userEvent.click(
      await screen.findByRole("button", { name: "Check again" }),
    );
    expect(listSandboxes).toHaveBeenCalledTimes(reads + 1);
    expect(runSandboxVerb).toHaveBeenCalledTimes(sent);
    await act(async () => {
      read.resolve({ kind: "ok", response: { sandboxes: [summary] } });
      await read.promise;
    });
    return runSandboxVerb;
  }

  function mountUnconfirmedStart() {
    render(
      <QueryClientProvider client={client}>
        <UnconfiguredRestingLine summary={summary} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Cannot confirm yet")).toBeTruthy();
    expect(
      screen.getByText(
        `We can't confirm whether ${summary.displayName} started yet.`,
      ),
    ).toBeTruthy();
  }

  it("only reads on Check again when the server reported an unconfirmed Start", async () => {
    const operation = sandboxOperationFixture({
      fromState: "stopped",
      state: "starting",
      evidence: { verb: "start", result: "unproved", cause: null },
    });
    observeSandboxOperations(
      client,
      "test-user",
      [{ ...summary, operation }],
      beginSandboxRead(),
    );
    mountUnconfirmedStart();

    expect(await checkAgain()).not.toHaveBeenCalled();
  });

  it("reads before asking once more after a lost Start reply, then only reads if that reply is lost too", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    const { auth } = binding;
    auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: summary });
    auth.runSandboxVerb.mockResolvedValue({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
    const { result } = renderHook(() => useSandboxVerb(summary.id), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => {
      await expect(result.current.mutateAsync("start")).rejects.toBeInstanceOf(
        SandboxUnansweredError,
      );
    });
    mountUnconfirmedStart();

    await checkAgain();
    await waitFor(() => {
      expect(auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      expect(client.isMutating()).toBe(0);
    });
    expect(auth.runSandboxVerb.mock.calls[1]?.[1]).toBe("start");

    await checkAgain();
    expect(auth.runSandboxVerb).toHaveBeenCalledTimes(2);
  });
});
