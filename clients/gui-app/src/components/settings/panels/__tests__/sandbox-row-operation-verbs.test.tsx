import {
  billingBinding,
  CASES,
  copiedDiagnostics,
  FROZEN_DESTROY_CASE,
  LISTED_UNDER,
  mocks,
  press,
  type NamedHostStatus,
  renderWithRunnerHost,
  setup,
  STOP_CASE,
  SUSPEND_CASE,
  useRowDrawingStore,
} from "./sandbox-row-operation-fixture";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostStatusTerminalSession } from "@traycer/protocol/host/status/contracts";
import type {
  SandboxCancelWakeFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { SandboxHeaderActions } from "@/components/hosts/sandbox-card";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { DrawnSandboxRowActions } from "@/components/settings/panels/__tests__/drawn-sandbox-row-actions-fixture";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  liveSessionReport,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { HostRuntimeContext } from "@/lib/host";

describe("sandbox row operations", () => {
  it("keeps a newer team wake queue when the pending Settings Start answers late", async () => {
    const startCase = CASES.find((testCase) => testCase.verb === "start");
    if (startCase === undefined) throw new Error("Expected the Start case");
    const oldOperationId = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
    const newOperationId = "eea609c7-f2b8-4e20-b80e-aae82d579072";
    mocks.configuration = {
      kind: "team",
      teamId: "team-acme",
      teamName: "Acme",
      environmentId: "env-acme",
    };
    mocks.environmentRole = "admin";
    const { answer, client, main, other } = setup(startCase, {
      capacityWaitSupported: true,
    });
    const binding = mocks.binding;
    if (binding === null) throw new Error("Expected the signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const row = await screen.findByRole("region", { name: "build-box" });
    await userEvent.click(within(row).getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        main.id,
        "start",
        { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
        expect.any(Number),
      ),
    );

    const runtimeBinding = billingBinding;
    if (runtimeBinding === null) {
      throw new Error("Expected the signed-in runtime binding");
    }
    const userId = useAuthStore.getState().contextMetadata?.userId;
    if (userId === undefined) {
      throw new Error("Expected a signed-in user");
    }
    const queryKey = sandboxQueryKeys.list(runtimeBinding.auth, userId);
    const firstWait = sandboxSummaryFixture({
      ...main,
      state: "starting",
      wakeOperationId: oldOperationId,
      capacityWait: {
        operationId: oldOperationId,
        since: 1_791_000_020_000,
      },
    });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [firstWait, other] },
    });
    await client.refetchQueries({ queryKey, exact: true });
    const firstRow = await within(row).findByText("Waiting for room");
    expect(firstRow).toBeTruthy();

    const newerWait = sandboxSummaryFixture({
      ...main,
      state: "starting",
      wakeOperationId: newOperationId,
      capacityWait: {
        operationId: newOperationId,
        since: 1_791_000_030_000,
      },
    });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [newerWait, other] },
    });
    await userEvent.click(within(row).getByRole("button", { name: "Cancel" }));
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      main.id,
      oldOperationId,
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        client
          .getQueryData<SandboxListResponse | null>(queryKey)
          ?.sandboxes.find((sandbox) => sandbox.id === main.id)?.capacityWait
          ?.operationId,
      ).toBe(newOperationId),
    );

    await act(async () => {
      answer.resolve({
        kind: "ok",
        settled: true,
        state: "awake",
        wakeOperationId: oldOperationId,
      });
      await answer.promise;
    });
    expect(
      client
        .getQueryData<SandboxListResponse | null>(queryKey)
        ?.sandboxes.find((sandbox) => sandbox.id === main.id)?.capacityWait
        ?.operationId,
    ).toBe(newOperationId);
    expect(await within(row).findByText("Waiting for room")).toBeTruthy();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      main.id,
      oldOperationId,
    );
  });

  it("rereads a confirmed capacity wait after cancellation meets a transition conflict", async () => {
    const startCase = CASES.find((testCase) => testCase.verb === "start");
    if (startCase === undefined) throw new Error("Expected the Start case");
    const operationId = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
    const cancellation = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const { main, other } = setup(startCase, {
      state: "starting",
      capacityWait: { operationId, since: 1_791_000_020_000 },
      wakeOperationId: operationId,
      capacityWaitSupported: true,
    });
    const binding = mocks.binding;
    if (binding === null) throw new Error("Expected the signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.cancelSandboxWake.mockReturnValue(cancellation.promise);
    const row = await screen.findByRole("region", { name: "build-box" });
    expect(await within(row).findByText("Waiting for room")).toBeTruthy();
    const { capacityWait: _capacityWait, ...activeWake } = main;
    binding.auth.listSandboxes.mockClear();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [activeWake, other] },
    });
    await userEvent.click(within(row).getByRole("button", { name: "Cancel" }));
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      main.id,
      operationId,
    );
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();

    await act(async () => {
      cancellation.resolve(refusal(409, "sandbox_transition_conflict"));
      await cancellation.promise;
    });
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(within(row).queryByText("Waiting for room")).toBeNull(),
    );
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      main.id,
      operationId,
    );
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("shows the Settings dialog's pending operation and its failure on the card too", async () => {
    const { answer, client, main } = setup(SUSPEND_CASE, null);
    const sandbox: HostScopeSandbox = {
      state: main.state,
      registryState: main.state,
      frozen: false,
      summary: main,
      ownerKind: "unknown",
      teamOwned: false,
    };
    await renderWithRunnerHost(
      <div data-testid="sandbox-header-actions">
        <SandboxHeaderActions
          hostName={main.displayName}
          sandbox={sandbox}
          onDestroyed={null}
          renderActions={null}
        />
      </div>,
      client,
    );
    const headerActions = screen.getByTestId("sandbox-header-actions");
    await press(SUSPEND_CASE);
    expect((await within(headerActions).findByRole("status")).textContent).toBe(
      SUSPEND_CASE.pending,
    );
    const pendingButtons = screen.getAllByRole("button", {
      name: SUSPEND_CASE.pending,
    });
    expect(pendingButtons).toHaveLength(2);
    expect(
      pendingButtons.every((button) => button.hasAttribute("disabled")),
    ).toBe(true);
    await userEvent.click(
      within(headerActions).getByRole("button", {
        name: "More actions for build-box",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Destroy" }),
    );
    const destroyDialog = screen.getByRole("dialog");
    await userEvent.type(
      within(destroyDialog).getByRole("textbox", {
        name: "Type the name to confirm",
      }),
      "build-box",
    );
    expect(
      within(destroyDialog)
        .getByRole("button", { name: "Destroy" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await userEvent.click(
      within(destroyDialog).getByRole("button", { name: "Cancel" }),
    );
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_busy"));
      await answer.promise;
    });
    const failure = await within(headerActions).findByRole("alert");
    expect(failure.textContent).toContain(
      "Couldn't suspend build-box. It's in use (an agent turn or a running shell), so it stays awake.",
    );
    expect(failure.textContent).toContain("Support reference: SBX-0601");
    await userEvent.click(
      within(failure).getByRole("button", { name: "Details" }),
    );
    expect(
      (await screen.findByRole("region", { name: "History" })).textContent,
    ).not.toContain("sandbox_busy");
    await userEvent.keyboard("{Escape}");
    const retried = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    mocks.binding?.auth.runSandboxVerb.mockReturnValue(retried.promise);
    await userEvent.click(
      within(failure).getByRole("button", { name: "Retry" }),
    );
    expect((await within(headerActions).findByRole("status")).textContent).toBe(
      SUSPEND_CASE.pending,
    );
    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
    await act(async () => {
      retried.resolve({ kind: "ok", settled: true, state: "suspended" });
      await retried.promise;
    });
  });

  it.each([
    {
      label: "Stop from awake",
      testCase: STOP_CASE,
      frozen: false,
      pending: "Stopping · pending",
    },
    {
      label: "Destroy while frozen",
      testCase: FROZEN_DESTROY_CASE,
      frozen: true,
      pending: "Destroying · pending",
    },
  ])(
    "keeps the $label pending notice outside More while the row is stale",
    async ({ testCase, frozen, pending }) => {
      const { answer, client, main } = setup(testCase, { frozen });
      const row = await press(testCase);
      const sandbox: HostScopeSandbox = {
        state: testCase.initial,
        registryState: testCase.initial,
        frozen,
        summary: main,
        ownerKind: "unknown",
        teamOwned: false,
      };
      await renderWithRunnerHost(
        <div data-testid="sandbox-header-actions">
          <SandboxHeaderActions
            hostName={main.displayName}
            sandbox={sandbox}
            onDestroyed={null}
            renderActions={null}
          />
        </div>,
        client,
      );

      const headerActions = screen.getByTestId("sandbox-header-actions");
      const notice = await within(headerActions).findByRole("status");
      expect(notice.textContent).toBe(pending);
      await userEvent.click(
        within(headerActions).getByRole("button", {
          name: "More actions for build-box",
        }),
      );
      const menu = await screen.findByRole("menu");
      expect(menu.contains(notice)).toBe(false);
      expect(
        within(menu)
          .getByRole("menuitem", { name: testCase.label })
          .hasAttribute("aria-disabled"),
      ).toBe(true);

      await act(async () => {
        answer.resolve({ kind: "ok", settled: true, state: testCase.reached });
        await answer.promise;
      });
      await waitFor(() =>
        expect(within(headerActions).queryByRole("status")).toBeNull(),
      );
      expect(within(row).queryByRole("alert")).toBeNull();
    },
  );

  it("disables the tile's wake button while the Settings row wakes that sandbox", async () => {
    const testCase = CASES.find((entry) => entry.verb === "resume");
    if (testCase === undefined) throw new Error("Expected the Resume case");
    const { answer, client, main } = setup(testCase, null);
    mocks.entry = {
      ...sandboxHostEntry(main.hostId, null),
      sandbox: {
        state: "suspended",
        frozen: false,
        profile: "agent",
        ownerTeamName: null,
        ownerTeamId: null,
      },
    };
    await renderWithRunnerHost(
      <SandboxTileStateFrame chat={null}>
        <textarea aria-label="Tile body" />
      </SandboxTileStateFrame>,
      client,
    );
    const wake = await screen.findByTestId("sandbox-tile-overlay-wake");
    expect(wake.hasAttribute("disabled")).toBe(false);
    await press(testCase);
    await waitFor(() => expect(wake.hasAttribute("disabled")).toBe(true));
    expect(wake.textContent).toContain("Resume");
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "awake" });
      await answer.promise;
    });
    await waitFor(() => expect(wake.hasAttribute("disabled")).toBe(false));
  });

  it("shows the same operation in another mounted view of that sandbox", async () => {
    const testCase = SUSPEND_CASE;
    const { answer, client, main } = setup(testCase, null);
    await renderWithRunnerHost(
      <section aria-label="Another view">
        <DrawnSandboxRowActions
          pod={null}
          summary={main}
          configuration={LISTED_UNDER}
          credits={mocks.configuration}
          unreachable={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />
      </section>,
      client,
    );
    await press(testCase);
    const otherView = screen.getByRole("region", { name: "Another view" });
    expect((await within(otherView).findByRole("status")).textContent).toBe(
      testCase.pending,
    );
    expect(
      within(otherView)
        .getByRole("button", { name: testCase.pending })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "suspended" });
      await answer.promise;
    });
  });

  it("closes an open Stop confirmation when the row suspends, sends nothing, and keeps it closed when the row wakes", async () => {
    const { binding, client, main, other } = setup(STOP_CASE, null);
    const row = await screen.findByRole("region", { name: "build-box" });
    await userEvent.click(
      within(row).getByRole("button", { name: "More actions for build-box" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Stop" }),
    );
    expect(screen.getByRole("dialog").textContent).toContain("Stop build-box?");

    const listing = async (state: HostSandboxState): Promise<void> => {
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...main, state }, other] },
      });
      await act(() => client.invalidateQueries());
    };
    await listing("suspended");
    // An open modal hides the row from role queries; look through it.
    await within(row).findByRole("button", { name: "Resume", hidden: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();

    await listing("awake");
    // An open modal hides the row from role queries; look through it.
    await within(row).findByRole("button", { name: "Suspend", hidden: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the name again after a Destroy the row closed on its own", async () => {
    const resumeCase = CASES.find((entry) => entry.verb === "resume");
    if (resumeCase === undefined) throw new Error("Expected the Resume case");
    const { binding, client, main, other } = setup(resumeCase, null);
    const row = await screen.findByRole("region", { name: "build-box" });
    const openDestroy = async (): Promise<HTMLElement> => {
      await userEvent.click(
        within(row).getByRole("button", {
          name: "More actions for build-box",
        }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Destroy" }),
      );
      return screen.getByRole("dialog");
    };
    const listing = async (state: HostSandboxState): Promise<void> => {
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...main, state }, other] },
      });
      await act(() => client.invalidateQueries());
    };
    await userEvent.type(
      within(await openDestroy()).getByRole("textbox", {
        name: "Type the name to confirm",
      }),
      "build-box",
    );

    // Another member resumes it: the resuming row offers no Destroy.
    await listing("resuming");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await listing("awake");
    await within(row).findByRole("button", { name: "Suspend" });

    const reopened = await openDestroy();
    expect(
      within(reopened).getByRole<HTMLInputElement>("textbox", {
        name: "Type the name to confirm",
      }).value,
    ).toBe("");
    expect(
      within(reopened)
        .getByRole("button", { name: "Destroy" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("drops a Stop refused as a conflict, on the row and the card, once neither offers Stop", async () => {
    const { answer, binding, client, main, other } = setup(STOP_CASE, null);
    await waitFor(() => expect(billingBinding).not.toBeNull());
    const runtimeBinding = billingBinding;
    if (runtimeBinding === null) {
      throw new Error("The billing runtime binding was not prepared");
    }
    const card = (state: HostSandboxState) => {
      const sandbox: HostScopeSandbox = {
        state,
        registryState: state,
        frozen: false,
        summary: { ...main, state },
        ownerKind: "unknown",
        teamOwned: false,
      };
      return (
        <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
          <HostRuntimeContext.Provider value={runtimeBinding}>
            <QueryClientProvider client={client}>
              <div data-testid="sandbox-header-actions">
                <SandboxHeaderActions
                  hostName={main.displayName}
                  sandbox={sandbox}
                  onDestroyed={null}
                  renderActions={null}
                />
              </div>
            </QueryClientProvider>
          </HostRuntimeContext.Provider>
        </RunnerHostProvider>
      );
    };
    const { rerender } = render(card("awake"));
    const row = await press(STOP_CASE);
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_transition_conflict"));
      await answer.promise;
    });
    // While the list still reads awake, Stop is offered and so is its Retry.
    const failure = await within(row).findByRole("alert");
    expect(failure.textContent).toContain(
      "Couldn't stop build-box. This sandbox is changing state. Try again in a moment.",
    );
    expect(failure.textContent).toContain("Support reference: SBX-0701");
    expect(within(failure).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      within(screen.getByTestId("sandbox-header-actions")).getByRole("alert")
        .textContent,
    ).toContain("Couldn't stop build-box. This sandbox is changing state.");

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await act(() => client.invalidateQueries());
    await within(row).findByRole("button", { name: "Resume" });
    expect(within(row).queryByRole("alert")).toBeNull();
    rerender(card("suspended"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uses the refusal's mapped support reference before the verb's reference", async () => {
    const testCase = SUSPEND_CASE;
    const { answer } = setup(testCase, null);
    const row = await press(testCase);
    await act(async () => {
      answer.resolve(refusal(503, "provider-error"));
      await answer.promise;
    });
    const failure = await within(row).findByRole("alert");
    expect(failure.textContent).toContain(
      "Couldn't suspend build-box. Traycer refused that request.",
    );
    expect(failure.textContent).toContain("Support reference: SBX-0413");
  });

  it("keeps a pending operation and its later refusal with the account that started it", async () => {
    const testCase = SUSPEND_CASE;
    const { answer } = setup(testCase, null);
    const row = await press(testCase);
    await within(row).findByRole("status");
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "u2", username: "bea" },
      }),
    );
    const currentRow = await screen.findByRole("region", { name: "build-box" });
    expect(within(currentRow).queryByRole("status")).toBeNull();
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_busy"));
      await answer.promise;
    });
    expect(within(currentRow).queryByRole("alert")).toBeNull();
    expect(
      within(currentRow)
        .getByRole("button", { name: "Suspend" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  describe("a Suspend whose question named the open terminal", () => {
    const ASKED = terminalSessionFixture({ sessionId: "term-1" });
    /** One opened outside a task: its host reports no name for it. */
    const UNNAMED = terminalSessionFixture({ taskId: null, name: null });
    const BUSY = {
      ...refusal(409, "sandbox_busy"),
      forceSuspendSupported: true,
    } as const;

    function statusOf(
      terminals: readonly HostStatusTerminalSession[],
      busySessionCount: number,
      shells: number,
    ): NamedHostStatus {
      return {
        busySessionCount,
        sessions: { agents: [], terminals: [...terminals] },
        busyBreakdown: {
          workingAgents: 0,
          activeTerminalAgents: 0,
          busyTerminals: busySessionCount,
          shells,
          scheduledWakes: 0,
        },
      };
    }

    async function suspendAnyway(
      asked: HostStatusTerminalSession,
      hostStatus: NonNullable<typeof mocks.hostStatus>,
    ) {
      mocks.report = liveSessionReport(
        { agents: [], terminals: [asked] },
        true,
      );
      mocks.hostStatus = hostStatus;
      const view = setup(SUSPEND_CASE, null);
      const row = await screen.findByRole("region", { name: "build-box" });
      await userEvent.click(
        within(row).getByRole("button", { name: "Suspend" }),
      );
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Suspend anyway",
        }),
      );
      return { ...view, row };
    }

    async function answerWith(
      answer: PromiseWithResolvers<SandboxLifecycleVerbFetchResult>,
      result: SandboxLifecycleVerbFetchResult,
    ): Promise<void> {
      await act(async () => {
        answer.resolve(result);
        await answer.promise;
      });
    }

    it.each([
      { label: "a Task's terminal", asked: ASKED },
      { label: "one's own unnamed terminal outside a task", asked: UNNAMED },
    ])(
      "confirms by itself when the host still lists only $label",
      async ({ asked }) => {
        const hostStatus = vi.fn<NonNullable<typeof mocks.hostStatus>>(() =>
          Promise.resolve(statusOf([asked], 1, 0)),
        );
        const { answer, binding, main, other, row } = await suspendAnyway(
          asked,
          hostStatus,
        );
        binding.auth.runSandboxVerb.mockImplementation(() => {
          binding.auth.listSandboxes.mockResolvedValue({
            kind: "ok",
            response: { sandboxes: [{ ...main, state: "suspended" }, other] },
          });
          return Promise.resolve({
            kind: "ok",
            settled: true,
            state: "suspended",
          });
        });
        await answerWith(answer, BUSY);

        expect(
          await within(row).findByRole("button", { name: "Resume" }),
        ).toBeTruthy();
        expect(hostStatus).toHaveBeenCalledExactlyOnceWith(main.hostId);
        expect(binding.auth.runSandboxVerb.mock.calls).toEqual([
          [
            main.id,
            "suspend",
            { gesture: null, answerOnceRecorded: true },
            expect.any(Number),
          ],
          [
            main.id,
            "suspend",
            { gesture: null, answerOnceRecorded: true, force: true },
            expect.any(Number),
          ],
        ]);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(within(row).queryByRole("alert")).toBeNull();
      },
    );

    it.each([
      {
        label: "lists a second terminal the question did not name",
        asked: ASKED,
        read: () =>
          Promise.resolve(
            statusOf(
              [ASKED, terminalSessionFixture({ sessionId: "term-2" })],
              2,
              0,
            ),
          ),
      },
      {
        label: "has a background shell",
        asked: ASKED,
        read: () => Promise.resolve(statusOf([ASKED], 1, 1)),
      },
      {
        label: "counts nothing busy",
        asked: ASKED,
        read: () => Promise.resolve(statusOf([ASKED], 0, 0)),
      },
      {
        label: "cannot be read",
        asked: ASKED,
        read: () => Promise.reject(new Error("host.status failed")),
      },
      {
        // Each answer gives another member's terminal a fresh id.
        label: "lists another member's terminal under a new id",
        asked: { ...UNNAMED, sessionId: "opaque-1" },
        read: () =>
          Promise.resolve(
            statusOf([{ ...UNNAMED, sessionId: "opaque-2" }], 1, 0),
          ),
      },
    ])("keeps the refusal when the host $label", async ({ asked, read }) => {
      const { answer, binding, row } = await suspendAnyway(asked, read);
      await answerWith(answer, BUSY);

      const failure = await within(row).findByRole("alert");
      expect(
        within(failure).getByRole("button", { name: "Suspend anyway" }),
      ).toBeTruthy();
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });

    it("keeps a refusal the server offers no confirmation for, reading no host status", async () => {
      const hostStatus = vi.fn(() => Promise.resolve(statusOf([ASKED], 1, 0)));
      const { answer, binding, row } = await suspendAnyway(ASKED, hostStatus);
      await answerWith(answer, refusal(409, "sandbox_busy"));

      const failure = await within(row).findByRole("alert");
      expect(
        within(failure).queryByRole("button", { name: "Suspend anyway" }),
      ).toBeNull();
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(hostStatus).not.toHaveBeenCalled();
    });

    it("sends the plain Suspend only, reading no host status, when the server accepts it", async () => {
      const hostStatus = vi.fn(() => Promise.resolve(statusOf([ASKED], 1, 0)));
      const { answer, binding, client, main } = await suspendAnyway(
        ASKED,
        hostStatus,
      );
      await answerWith(answer, {
        kind: "ok",
        settled: true,
        state: "suspended",
      });
      await waitFor(() => expect(client.isMutating()).toBe(0));

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        main.id,
        "suspend",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      );
      expect(hostStatus).not.toHaveBeenCalled();
    });

    it("sends no confirmed Suspend once the sign-in ended during the host status read", async () => {
      const read = Promise.withResolvers<NamedHostStatus>();
      const hostStatus = vi.fn(() => read.promise);
      const { answer, binding, client } = await suspendAnyway(
        ASKED,
        hostStatus,
      );
      await answerWith(answer, BUSY);
      await waitFor(() => expect(hostStatus).toHaveBeenCalledTimes(1));

      const runtimeBinding = billingBinding;
      if (runtimeBinding === null) {
        throw new Error("Expected the signed-in runtime binding");
      }
      await act(async () => {
        await runtimeBinding.auth.signOut();
      });
      await act(async () => {
        read.resolve(statusOf([ASKED], 1, 0));
        await read.promise;
      });
      await waitFor(() => expect(client.isMutating()).toBe(0));

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });
  });

  it("offers a confirmed force suspend only after an ordinary suspend is busy", async () => {
    const { answer, binding, main, other } = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      main.id,
      "suspend",
      { gesture: null, answerOnceRecorded: true },
      expect.any(Number),
    );
    await act(async () => {
      answer.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await answer.promise;
    });

    const failure = await within(row).findByRole("alert");
    expect(failure.textContent).toContain("Support reference: SBX-0601");
    await userEvent.click(
      within(failure).getByRole("button", { name: "Suspend anyway" }),
    );
    const confirmation = await screen.findByRole("dialog");
    expect(confirmation.textContent).toContain(
      "This sandbox is still running and charges continue. Active agents and terminals may stop. Unsaved work may be lost.",
    );
    expect(
      within(confirmation).getByRole("button", { name: "Cancel" }),
    ).toBeTruthy();
    expect(
      within(confirmation).getByRole("button", { name: "Suspend anyway" }),
    ).toBeTruthy();

    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

    const forced = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(forced.promise);
    await userEvent.click(
      within(failure).getByRole("button", { name: "Suspend anyway" }),
    );
    const forceConfirmation = await screen.findByRole("dialog");
    await userEvent.click(
      within(forceConfirmation).getByRole("button", {
        name: "Suspend anyway",
      }),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      2,
      main.id,
      "suspend",
      { gesture: null, answerOnceRecorded: true, force: true },
      expect.any(Number),
    );

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await act(async () => {
      forced.resolve({ kind: "ok", settled: true, state: "suspended" });
      await forced.promise;
    });
    expect(
      await within(row).findByRole("button", { name: "Resume" }),
    ).toBeTruthy();
  });

  it("does not offer force again after a forced busy answer until a fresh ordinary Retry is busy", async () => {
    const { answer, binding, main } = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      answer.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await answer.promise;
    });
    const failure = await within(row).findByRole("alert");
    const forced = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(forced.promise);
    await userEvent.click(
      within(failure).getByRole("button", { name: "Suspend anyway" }),
    );
    const confirmation = await screen.findByRole("dialog");
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Suspend anyway" }),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      2,
      main.id,
      "suspend",
      { gesture: null, answerOnceRecorded: true, force: true },
      expect.any(Number),
    );
    await act(async () => {
      forced.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await forced.promise;
    });

    const repeatedFailure = await within(row).findByRole("alert");
    expect(
      within(repeatedFailure).queryByRole("button", {
        name: "Suspend anyway",
      }),
    ).toBeNull();
    const retried = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(retried.promise);
    await userEvent.click(
      within(repeatedFailure).getByRole("button", { name: "Retry" }),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      3,
      main.id,
      "suspend",
      { gesture: null, answerOnceRecorded: true },
      expect.any(Number),
    );
    await act(async () => {
      retried.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await retried.promise;
    });
    const freshFailure = await within(row).findByRole("alert");
    expect(
      within(freshFailure).getByRole("button", { name: "Suspend anyway" }),
    ).toBeTruthy();
  });

  it("keeps the force confirmation open and working while its row is not drawn", async () => {
    const { answer, binding, main } = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      answer.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await answer.promise;
    });
    const failure = await within(row).findByRole("alert");
    await userEvent.click(
      within(failure).getByRole("button", { name: "Suspend anyway" }),
    );

    act(() => useRowDrawingStore.setState({ drawn: false }));
    expect(failure.isConnected).toBe(false);
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Suspend anyway",
      }),
    );

    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      2,
      main.id,
      "suspend",
      { gesture: null, answerOnceRecorded: true, force: true },
      expect.any(Number),
    );
  });

  it("keeps a capacity wait's Cancel pending, then failed, across its row not being drawn", async () => {
    const operationId = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
    const cancellation = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    setup(SUSPEND_CASE, {
      state: "starting",
      capacityWait: { operationId, since: 1_791_000_020_000 },
      wakeOperationId: operationId,
      capacityWaitSupported: true,
    });
    const binding = mocks.binding;
    if (binding === null) throw new Error("Expected the signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.cancelSandboxWake.mockReturnValue(cancellation.promise);
    const row = await screen.findByRole("region", { name: "build-box" });
    await userEvent.click(
      await within(row).findByRole("button", { name: "Cancel" }),
    );
    const setDrawn = (drawn: boolean): void =>
      act(() => useRowDrawingStore.setState({ drawn }));

    setDrawn(false);
    expect(within(row).queryByRole("button", { name: "Cancel" })).toBeNull();
    setDrawn(true);
    expect(
      within(row)
        .getByRole("button", { name: /Cancel/ })
        .hasAttribute("disabled"),
    ).toBe(true);

    setDrawn(false);
    await act(async () => {
      cancellation.resolve(refusal(503, "provider_unavailable"));
      await cancellation.promise;
    });
    setDrawn(true);

    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Couldn't cancel the wait. Try again.",
    );
  });

  it("keeps a row held while its capacity wait's Cancel is unanswered, though the list no longer has the wait", async () => {
    const operationId = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
    const cancellation = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const { client, main, other } = setup(SUSPEND_CASE, {
      state: "starting",
      capacityWait: { operationId, since: 1_791_000_020_000 },
      wakeOperationId: operationId,
      capacityWaitSupported: true,
    });
    const binding = mocks.binding;
    if (binding === null) throw new Error("Expected the signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.cancelSandboxWake.mockReturnValue(cancellation.promise);
    const inFlight = (): boolean | undefined =>
      useRowDrawingStore.getState().facts.getState().get(main.id)?.inFlight;
    const row = await screen.findByRole("region", { name: "build-box" });
    await userEvent.click(
      await within(row).findByRole("button", { name: "Cancel" }),
    );

    const { capacityWait: _capacityWait, ...activeWake } = main;
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [activeWake, other] },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(within(row).queryByText("Waiting for room")).toBeNull(),
    );
    expect(inFlight()).toBe(true);

    await act(async () => {
      cancellation.resolve(refusal(503, "provider_unavailable"));
      await cancellation.promise;
    });
    await waitFor(() => expect(inFlight()).toBe(false));
  });

  it("closes force confirmation when a list refresh no longer offers Suspend", async () => {
    const { answer, binding, client, main, other } = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      answer.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await answer.promise;
    });
    const failure = await within(row).findByRole("alert");
    await userEvent.click(
      within(failure).getByRole("button", { name: "Suspend anyway" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await within(row).findByRole("button", { name: "Resume" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(row).queryByRole("alert")).toBeNull();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "a non-busy Suspend refusal with the hint",
      testCase: SUSPEND_CASE,
      code: "sandbox_transition_conflict",
      forceSuspendSupported: true,
    },
    {
      label: "an older Suspend refusal without the hint",
      testCase: SUSPEND_CASE,
      code: "sandbox_busy",
      forceSuspendSupported: false,
    },
    {
      label: "Stop on a busy sandbox with the hint",
      testCase: STOP_CASE,
      code: "sandbox_busy",
      forceSuspendSupported: true,
    },
  ])(
    "does not offer force suspend for $label",
    async ({ testCase, code, forceSuspendSupported }) => {
      const { answer } = setup(testCase, null);
      const row = await press(testCase);
      await act(async () => {
        const refused = refusal(409, code);
        answer.resolve(
          forceSuspendSupported
            ? { ...refused, forceSuspendSupported: true }
            : refused,
        );
        await answer.promise;
      });
      const failure = await within(row).findByRole("alert");
      expect(
        within(failure).queryByRole("button", { name: "Suspend anyway" }),
      ).toBeNull();
    },
  );

  it.each(CASES)(
    "shows $verb pending on its disabled button, leaves another sandbox alone, and settles on success",
    async (testCase) => {
      const { answer, binding, main, other } = setup(testCase, null);
      const row = await press(testCase);

      expect((await within(row).findByRole("status")).textContent).toBe(
        testCase.pending,
      );
      expect(
        within(row)
          .getByRole("button", { name: testCase.pending })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(row)
          .getByRole("button", { name: "Details" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(row).queryByRole("button", {
          name: "More actions for build-box",
        }),
      ).toBeNull();
      const otherRow = screen.getByRole("region", { name: "other-box" });
      expect(within(otherRow).queryByRole("status")).toBeNull();
      expect(
        within(otherRow)
          .getByRole("button", { name: "Suspend" })
          .hasAttribute("disabled"),
      ).toBe(false);

      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes:
            testCase.verb === "destroy"
              ? [other]
              : [{ ...main, state: testCase.reached }, other],
        },
      });
      await act(async () => {
        answer.resolve({ kind: "ok", settled: true, state: testCase.reached });
        await answer.promise;
      });
      if (testCase.verb === "destroy") {
        await waitFor(() =>
          expect(
            screen.queryByRole("region", { name: "build-box" }),
          ).toBeNull(),
        );
      } else {
        const nextLabel = new Map<HostSandboxState, string>([
          ["awake", "Suspend"],
          ["stopped", "Start"],
          ["suspended", "Resume"],
        ]).get(testCase.reached);
        if (nextLabel === undefined)
          throw new Error("Expected a settled action");
        expect(
          (
            await within(row).findByRole("button", { name: nextLabel })
          ).hasAttribute("disabled"),
        ).toBe(false);
        expect(within(row).queryByRole("status")).toBeNull();
      }
    },
  );

  it.each(CASES)(
    "keeps $verb's typed refusal on the row and in Details, then Retry runs it again",
    async (testCase) => {
      const { answer, binding, client } = setup(testCase, null);
      const row = await press(testCase);
      await act(async () => {
        answer.resolve(refusal(409, "sandbox_busy"));
        await answer.promise;
      });
      const line = await within(row).findByRole("alert");
      const reason =
        "It's in use (an agent turn or a running shell), so it stays awake.";
      const sentence = `Couldn't ${testCase.verb} build-box. ${reason}`;
      expect(line.textContent).toContain(sentence);
      expect(line.textContent).toContain(
        `Support reference: ${testCase.reference}`,
      );
      // An identical list refresh must not erase the local outcome.
      await act(async () => {
        await client.invalidateQueries();
      });
      expect(within(row).getByRole("alert").textContent).toContain(sentence);
      expect(
        within(screen.getByRole("region", { name: "other-box" })).queryByRole(
          "alert",
        ),
      ).toBeNull();

      await userEvent.click(
        within(line).getByRole("button", { name: "Details" }),
      );
      const history = await screen.findByRole("region", { name: "History" });
      expect(history.textContent).toContain(
        `Couldn't ${testCase.verb} build-box`,
      );
      expect(history.textContent).toContain(reason);
      // Details shows the SBX code; the raw code goes only in the export.
      expect(history.textContent).not.toContain("Failure code");
      expect(history.textContent).not.toContain("sandbox_busy");
      expect(history.textContent).toContain(
        `Support reference: ${testCase.reference}`,
      );
      expect(await copiedDiagnostics()).toContain("sandbox_busy");
      await userEvent.keyboard("{Escape}");

      const retry = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValue(retry.promise);
      binding.auth.destroySandbox.mockReturnValue(retry.promise);
      await userEvent.click(
        within(line).getByRole("button", { name: "Retry" }),
      );
      expect((await within(row).findByRole("status")).textContent).toBe(
        testCase.pending,
      );
      expect(within(row).queryByRole("alert")).toBeNull();
      if (testCase.verb === "destroy") {
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          ["sbx-build", false, true],
          ["sbx-build", false, true],
        ]);
      } else {
        expect(
          binding.auth.runSandboxVerb.mock.calls.map(([id, verb]) => [
            id,
            verb,
          ]),
        ).toEqual([
          ["sbx-build", testCase.verb],
          ["sbx-build", testCase.verb],
        ]);
      }
      await act(async () => {
        retry.resolve({ kind: "ok", settled: true, state: testCase.reached });
        await retry.promise;
      });
      await waitFor(() => expect(within(row).queryByRole("status")).toBeNull());
      expect(within(row).queryByRole("alert")).toBeNull();
    },
  );

  it("asks for the pod's name again in the Overview header after its Destroy failed from the Settings row", async () => {
    mocks.configuration = {
      kind: "team",
      teamId: "team-acme",
      teamName: "Acme",
      environmentId: "env-acme",
    };
    const { answer, binding, client, main } = setup(FROZEN_DESTROY_CASE, {
      kind: "automation",
      state: "awake",
    });
    const sandbox: HostScopeSandbox = {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: main,
      ownerKind: "unknown",
      teamOwned: true,
    };
    await renderWithRunnerHost(
      <>
        <section aria-label="Settings pod row">
          <DrawnSandboxRowActions
            pod={{ name: "build-box (Pod 1)", lifecycle: true }}
            summary={main}
            configuration={LISTED_UNDER}
            credits={mocks.configuration}
            unreachable={false}
            frozenOffersAddCredits={false}
            now={Date.now()}
            settingsFailed={false}
          />
        </section>
        <div data-testid="sandbox-header-actions">
          <SandboxHeaderActions
            hostName={main.displayName}
            sandbox={sandbox}
            onDestroyed={null}
            renderActions={null}
          />
        </div>
      </>,
      client,
    );
    const row = await screen.findByRole("region", {
      name: "Settings pod row",
    });
    await userEvent.click(
      within(row).getByRole("button", {
        name: "More actions for build-box (Pod 1)",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Destroy" }),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Destroy build-box (Pod 1)?",
    );
    await userEvent.type(
      within(screen.getByRole("dialog")).getByRole("textbox", {
        name: "Type the name to confirm",
      }),
      "build-box (Pod 1)",
    );
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Destroy",
      }),
    );
    await waitFor(() =>
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_transition_conflict"));
      await answer.promise;
    });

    const header = screen.getByTestId("sandbox-header-actions");
    await userEvent.click(
      await within(header).findByRole("button", { name: "Retry" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(1);
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Type the name to confirm" }),
      "build-box",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Destroy" }),
    );
    await waitFor(() =>
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(2),
    );
  });
});
