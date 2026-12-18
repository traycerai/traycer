import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxCostsFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const fake = vi.hoisted(() => ({
  getSandboxCosts: vi.fn<() => Promise<SandboxCostsFetchResult>>(),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: fake }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxReadsEnabled: () => false,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => null,
    sandboxConfigurationOf: () => null,
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-team-billing-admin")
  >()),
  useTeamBillingAdmin: () => false,
  useOffersAddCredits: () => false,
}));

const VIEWER = "viewer-1";

beforeEach(() => {
  fake.getSandboxCosts.mockReset();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

/** A failed operation another surface left in the shared mutation cache. */
async function failed(
  client: QueryClient,
  sandboxId: string,
  operation: "destroy" | "stop",
): Promise<void> {
  const mutation = client.getMutationCache().build(client, {
    mutationKey:
      operation === "destroy"
        ? sandboxMutationKeys.destroy(sandboxId)
        : sandboxMutationKeys.verb(sandboxId),
    mutationFn: () =>
      Promise.reject(
        new SandboxOperationError(refusal(500, "provider_unavailable")),
      ),
    onMutate: () => ({ userId: VIEWER }),
    retry: false,
  });
  await act(async () => {
    await mutation
      .execute(operation === "destroy" ? undefined : "stop")
      .catch(() => undefined);
  });
}

function renderRow(client: QueryClient, kind: "agent" | "automation"): void {
  render(
    <QueryClientProvider client={client}>
      <LiveSandboxStatusRow
        summary={sandboxSummaryFixture({
          id: "sbx-live",
          displayName: "build-box",
          kind,
          state: "awake",
        })}
        density="card"
        creatingSince={null}
        readOnly={false}
        className={undefined}
        testId={undefined}
      />
    </QueryClientProvider>,
  );
}

describe("<LiveSandboxStatusRow /> a failure from another surface", () => {
  it.each(["destroy", "stop"] as const)(
    "shows a pod's failed %s with no notice and no Retry",
    async (operation) => {
      const client = new QueryClient();
      await failed(client, "sbx-live", operation);
      renderRow(client, "automation");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("still shows an ordinary sandbox's failed Destroy with its Retry", async () => {
    const client = new QueryClient();
    await failed(client, "sbx-live", "destroy");
    renderRow(client, "agent");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't destroy build-box",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });
});
