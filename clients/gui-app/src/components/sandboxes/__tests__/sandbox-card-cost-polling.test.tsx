import { act, cleanup, render, screen, within } from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxCostsFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { useAuthStore } from "@/stores/auth/auth-store";

const fake = vi.hoisted(() => ({
  getSandboxCosts: vi.fn<() => Promise<SandboxCostsFetchResult>>(),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: fake }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxReadsEnabled: () =>
    useAuthStore((state) => state.status === "signed-in"),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-configurations", () => ({
  useSandboxConfigurations: () => null,
  sandboxConfigurationOf: () => null,
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", () => ({
  useTeamBillingAdmin: () => false,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-operation", () => ({
  useSandboxOperation: () => null,
  sandboxOperationShown: () => null,
}));

const costs = {
  sandboxes: [
    sandboxCostFixture({
      sandboxId: "a",
      todayMillicredits: 1250,
      currentRateMillicreditsPerHour: 10,
      frozen: false,
    }),
    sandboxCostFixture({
      sandboxId: "b",
      todayMillicredits: 2500,
      currentRateMillicreditsPerHour: 10,
      frozen: false,
    }),
  ],
  awakeBurnMillicreditsPerHour: 0,
  todayYoursMillicredits: 0,
  todayByEnvironment: [],
};
const success: SandboxCostsFetchResult = { kind: "ok", costs };
const failure: SandboxCostsFetchResult = {
  kind: "network-error",
  detail: "offline",
};
const rows = ["a", "b"].map((id) =>
  sandboxSummaryFixture({ id, displayName: id, state: "suspended" }),
);

function Cards(props: {
  readonly includeFirst: boolean;
  readonly includeSecond: boolean;
}): ReactNode {
  return (
    <>
      {rows.map((row, index) =>
        (index === 0 ? props.includeFirst : props.includeSecond) ? (
          <section key={row.id} aria-label={row.id}>
            <LiveSandboxStatusRow
              summary={row}
              density="card"
              creatingSince={null}
              readOnly
              className={undefined}
              testId={undefined}
            />
          </section>
        ) : null,
      )}
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  fake.getSandboxCosts.mockReset();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer-1", username: "Viewer" },
  });
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("sandbox card cost polling", () => {
  it("shares one polling owner, transfers it, carries failure to every card, and stops after the last unmount", async () => {
    fake.getSandboxCosts
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce(failure)
      .mockResolvedValue(success);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
      },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Cards includeFirst includeSecond />
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fake.getSandboxCosts).toHaveBeenCalledTimes(1);
    expect(
      within(screen.getByRole("region", { name: "a" })).getByText(
        /Latest daily estimate \(UTC\) · \$1\.25/,
      ),
    ).toBeDefined();
    expect(
      within(screen.getByRole("region", { name: "b" })).getByText(
        /Latest daily estimate \(UTC\) · \$2\.50/,
      ),
    ).toBeDefined();
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fake.getSandboxCosts).toHaveBeenCalledTimes(2);
    expect(
      within(screen.getByRole("region", { name: "a" })).getByText(
        /Cost unavailable/,
      ),
    ).toBeDefined();
    expect(
      within(screen.getByRole("region", { name: "b" })).getByText(
        /Cost unavailable/,
      ),
    ).toBeDefined();
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Cards includeFirst={false} includeSecond />
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const callsAfterTransfer = fake.getSandboxCosts.mock.calls.length;
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fake.getSandboxCosts.mock.calls.length).toBe(callsAfterTransfer + 1);
    expect(
      within(screen.getByRole("region", { name: "b" })).getByText(
        /Latest daily estimate \(UTC\) · \$2\.50/,
      ),
    ).toBeDefined();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    const callsAtUnmount = fake.getSandboxCosts.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fake.getSandboxCosts).toHaveBeenCalledTimes(callsAtUnmount);
    queryClient.clear();
  });

  it.each(["replacement", "demotion"] as const)(
    "does not expose a pending old-account cost after %s",
    async (change) => {
      const oldRead = Promise.withResolvers<SandboxCostsFetchResult>();
      const newRead = Promise.withResolvers<SandboxCostsFetchResult>();
      fake.getSandboxCosts
        .mockImplementationOnce(() => oldRead.promise)
        .mockImplementationOnce(() => newRead.promise);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const view = render(
        <QueryClientProvider client={queryClient}>
          <Cards includeFirst includeSecond={false} />
        </QueryClientProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(fake.getSandboxCosts).toHaveBeenCalledTimes(1);
      expect(
        within(screen.getByRole("region", { name: "a" })).getByText(
          /Cost unavailable/,
        ),
      ).toBeDefined();
      act(() => {
        useAuthStore.setState(
          change === "replacement"
            ? {
                status: "signed-in",
                contextMetadata: { userId: "viewer-2", username: "Viewer 2" },
              }
            : {
                status: "unverified",
                contextMetadata: { userId: "viewer-1", username: "Viewer" },
              },
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      await act(async () => {
        oldRead.resolve(success);
        await oldRead.promise;
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(
        within(screen.getByRole("region", { name: "a" })).getByText(
          /Cost unavailable/,
        ),
      ).toBeDefined();
      expect(
        within(screen.getByRole("region", { name: "a" })).queryByText(
          /Latest daily estimate \(UTC\) · \$1\.25/,
        ),
      ).toBeNull();
      if (change === "replacement") {
        expect(fake.getSandboxCosts).toHaveBeenCalledTimes(2);
        const replacementCosts = {
          ...costs,
          sandboxes: [
            sandboxCostFixture({
              sandboxId: "a",
              todayMillicredits: 4200,
              frozen: false,
            }),
          ],
        };
        await act(async () => {
          newRead.resolve({ kind: "ok", costs: replacementCosts });
          await newRead.promise;
          await vi.advanceTimersByTimeAsync(10);
        });
        expect(
          within(screen.getByRole("region", { name: "a" })).getByText(
            /Latest daily estimate \(UTC\) · \$4\.20/,
          ),
        ).toBeDefined();
      } else {
        expect(fake.getSandboxCosts).toHaveBeenCalledTimes(1);
      }
      view.unmount();
      queryClient.clear();
    },
  );
});
