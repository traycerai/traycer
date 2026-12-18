import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { chatSandboxStateLine } from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxDetailsStore } from "@/stores/sandboxes/sandbox-details-store";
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
  const view = resolveChatSandbox(
    { kind: "failed", sandbox: props.summary },
    {
      reachable: false,
      ownedByViewer: true,
      environmentOwned: true,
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
        true,
      ),
    );
    expect(binding.auth.createSandbox).not.toHaveBeenCalled();
  });

  it("keeps an ordinary failed sandbox's failed Destroy with a Retry that sends it again at once", async () => {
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
    await waitFor(() =>
      expect(mocks.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1),
    );
    expect(mocks.binding?.auth.destroySandbox.mock.calls[0]?.[0]).toBe(
      summary.id,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("retries a failed team pod by starting it through Automations, never asking for a new sandbox", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected the signed-in binding");
    const pod = sandboxSummaryFixture({
      id: "sbx-pod",
      displayName: "Auto",
      kind: "automation",
      state: "failed",
      environmentId: "env-acme",
    });
    binding.auth.getSandboxAutomation.mockResolvedValue({
      kind: "ok",
      automation: {
        available: true,
        sandbox: null,
        pods: [{ sandbox: pod, ordinal: 1, liveShells: 0, headroom: 1 }],
      },
    });
    binding.auth.openSandboxAutomation.mockResolvedValue({
      kind: "ok",
      sandbox: { ...pod, state: "awake" },
      settled: true,
    });
    mount(pod);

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
