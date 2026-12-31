import type { ReactNode } from "react";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  SandboxListTransport,
  SandboxListExchange,
  SandboxCostFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  HostRuntimeProvider,
  getHostBindingSnapshot,
} from "@/lib/host/runtime";
import { accountsOn } from "@/lib/auth/__tests__/sign-in-accounts-test-support";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { HistoricalSandboxDetails } from "@/components/usage-analytics/historical-sandbox-details";
import {
  authnAnswer,
  mountSignedInTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { sandboxQueryKeys, sandboxMutationKeys } from "@/lib/query-keys";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import {
  sandboxCostFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

const personal: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: TEAM_TEST_VIEWER,
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

const row: SandboxSummary = sandboxSummaryFixture({
  id: "sandbox-history",
  displayName: "Archive",
  state: "destroyed",
  frozen: false,
  environmentId: personal.environmentId,
});

function costFixture(): SandboxCost {
  return sandboxCostFixture({
    sandboxId: row.id,
    state: "destroyed",
    frozen: false,
    charged: {
      computeMillicredits: 35,
      storageMillicredits: 2,
      sinceCreatedAt: row.createdAt,
    },
    segments: [
      {
        state: "awake",
        fromAt: row.createdAt,
        toAt: row.createdAt + 60_000,
        millicredits: 35,
      },
      {
        state: "stopped",
        fromAt: row.createdAt + 60_000,
        toAt: row.createdAt + 120_000,
        millicredits: 2,
      },
    ],
    history: [
      {
        ...sandboxOperationFixture({
          fromState: "creating",
          state: "awake",
          at: row.createdAt,
        }),
        untilAt: row.createdAt + 60_000,
        millicredits: 35,
      },
      {
        ...sandboxOperationFixture({
          fromState: "awake",
          state: "stopped",
          at: row.createdAt + 60_000,
        }),
        untilAt: row.createdAt + 120_000,
        millicredits: 2,
      },
      {
        ...sandboxOperationFixture({
          at: row.createdAt + 120_000,
          fromState: "stopped",
          state: "destroyed",
        }),
        untilAt: null,
        millicredits: 0,
      },
    ],
  });
}

const rosterKey = ["historical-sandbox-owner-roster"];
function DetailsHarness() {
  const client = useQueryClient();
  const roster = useQuery(
    queryOptions({
      queryKey: rosterKey,
      queryFn: () => ({
        coverage: "complete",
        sandboxes: [{ sandboxId: row.id, label: row.displayName }],
      }),
      enabled: false,
    }),
  );
  const entry = client
    .getQueryCache()
    .find({ queryKey: rosterKey, exact: true });
  if (entry === undefined) throw new Error("Expected the seeded owner roster");
  return (
    <HistoricalSandboxDetails
      sandboxId={row.id}
      label={row.displayName}
      owner={{ kind: "mine" }}
      roster={{
        entryHash: entry.queryHash,
        isSuccess: roster.isSuccess,
        isPlaceholderData: roster.isPlaceholderData,
        refetch: roster.refetch,
      }}
    />
  );
}

async function mountHistory(failure: "list" | "directory" | "none") {
  const harness = mountSignedInTeamPage(personalPoolSource(), {
    "environment.list": () => ({ environments: [personal] }),
  });
  await teamPageSignedIn();
  const messengerFactory = () => harness.messenger;
  const remoteFetcher = () =>
    Promise.resolve({ kind: "hosts" as const, entries: [] });
  const Wrapper = ({ children }: { readonly children: ReactNode }) => (
    <harness.Wrapper>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={remoteFetcher}
        fallback={null}
      >
        {children}
      </HostRuntimeProvider>
    </harness.Wrapper>
  );
  const view = render(<div />, { wrapper: Wrapper });
  const { auth } = await waitFor(() => {
    const binding = getHostBindingSnapshot();
    if (!binding) throw new Error("Waiting for runtime binding");
    return binding;
  });
  const accounts = accountsOn({ runnerHost: harness.runnerHost, auth });
  await accounts.signInAs(TEAM_TEST_VIEWER, "history", "first");
  mountTestSelectionAuthority({ hosts: [] });
  harness.cloudResponses.set(
    "GET /api/v3/environments/me/settings-summary",
    () =>
      authnAnswer(200, {
        version: 1,
        summaries: [
          {
            environmentId: personal.environmentId,
            hostCount: 1,
            effectiveRole: "owner",
            memberCount: null,
          },
        ],
      }),
  );
  const directory = vi
    .spyOn(auth, "listEnvironments")
    .mockResolvedValue({ kind: "ok", list: { environments: [personal] } });
  const list = vi
    .spyOn(auth, "listSandboxes")
    .mockResolvedValue({ kind: "ok", response: { sandboxes: [] } });
  if (failure === "directory")
    directory.mockRejectedValueOnce(new Error("directory read failed"));
  if (failure === "list")
    list.mockRejectedValueOnce(new Error("list read failed"));
  const getSandbox = vi
    .spyOn(auth, "getSandbox")
    .mockResolvedValue({ kind: "ok", sandbox: row });
  const getSandboxCost = vi
    .spyOn(auth, "getSandboxCost")
    .mockResolvedValue({ kind: "ok", cost: costFixture() });
  const roster = {
    coverage: "complete",
    sandboxes: [{ sandboxId: row.id, label: row.displayName }],
  };
  harness.queryClient.setQueryData(rosterKey, roster);
  const directoryKey = settingsEnvironmentListKey(
    TEAM_TEST_VIEWER,
    useAuthStore.getState().shareableTeams,
  );
  const listKey = sandboxQueryKeys.list(auth, TEAM_TEST_VIEWER);
  view.rerender(<DetailsHarness />);
  return {
    harness,
    accounts,
    directory,
    list,
    getSandbox,
    getSandboxCost,
    directoryKey,
    listKey,
    rerender: () => view.rerender(<DetailsHarness />),
  };
}

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
});

function expectPending(button: HTMLElement, name: string) {
  expect(screen.getByRole("button", { name })).toBe(button);
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(within(button).getByTestId("history-read-pending")).toBeTruthy();
}

describe("HistoricalSandboxDetails with the real query and authority stores", () => {
  async function refreshingHistory() {
    const { harness, accounts, listKey, getSandboxCost } =
      await mountHistory("none");
    const details = await screen.findByRole("button", { name: "Details" });
    const first = Promise.withResolvers<SandboxListExchange>();
    const next = Promise.withResolvers<SandboxListExchange>();
    const started = Promise.withResolvers<void>();
    const replacement = Promise.withResolvers<void>();
    const answer = {
      kind: "response",
      status: 200,
      hint: null,
      text: JSON.stringify({ sandboxes: [] }),
    } as const;
    const send = vi
      .fn<SandboxListTransport["send"]>()
      .mockImplementationOnce(() => {
        started.resolve();
        return first.promise;
      })
      .mockImplementationOnce(() => {
        replacement.resolve();
        return next.promise;
      })
      .mockResolvedValue(answer);
    let id = 0;
    Object.assign(harness.runnerHost, {
      sandboxListTransport: {
        prepare: () =>
          Promise.resolve({ id: ++id, serverBaseUrl: "https://server.test" }),
        send,
        finish: () => Promise.resolve(),
      } satisfies SandboxListTransport,
    });
    const poll = harness.queryClient.refetchQueries({
      queryKey: listKey,
      exact: true,
    });
    await started.promise;
    return {
      accounts,
      getSandboxCost,
      details,
      send,
      status: () => harness.queryClient.getQueryState(listKey)?.status,
      rotate: async (status: number) => {
        await accounts.signInAs(TEAM_TEST_VIEWER, "history", "second");
        await act(async () => {
          first.resolve({ ...answer, status });
          await replacement.promise;
        });
      },
      finish: async (status: number) => {
        await act(async () => {
          next.resolve({ ...answer, status });
          await poll;
        });
      },
    };
  }

  it.each([
    [503, 503],
    [503, 200],
    [200, 503],
  ])(
    "sends one replacement per sign-in move when the list returns %i then %i",
    async (original, replaced) => {
      const { rotate, finish, send, accounts, status } =
        await refreshingHistory();
      await rotate(original);
      await finish(replaced);
      expect(send).toHaveBeenCalledTimes(2);
      expect(status()).toBe(replaced === 200 ? "success" : "error");
      if (replaced === 503) {
        await accounts.signInAs(TEAM_TEST_VIEWER, "history", "third");
        await waitFor(() => expect(status()).toBe("success"));
        expect(send).toHaveBeenCalledTimes(3);
      }
    },
  );

  it("reads the historical ledger on the first Details press through a rotated list refresh", async () => {
    const user = userEvent.setup();
    const { details, rotate, finish, getSandboxCost, send } =
      await refreshingHistory();
    await user.click(details);
    await rotate(200);
    await waitFor(() => expectPending(details, "Details"));
    await finish(200);
    expect(getSandboxCost).toHaveBeenCalledExactlyOnceWith(
      row.id,
      getViewerTimeZone(),
    );
    await screen.findByRole("region", { name: "Historical sandbox details" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(["list", "directory", "stale list"] as const)(
    "recovers a %s failure before an explicit Details read",
    async (failure) => {
      const user = userEvent.setup();
      const mounted = await mountHistory(
        failure === "stale list" ? "none" : failure,
      );
      const { harness, directory, list, getSandbox, getSandboxCost } = mounted;

      if (failure === "stale list") {
        const details = await screen.findByRole("button", { name: "Details" });
        list.mockRejectedValueOnce(new Error("list refresh failed"));
        await harness.queryClient.invalidateQueries({
          queryKey: mounted.listKey,
          exact: true,
          refetchType: "none",
        });
        await user.click(details);
      }
      await screen.findByRole("button", { name: "Retry checks" });
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(mounted.directoryKey)?.status,
        ).toBe(failure === "directory" ? "error" : "success");
        expect(harness.queryClient.getQueryState(mounted.listKey)?.status).toBe(
          failure === "directory" ? "success" : "error",
        );
      });
      expect(directory).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(failure === "stale list" ? 2 : 1);
      expect(getSandbox).not.toHaveBeenCalled();
      expect(getSandboxCost).not.toHaveBeenCalled();

      const retryStarted = Promise.withResolvers<void>();
      const releaseRetry = Promise.withResolvers<void>();
      if (failure === "directory") {
        directory.mockImplementationOnce(async () => {
          retryStarted.resolve();
          await releaseRetry.promise;
          return { kind: "ok", list: { environments: [personal] } };
        });
      } else {
        list.mockImplementationOnce(async () => {
          retryStarted.resolve();
          await releaseRetry.promise;
          return { kind: "ok", response: { sandboxes: [] } };
        });
      }
      const directoryCount = directory.mock.calls.length;
      const listCount = list.mock.calls.length;
      const retryButton = screen.getByRole("button", { name: "Retry checks" });
      await user.click(retryButton);
      await retryStarted.promise;
      expectPending(retryButton, "Retry checks");
      mounted.rerender();
      expectPending(retryButton, "Retry checks");
      await user.click(retryButton);
      expect(directory).toHaveBeenCalledTimes(
        directoryCount + Number(failure === "directory"),
      );
      expect(list).toHaveBeenCalledTimes(
        listCount + Number(failure !== "directory"),
      );
      expect(getSandbox).not.toHaveBeenCalled();
      expect(getSandboxCost).not.toHaveBeenCalled();
      releaseRetry.resolve();
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(mounted.directoryKey)?.status,
        ).toBe("success");
        expect(harness.queryClient.getQueryState(mounted.listKey)?.status).toBe(
          "success",
        );
        const details = screen.getByRole("button", { name: "Details" });
        expect(details).toBe(retryButton);
        expect(details.hasAttribute("disabled")).toBe(false);
        expect(
          within(details).queryByTestId("history-read-pending"),
        ).toBeNull();
      });
      expect(getSandbox).not.toHaveBeenCalled();
      expect(getSandboxCost).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Details" }));
      await screen.findByRole("region", { name: "Historical sandbox details" });
      expect(getSandbox.mock.calls).toEqual([[row.id]]);
      expect(getSandboxCost.mock.calls).toEqual([
        [row.id, getViewerTimeZone()],
      ]);
    },
  );

  it("allows a deliberate retry after a cost read fails", async () => {
    const user = userEvent.setup();
    const { getSandbox, getSandboxCost } = await mountHistory("none");
    getSandboxCost.mockRejectedValueOnce(new Error("fixture cost failure"));
    await screen.findByRole("button", { name: "Details" });
    await user.click(screen.getByRole("button", { name: "Details" }));
    await screen.findByRole("alert");
    expect(getSandbox).toHaveBeenCalledTimes(1);
    expect(getSandboxCost).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Details" }).hasAttribute("disabled"),
    ).toBe(false);

    await user.click(screen.getByRole("button", { name: "Details" }));
    await screen.findByRole("region", { name: "Historical sandbox details" });
    expect(getSandbox.mock.calls).toEqual([[row.id], [row.id]]);
    expect(getSandboxCost.mock.calls).toEqual([
      [row.id, getViewerTimeZone()],
      [row.id, getViewerTimeZone()],
    ]);
    const breakdown = screen.getByText("Charge breakdown").parentElement;
    expect(breakdown?.textContent).toContain("By operation");
    expect(breakdown?.textContent).toContain(
      "By segment (same charges as above)",
    );
  });

  it("shows exact charges when a destroyed sandbox retains its frozen flag", async () => {
    const user = userEvent.setup();
    const { getSandbox, getSandboxCost } = await mountHistory("none");
    getSandbox.mockResolvedValueOnce({
      kind: "ok",
      sandbox: { ...row, frozen: true },
    });
    getSandboxCost.mockResolvedValueOnce({
      kind: "ok",
      cost: { ...costFixture(), frozen: true },
    });

    await user.click(await screen.findByRole("button", { name: "Details" }));
    const details = await screen.findByRole("region", {
      name: "Historical sandbox details",
    });
    await user.click(within(details).getByText("Charge breakdown"));
    expect(details.textContent).toContain(
      "Compute $0.035 · Storage $0.002 · Pending $0.00",
    );
  });

  it("keeps Details pending with its own label through a same-mount rerender", async () => {
    const user = userEvent.setup();
    const mounted = await mountHistory("none");
    await waitFor(() => {
      expect(
        mounted.harness.queryClient.getQueryState(mounted.directoryKey)?.status,
      ).toBe("success");
      expect(
        mounted.harness.queryClient.getQueryState(mounted.listKey)?.status,
      ).toBe("success");
      expect(
        screen
          .getByRole("button", { name: "Details" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    const heldRow = Promise.withResolvers<void>();
    const rowStarted = Promise.withResolvers<void>();
    mounted.getSandbox.mockImplementationOnce(async () => {
      rowStarted.resolve();
      await heldRow.promise;
      return { kind: "ok", sandbox: row };
    });
    const pendingButton = screen.getByRole("button", { name: "Details" });
    await user.click(pendingButton);
    await rowStarted.promise;
    expectPending(pendingButton, "Details");
    mounted.rerender();
    expectPending(pendingButton, "Details");
    await user.click(pendingButton);
    expect(mounted.getSandbox).toHaveBeenCalledTimes(1);
    expect(mounted.getSandboxCost).not.toHaveBeenCalled();
    heldRow.resolve();
    await screen.findByRole("region", { name: "Historical sandbox details" });
    expect(mounted.getSandbox).toHaveBeenCalledTimes(1);
    expect(mounted.getSandboxCost).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Details" })).toBe(pendingButton);
    expect(pendingButton.hasAttribute("disabled")).toBe(false);
    expect(
      within(pendingButton).queryByTestId("history-read-pending"),
    ).toBeNull();
  });

  it("withdraws a pending answer when the serving authority is lost", async () => {
    const user = userEvent.setup();
    const mounted = await mountHistory("none");
    const { harness, getSandbox, getSandboxCost } = mounted;
    await screen.findByRole("button", { name: "Details" });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(mounted.directoryKey)?.status,
      ).toBe("success");
      expect(harness.queryClient.getQueryState(mounted.listKey)?.status).toBe(
        "success",
      );
    });

    const held = Promise.withResolvers<SandboxCostFetchResult>();
    const started = Promise.withResolvers<void>();
    getSandboxCost.mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
    await user.click(screen.getByRole("button", { name: "Details" }));
    await started.promise;
    act(() => useSelectionAuthorityStore.getState().reset());
    expect(
      screen.queryByRole("region", { name: "Historical sandbox details" }),
    ).toBeNull();
    held.resolve({ kind: "ok", cost: costFixture() });
    await waitFor(() => {
      expect(
        harness.queryClient.isMutating({
          mutationKey: sandboxMutationKeys.history(TEAM_TEST_VIEWER, row.id),
          exact: true,
        }),
      ).toBe(0);
    });
    expect(
      screen.queryByRole("region", { name: "Historical sandbox details" }),
    ).toBeNull();
    expect(getSandbox).toHaveBeenCalledTimes(1);
    expect(getSandboxCost).toHaveBeenCalledTimes(1);
  });
});
