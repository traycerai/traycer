import {
  billingBinding,
  CASES,
  chooseInRow,
  failureOnPage,
  FROZEN_DESTROY_CASE,
  LISTED_UNDER,
  menuButton,
  mocks,
  openMenuIn,
  press,
  pressIn,
  type NamedHostStatus,
  renderWithRunnerHost,
  setup,
  statusLines,
  STOP_CASE,
  SUSPEND_CASE,
  useRowDrawingStore,
} from "./sandbox-row-operation-fixture";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostStatusTerminalSession } from "@traycer/protocol/host/status/contracts";
import type {
  SandboxCancelWakeFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  SandboxHeaderActions,
  SandboxHeaderNotices,
} from "@/components/hosts/sandbox-card";
import { sandboxHeaderMenu } from "@/components/hosts/__tests__/sandbox-header-menu";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import {
  resetSandboxesPage,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { DrawnSandboxRowActions } from "@/components/settings/panels/__tests__/drawn-sandbox-row-actions-fixture";
import {
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  liveSessionReport,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { menuLines } from "@/components/settings/panels/__tests__/sandbox-row-menu-fixture";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSampledNow } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { HostRuntimeContext } from "@/lib/host";

/** An awake row's menu under whatever its last action adds. */
const AWAKE_AFTER_SUSPEND = [
  "Open terminal",
  "New task here",
  "—",
  "Rename",
  "Idle settings…",
  "Stop",
  "—",
  "Destroy",
];

const SUSPENDED_MENU = [
  "Resume",
  "Open terminal",
  "New task here",
  "—",
  "Rename",
  "Idle settings…",
  "—",
  "Destroy",
];

async function rowMenu(row: HTMLElement): Promise<readonly string[]> {
  const lines = menuLines(await openMenuIn(row));
  await userEvent.keyboard("{Escape}");
  return lines;
}

async function waitForState(row: HTMLElement, state: string): Promise<void> {
  await waitFor(() => expect(statusLines(row)[0]).toBe(state));
}

interface ListedSandboxes {
  readonly binding: FakeSandboxBinding;
  readonly client: QueryClient;
  readonly main: SandboxSummary;
  readonly other: SandboxSummary;
}

/** Moves build-box: every later list read answers this state. */
function listingFor(
  sandboxes: ListedSandboxes,
): (state: HostSandboxState) => Promise<void> {
  const { binding, client, main, other } = sandboxes;
  return async (state) => {
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state }, other] },
    });
    await act(() => client.invalidateQueries());
  };
}

/** The row's menu button says whether an action is still unanswered. */
async function waitForBusy(row: HTMLElement, busy: boolean): Promise<void> {
  await waitFor(() =>
    expect(menuButton(row).getAttribute("aria-disabled")).toBe(String(busy)),
  );
}

/** A team pod's Settings row, drawn from what the list reads now. */
function ListedPodRow(props: { readonly sandboxId: string }): ReactNode {
  const list = useSandboxList();
  const now = useSampledNow();
  const summary = list.data?.sandboxes.find(
    (row) => row.id === props.sandboxId,
  );
  if (summary === undefined) return null;
  return (
    <section aria-label="Settings pod row">
      <DrawnSandboxRowActions
        pod={{ name: "build-box (Pod 1)", lifecycle: true }}
        summary={summary}
        configuration={LISTED_UNDER}
        credits={mocks.configuration}
        unreachable={false}
        payerLost={false}
        frozenOffersAddCredits={false}
        now={now}
        settingsFailed={false}
      />
    </section>
  );
}

/**
 * The other readers of build-box's last action: the line under its chat and
 * the Hosts card, each drawn from what the list reads now.
 */
function ChatLineAndHostsCard(props: {
  readonly sandboxId: string;
}): ReactNode {
  const list = useSandboxList();
  const summary = list.data?.sandboxes.find(
    (row) => row.id === props.sandboxId,
  );
  if (summary === undefined) return null;
  const sandbox: HostScopeSandbox = {
    state: summary.state,
    registryState: summary.state,
    frozen: summary.frozen,
    summary,
    ownerKind: "unknown",
    teamOwned: false,
  };
  return (
    <>
      <section aria-label="Chat line">
        <LiveSandboxStatusRow
          summary={summary}
          readOnly={false}
          className={undefined}
          testId={undefined}
        />
      </section>
      <section aria-label="Hosts card">
        <SandboxHeaderActions
          sandbox={sandbox}
          onDestroyed={null}
          renderActions={sandboxHeaderMenu(summary.displayName, undefined)}
        />
        <SandboxHeaderNotices
          sandbox={sandbox}
          teamName={null}
          onDestroyed={null}
        />
      </section>
    </>
  );
}

/** Destroys as "Destroy selected" does, which skips a sandbox no longer idle. */
function DestroyIfIdle(props: { readonly sandbox: SandboxSummary }): ReactNode {
  const destroy = useSandboxDestroy(props.sandbox);
  const startedBy = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return (
    <button
      type="button"
      onClick={() => destroy.mutate({ startedBy, guard: "idle" })}
    >
      Destroy if idle
    </button>
  );
}

/** Destroys build-box from the Hosts card, through its confirmation. */
async function destroyFromHeader(header: HTMLElement): Promise<void> {
  await userEvent.click(
    within(header).getByRole("button", { name: "More actions for build-box" }),
  );
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Destroy" }),
  );
  await confirmDestroy();
}

/** Answers the open question whether to destroy build-box. */
async function confirmDestroy(): Promise<void> {
  const dialog = screen.getByRole("dialog");
  await userEvent.type(
    within(dialog).getByRole("textbox", { name: "Type the name to confirm" }),
    "build-box",
  );
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Destroy" }),
  );
}

/** Takes the records of one outcome out of the mutation cache, as expiry does. */
function expireRecords(client: QueryClient, status: "success" | "error"): void {
  const cache = client.getMutationCache();
  const records = cache.findAll({ status });
  expect(records).not.toHaveLength(0);
  act(() => records.forEach((record) => cache.remove(record)));
}

/** What the chat's line and the Hosts card each say failed. */
async function failuresElsewhere(): Promise<readonly string[]> {
  const surfaces = ["Chat line", "Hosts card"].map((name) =>
    screen.getByRole("region", { name }),
  );
  const alerts = await Promise.all(
    surfaces.map((surface) => within(surface).findByRole("alert")),
  );
  return alerts.map((alert) => alert.textContent);
}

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
    await chooseInRow(row, "Start");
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
    await waitForState(row, "Waiting for a machine");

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
    await chooseInRow(row, "Cancel");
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
    await waitForState(row, "Waiting for a machine");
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
    await waitForState(row, "Waiting for a machine");
    const { capacityWait: _capacityWait, ...activeWake } = main;
    binding.auth.listSandboxes.mockClear();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [activeWake, other] },
    });
    await chooseInRow(row, "Cancel");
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
      expect(statusLines(row)[0]).not.toBe("Waiting for a machine"),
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
          sandbox={sandbox}
          onDestroyed={null}
          renderActions={sandboxHeaderMenu(main.displayName, undefined)}
        />
        <SandboxHeaderNotices
          sandbox={sandbox}
          teamName={null}
          onDestroyed={null}
        />
      </div>,
      client,
    );
    const headerActions = screen.getByTestId("sandbox-header-actions");
    const row = await press(SUSPEND_CASE);
    expect((await within(headerActions).findByRole("status")).textContent).toBe(
      "Suspending · pending",
    );
    expect(statusLines(row)[0]).toBe(SUSPEND_CASE.pending);
    expect(menuButton(row).getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(
      within(headerActions).getByRole("button", {
        name: "More actions for build-box",
      }),
    );
    expect(
      (await screen.findByRole("menuitem", { name: "Suspend" })).hasAttribute(
        "data-disabled",
      ),
    ).toBe(true);
    await userEvent.click(screen.getByRole("menuitem", { name: "Destroy" }));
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
    const history = await failureOnPage(main, client);
    expect(history.textContent).toContain("Support reference: SBX-0601");
    expect(history.textContent).not.toContain("sandbox_busy");
    const retried = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    mocks.binding?.auth.runSandboxVerb.mockReturnValue(retried.promise);
    await userEvent.click(
      within(headerActions).getByRole("button", { name: "Try again" }),
    );
    expect((await within(headerActions).findByRole("status")).textContent).toBe(
      "Suspending · pending",
    );
    expect(statusLines(row)[0]).toBe(SUSPEND_CASE.pending);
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
            sandbox={sandbox}
            onDestroyed={null}
            renderActions={sandboxHeaderMenu(main.displayName, undefined)}
          />
          <SandboxHeaderNotices
            sandbox={sandbox}
            teamName={null}
            onDestroyed={null}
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
      <SandboxTileStateFrame staysOpen={false}>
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
          payerLost={false}
          frozenOffersAddCredits={false}
          now={Date.now()}
          settingsFailed={false}
        />
      </section>,
      client,
    );
    await press(testCase);
    const otherView = screen.getByRole("region", { name: "Another view" });
    await within(otherView).findByRole("status");
    expect(statusLines(otherView)[0]).toBe(testCase.pending);
    expect(menuButton(otherView).getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "suspended" });
      await answer.promise;
    });
  });

  it("keeps the focused menu button and opens nothing by click or keyboard while an action is in flight", async () => {
    const resumeCase = CASES.find((entry) => entry.verb === "resume");
    if (resumeCase === undefined) throw new Error("Expected the Resume case");
    const { answer } = setup(resumeCase, null);
    const row = await press(resumeCase);
    await within(row).findByRole("status");
    const button = menuButton(row);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);

    await userEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(menuButton(row)).toBe(button);
    await act(async () => {
      answer.resolve({ kind: "ok", settled: true, state: "awake" });
      await answer.promise;
    });
  });

  it("closes an open menu when an action on that sandbox starts elsewhere", async () => {
    const { client, main } = setup(SUSPEND_CASE, null);
    const row = await screen.findByRole("region", { name: "build-box" });
    await openMenuIn(row);
    const elsewhere = client.getMutationCache().build(client, {
      mutationKey: sandboxMutationKeys.verb(main.id),
      mutationFn: () => new Promise<void>(() => undefined),
      onMutate: () => ({
        userId: useAuthStore.getState().contextMetadata?.userId,
      }),
    });

    act(() => {
      void elsewhere.execute("suspend");
    });

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(statusLines(row)[0]).toBe(SUSPEND_CASE.pending);
    expect(menuButton(row).getAttribute("aria-disabled")).toBe("true");
  });

  it("closes an open Stop confirmation when the row suspends, sends nothing, and keeps it closed when the row wakes", async () => {
    const { binding, client, main, other } = setup(STOP_CASE, null);
    const row = await screen.findByRole("region", { name: "build-box" });
    await chooseInRow(row, "Stop");
    expect(screen.getByRole("dialog").textContent).toContain("Stop build-box?");

    const listing = listingFor({ binding, client, main, other });
    await listing("suspended");
    await waitForState(row, "Suspended");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();

    await listing("awake");
    await waitForState(row, "Awake");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the name again after a Destroy the row closed on its own", async () => {
    const resumeCase = CASES.find((entry) => entry.verb === "resume");
    if (resumeCase === undefined) throw new Error("Expected the Resume case");
    const { binding, client, main, other } = setup(resumeCase, null);
    const row = await screen.findByRole("region", { name: "build-box" });
    const openDestroy = async (): Promise<HTMLElement> => {
      await chooseInRow(row, "Destroy");
      return screen.getByRole("dialog");
    };
    const listing = listingFor({ binding, client, main, other });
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
    await waitForState(row, "Awake");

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
                  sandbox={sandbox}
                  onDestroyed={null}
                  renderActions={sandboxHeaderMenu(main.displayName, undefined)}
                />
                <SandboxHeaderNotices
                  sandbox={sandbox}
                  teamName={null}
                  onDestroyed={null}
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
    await within(row).findByRole("alert");
    expect(statusLines(row)).toEqual(["Couldn't stop", "SBX-0701"]);
    expect((await rowMenu(row)).slice(0, 2)).toEqual(["Retry stop", "—"]);
    expect(
      within(screen.getByTestId("sandbox-header-actions")).getByRole("alert")
        .textContent,
    ).toContain("Couldn't stop build-box. This sandbox is changing state.");

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await act(() => client.invalidateQueries());
    await waitForState(row, "Suspended");
    expect(within(row).queryByRole("alert")).toBeNull();
    rerender(card("suspended"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    {
      testCase: SUSPEND_CASE,
      from: "awake",
      moves: [
        ["suspending", "Suspending…"],
        ["suspended", "Suspended"],
        ["resuming", "Resuming…"],
        ["awake", "Awake"],
      ],
      menu: ["Suspend", ...AWAKE_AFTER_SUSPEND],
    },
    {
      testCase: STOP_CASE,
      from: "awake",
      moves: [
        ["suspending", "Suspending…"],
        ["suspended", "Suspended"],
      ],
      menu: SUSPENDED_MENU,
    },
    {
      testCase: FROZEN_DESTROY_CASE,
      from: "suspended",
      moves: [
        ["resuming", "Resuming…"],
        ["awake", "Awake"],
      ],
      menu: ["Suspend", ...AWAKE_AFTER_SUSPEND],
    },
  ] as const)(
    "drops a failed $testCase.label from the row once the sandbox rests in another state",
    async ({ testCase, from, moves, menu }) => {
      const sandboxes = setup(testCase, { state: from });
      const row = await press(testCase);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await within(row).findByRole("alert");

      const listing = listingFor(sandboxes);
      for (const [state, line] of moves) {
        await listing(state);
        await waitForState(row, line);
      }

      expect(within(row).queryByRole("alert")).toBeNull();
      expect(await rowMenu(row)).toEqual(menu);
    },
  );

  it("shows a refusal that arrived while the sandbox was moving once it is back where Suspend was pressed", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await waitForBusy(row, true);
    const listing = listingFor(sandboxes);
    await listing("suspending");
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await waitForBusy(row, false);
    expect(statusLines(row)[0]).toBe("Suspending…");
    expect(within(row).queryByRole("alert")).toBeNull();

    await listing("awake");
    await waitForState(row, "Couldn't suspend");
    expect(statusLines(row)).toEqual(["Couldn't suspend", "SBX-0601"]);
    expect(await rowMenu(row)).toEqual([
      "Retry suspend",
      "—",
      ...AWAKE_AFTER_SUSPEND,
    ]);
  });

  it.each([
    {
      testCase: SUSPEND_CASE,
      from: "awake",
      moving: "suspending",
      line: "Suspending…",
      rest: "suspended",
      restLine: "Suspended",
      menu: SUSPENDED_MENU,
    },
    {
      testCase: FROZEN_DESTROY_CASE,
      from: "suspended",
      moving: "resuming",
      line: "Resuming…",
      rest: "awake",
      restLine: "Awake",
      menu: ["Suspend", ...AWAKE_AFTER_SUSPEND],
    },
    {
      testCase: FROZEN_DESTROY_CASE,
      from: "stopped",
      moving: "starting",
      line: "Starting…",
      rest: "awake",
      restLine: "Awake",
      menu: ["Suspend", ...AWAKE_AFTER_SUSPEND],
    },
  ] as const)(
    "never shows a $testCase.label refusal that arrived while $moving and found the sandbox $rest",
    async ({ testCase, from, moving, line, rest, restLine, menu }) => {
      const sandboxes = setup(testCase, { state: from });
      const row = await press(testCase);
      await waitForBusy(row, true);
      const listing = listingFor(sandboxes);
      await listing(moving);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await waitFor(() => expect(statusLines(row)[0]).toBe(line));
      expect(within(row).queryByRole("alert")).toBeNull();

      await listing(rest);
      await waitForState(row, restLine);
      expect(within(row).queryByRole("alert")).toBeNull();
      expect(await rowMenu(row)).toEqual(menu);
    },
  );

  it.each([
    {
      testCase: SUSPEND_CASE,
      from: "awake",
      rest: "suspended",
      restLine: "Suspended",
    },
    {
      testCase: STOP_CASE,
      from: "awake",
      rest: "stopped",
      restLine: "Stopped",
    },
    {
      testCase: FROZEN_DESTROY_CASE,
      from: "suspended",
      rest: "awake",
      restLine: "Awake",
    },
  ] as const)(
    "keeps a failed $testCase.label on the chat line and the Hosts card after the row drops it",
    async ({ testCase, from, rest, restLine }) => {
      const sandboxes = setup(testCase, { state: from });
      await renderWithRunnerHost(
        <ChatLineAndHostsCard sandboxId={sandboxes.main.id} />,
        sandboxes.client,
      );
      const row = await press(testCase);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await within(row).findByRole("alert");

      await listingFor(sandboxes)(rest);
      await waitForState(row, restLine);
      expect(within(row).queryByRole("alert")).toBeNull();
      const failure: unknown = expect.stringContaining(
        `Couldn't ${testCase.verb} build-box`,
      );
      expect(await failuresElsewhere()).toEqual([failure, failure]);
    },
  );

  it("shows nothing on a row opened after the sandbox moved on, while the chat line and the Hosts card still show the failure", async () => {
    useRowDrawingStore.setState({ mounted: false });
    const sandboxes = setup(SUSPEND_CASE, null);
    await renderWithRunnerHost(
      <ChatLineAndHostsCard sandboxId={sandboxes.main.id} />,
      sandboxes.client,
    );
    const chat = await screen.findByRole("region", { name: "Chat line" });
    await pressIn(chat, SUSPEND_CASE);
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await within(chat).findByRole("alert");
    await listingFor(sandboxes)("suspended");

    act(() => useRowDrawingStore.setState({ mounted: true }));
    const row = await screen.findByRole("region", { name: "build-box" });
    await waitForState(row, "Suspended");
    expect(within(row).queryByRole("alert")).toBeNull();
    expect(await rowMenu(row)).toEqual(SUSPENDED_MENU);
    const failure: unknown = expect.stringContaining(
      "Couldn't suspend build-box",
    );
    expect(await failuresElsewhere()).toEqual([failure, failure]);
  });

  it("does not bring a dropped failure back to a reopened row until the page is reset", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await within(row).findByRole("alert");
    const listing = listingFor(sandboxes);
    await listing("suspended");
    await waitForState(row, "Suspended");

    act(() => useRowDrawingStore.setState({ mounted: false }));
    await listing("awake");
    act(() => useRowDrawingStore.setState({ mounted: true }));
    const reopened = await screen.findByRole("region", { name: "build-box" });
    await waitForState(reopened, "Awake");
    expect(within(reopened).queryByRole("alert")).toBeNull();

    act(() => resetSandboxesPage());
    await waitForState(reopened, "Couldn't suspend");
  });

  it("drops each failure the sandbox has left behind, older ones too, and shows a newer one", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await waitForState(row, "Couldn't suspend");
    await press(STOP_CASE);
    await waitForState(row, "Couldn't stop");

    const listing = listingFor(sandboxes);
    await listing("suspended");
    await waitForState(row, "Suspended");
    expect(within(row).queryByRole("alert")).toBeNull();
    await listing("awake");
    await waitForState(row, "Awake");
    expect(within(row).queryByRole("alert")).toBeNull();

    await press(SUSPEND_CASE);
    await waitForState(row, "Couldn't suspend");
  });

  it("leaves another sandbox's earlier failure on its own row when this row drops one", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    const otherRow = await screen.findByRole("region", { name: "other-box" });
    await pressIn(otherRow, SUSPEND_CASE);
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await waitForState(otherRow, "Couldn't suspend");
    const row = await press(SUSPEND_CASE);
    await waitForState(row, "Couldn't suspend");

    await listingFor(sandboxes)("suspended");
    await waitForState(row, "Suspended");
    expect(statusLines(otherRow)[0]).toBe("Couldn't suspend");
  });

  it("shows an older action still pending once the row drops a newer failure", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    sandboxes.binding.auth.destroySandbox.mockResolvedValue(
      refusal(409, "sandbox_busy"),
    );
    await renderWithRunnerHost(
      <ChatLineAndHostsCard sandboxId={sandboxes.main.id} />,
      sandboxes.client,
    );
    const row = await press(SUSPEND_CASE);
    await waitForState(row, SUSPEND_CASE.pending);
    await destroyFromHeader(screen.getByRole("region", { name: "Hosts card" }));
    await waitForState(row, "Couldn't destroy");

    await listingFor(sandboxes)("suspended");
    await waitForState(row, SUSPEND_CASE.pending);
  });

  it("shows an older failure that still holds once a newer one is dropped", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    sandboxes.binding.auth.destroySandbox.mockResolvedValue(
      refusal(409, "sandbox_busy"),
    );
    await renderWithRunnerHost(
      <ChatLineAndHostsCard sandboxId={sandboxes.main.id} />,
      sandboxes.client,
    );
    const row = await press(SUSPEND_CASE);
    await waitForState(row, SUSPEND_CASE.pending);
    const listing = listingFor(sandboxes);
    // Pressed while suspending, so the Destroy belongs to suspended.
    await listing("suspending");
    await destroyFromHeader(screen.getByRole("region", { name: "Hosts card" }));
    await waitFor(() =>
      expect(
        sandboxes.client.getMutationCache().findAll({ status: "error" }),
      ).toHaveLength(1),
    );
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await waitForBusy(row, false);

    await listing("awake");
    await waitForState(row, "Couldn't suspend");
  });

  it.each([
    {
      elsewhere: "the sandbox rested elsewhere",
      rests: ["suspended", "awake"],
    },
    { elsewhere: "the row saw no other rest", rests: [] },
  ] as const)(
    "keeps a failure off the row after a later action went through and its record expired, when $elsewhere",
    async ({ rests }) => {
      const sandboxes = setup(SUSPEND_CASE, null);
      await renderWithRunnerHost(
        <ChatLineAndHostsCard sandboxId={sandboxes.main.id} />,
        sandboxes.client,
      );
      const row = await press(SUSPEND_CASE);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await waitForState(row, "Couldn't suspend");

      sandboxes.binding.auth.runSandboxVerb.mockResolvedValue({
        kind: "ok",
        settled: true,
        state: "awake",
      });
      const card = screen.getByRole("region", { name: "Hosts card" });
      await userEvent.click(
        within(card).getByRole("button", { name: "Try again" }),
      );
      await waitForState(row, "Awake");
      const listing = listingFor(sandboxes);
      for (const state of rests) await listing(state);

      expireRecords(sandboxes.client, "success");

      // The other surfaces still read the newest record left: the failure.
      const failure: unknown = expect.stringContaining(
        "Couldn't suspend build-box",
      );
      expect(await failuresElsewhere()).toEqual([failure, failure]);
      expect(statusLines(row)[0]).toBe("Awake");
      expect(within(row).queryByRole("alert")).toBeNull();
    },
  );

  it("keeps a failure whose starting state is unknown, wherever the sandbox rests", async () => {
    const { binding, client, main, other } = setup(SUSPEND_CASE, null);
    binding.auth.destroySandbox.mockResolvedValue(refusal(409, "sandbox_busy"));
    await screen.findByRole("region", { name: "build-box" });
    // Pressed from a surface still drawing a sandbox the list no longer has.
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [other] },
    });
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "build-box" })).toBeNull(),
    );
    await renderWithRunnerHost(
      <div data-testid="sandbox-header-actions">
        <SandboxHeaderActions
          sandbox={{
            state: main.state,
            registryState: main.state,
            frozen: false,
            summary: main,
            ownerKind: "unknown",
            teamOwned: false,
          }}
          onDestroyed={null}
          renderActions={sandboxHeaderMenu(main.displayName, undefined)}
        />
        <SandboxHeaderNotices
          sandbox={{
            state: main.state,
            registryState: main.state,
            frozen: false,
            summary: main,
            ownerKind: "unknown",
            teamOwned: false,
          }}
          teamName={null}
          onDestroyed={null}
        />
      </div>,
      client,
    );
    await destroyFromHeader(screen.getByTestId("sandbox-header-actions"));
    await waitFor(() =>
      expect(
        client.getMutationCache().findAll({ status: "error" }),
      ).toHaveLength(1),
    );

    const listing = listingFor({ binding, client, main, other });
    await listing("awake");
    const row = await screen.findByRole("region", { name: "build-box" });
    await waitForState(row, "Couldn't destroy");
    await listing("suspended");
    await waitFor(() =>
      expect(menuButton(row).getAttribute("aria-disabled")).toBe("false"),
    );
    await waitForState(row, "Couldn't destroy");
  });

  it("does not bring a skipped Destroy back once a later failure is dropped", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    await renderWithRunnerHost(
      <DestroyIfIdle sandbox={sandboxes.main} />,
      sandboxes.client,
    );
    const row = await screen.findByRole("region", { name: "build-box" });
    await userEvent.click(
      screen.getByRole("button", { name: "Destroy if idle" }),
    );
    const skipped = "Skipped · no longer idle, left as it is";
    await waitFor(() => expect(statusLines(row)[1]).toBe(skipped));
    await press(SUSPEND_CASE);
    await act(async () => {
      sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
      await sandboxes.answer.promise;
    });
    await waitForState(row, "Couldn't suspend");

    await listingFor(sandboxes)("suspended");
    await waitForState(row, "Suspended");
    expect(statusLines(row)[1]).not.toBe(skipped);
    expect(within(row).queryByRole("alert")).toBeNull();
  });

  it("forgets a dropped failure whose record has expired, at the next drop on any sandbox", async () => {
    const sandboxes = setup(SUSPEND_CASE, null);
    const { binding, client, main, other, answer } = sandboxes;
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_busy"));
      await answer.promise;
    });
    await waitForState(row, "Couldn't suspend");
    await listingFor(sandboxes)("suspended");
    await waitForState(row, "Suspended");
    const [first] = useSandboxesPageStore.getState().droppedActions;
    expireRecords(client, "error");

    const otherRow = screen.getByRole("region", { name: "other-box" });
    await pressIn(otherRow, SUSPEND_CASE);
    await waitForState(otherRow, "Couldn't suspend");
    const [second] = client.getMutationCache().findAll({ status: "error" });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          { ...main, state: "suspended" },
          { ...other, state: "suspended" },
        ],
      },
    });
    await act(() => client.invalidateQueries());
    await waitForState(otherRow, "Suspended");

    expect(second.mutationId).not.toBe(first);
    expect([...useSandboxesPageStore.getState().droppedActions]).toEqual([
      second.mutationId,
    ]);
  });

  it.each([
    { moving: "suspending", rest: "suspended", line: "Couldn't destroy" },
    { moving: "suspending", rest: "awake", line: "Awake" },
    { moving: "stopping", rest: "stopped", line: "Couldn't destroy" },
    { moving: "stopping", rest: "awake", line: "Awake" },
    { moving: "creating", rest: "awake", line: "Couldn't destroy" },
    { moving: "creating", rest: "failed", line: "Failed to start" },
  ] as const)(
    "reads $line for a Destroy refused while $moving once the sandbox rests $rest",
    async ({ moving, rest, line }) => {
      const sandboxes = setup(FROZEN_DESTROY_CASE, { state: moving });
      const row = await press(FROZEN_DESTROY_CASE);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await waitFor(() =>
        expect(
          sandboxes.client.getMutationCache().findAll({ status: "error" }),
        ).toHaveLength(1),
      );
      await waitForBusy(row, false);

      await listingFor(sandboxes)(rest);
      await waitForState(row, line);
    },
  );

  it.each([
    { from: "failed", line: "Couldn't destroy" },
    { from: "awake", line: "Failed to start" },
  ] as const)(
    "reads $line on a failed sandbox's row after a Destroy refused while $from",
    async ({ from, line }) => {
      const sandboxes = setup(FROZEN_DESTROY_CASE, { state: from });
      const row = await press(FROZEN_DESTROY_CASE);
      await act(async () => {
        sandboxes.answer.resolve(refusal(409, "sandbox_busy"));
        await sandboxes.answer.promise;
      });
      await waitForState(row, "Couldn't destroy");

      await listingFor(sandboxes)("failed");
      await waitForState(row, line);
    },
  );

  it("reads a pod's update over its failed Stop, and the failure again once the update ends", async () => {
    mocks.configuration = {
      kind: "team",
      teamId: "team-acme",
      teamName: "Acme",
      environmentId: "env-acme",
    };
    const { answer, binding, client, main, other } = setup(STOP_CASE, {
      kind: "automation",
    });
    await renderWithRunnerHost(<ListedPodRow sandboxId={main.id} />, client);
    const row = await screen.findByRole("region", { name: "Settings pod row" });
    await chooseInRow(row, "Stop");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }),
    );
    await act(async () => {
      answer.resolve(refusal(409, "sandbox_busy"));
      await answer.promise;
    });
    await waitForState(row, "Couldn't stop");

    const listUpdating = async (updating: boolean): Promise<void> => {
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...main, updating }, other] },
      });
      await act(() => client.invalidateQueries());
    };
    await listUpdating(true);
    await waitForState(row, "Updating…");
    expect(within(row).queryByRole("alert")).toBeNull();
    await listUpdating(false);
    await waitForState(row, "Couldn't stop");
  });

  it("uses the refusal's mapped support reference before the verb's reference", async () => {
    const testCase = SUSPEND_CASE;
    const { answer } = setup(testCase, null);
    const row = await press(testCase);
    await act(async () => {
      answer.resolve(refusal(503, "provider-error"));
      await answer.promise;
    });
    await within(row).findByRole("alert");
    expect(statusLines(row)).toEqual(["Couldn't suspend", "SBX-0413"]);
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
    expect(menuButton(currentRow).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(await rowMenu(currentRow)).toEqual([
      "Suspend",
      ...AWAKE_AFTER_SUSPEND,
    ]);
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
      await chooseInRow(row, "Suspend");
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

        await waitForState(row, "Suspended");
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

    it("reads as suspending, with no failure, from the refused plain Suspend until the confirmed one succeeds", async () => {
      const read = Promise.withResolvers<NamedHostStatus>();
      const hostStatus = vi.fn(() => read.promise);
      const sandboxes = await suspendAnyway(ASKED, hostStatus);
      const { answer, binding, row } = sandboxes;
      const confirmed =
        Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValue(confirmed.promise);

      await answerWith(answer, BUSY);
      await waitFor(() => expect(hostStatus).toHaveBeenCalledTimes(1));
      expect(statusLines(row)[0]).toBe(SUSPEND_CASE.pending);
      expect(within(row).queryByRole("alert")).toBeNull();

      await act(async () => {
        read.resolve(statusOf([ASKED], 1, 0));
        await read.promise;
      });
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
      );
      expect(statusLines(row)[0]).toBe(SUSPEND_CASE.pending);
      expect(within(row).queryByRole("alert")).toBeNull();

      await answerWith(confirmed, {
        kind: "ok",
        settled: true,
        state: "suspended",
      });
      const listing = listingFor(sandboxes);
      await listing("suspended");
      await waitForState(row, "Suspended");
      await waitForBusy(row, false);
      expect(within(row).queryByRole("alert")).toBeNull();
      expect(await rowMenu(row)).toEqual(SUSPENDED_MENU);

      // Resumed elsewhere.
      await listing("awake");
      await waitForState(row, "Awake");
      expect(within(row).queryByRole("alert")).toBeNull();
      expect(await rowMenu(row)).toEqual(["Suspend", ...AWAKE_AFTER_SUSPEND]);
    });

    it("shows one failure when the confirmed Suspend is refused, and Retry sends the plain one", async () => {
      const hostStatus = vi.fn(() => Promise.resolve(statusOf([ASKED], 1, 0)));
      const { answer, binding, main, row } = await suspendAnyway(
        ASKED,
        hostStatus,
      );
      const confirmed =
        Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValue(confirmed.promise);
      await answerWith(answer, BUSY);
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
      );
      await answerWith(confirmed, refusal(500, "sandbox_internal_error"));

      await waitForState(row, "Couldn't suspend");
      expect(statusLines(row)).toEqual(["Couldn't suspend", "SBX-0601"]);
      expect(within(row).getAllByRole("alert")).toHaveLength(1);
      expect(await rowMenu(row)).toEqual([
        "Retry suspend",
        "—",
        ...AWAKE_AFTER_SUSPEND,
      ]);

      await chooseInRow(row, "Retry suspend");
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(3),
      );
      expect(binding.auth.runSandboxVerb).toHaveBeenLastCalledWith(
        main.id,
        "suspend",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      );
      expect(hostStatus).toHaveBeenCalledTimes(1);
    });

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

      await within(row).findByRole("alert");
      expect(await rowMenu(row)).toEqual([
        "Retry suspend",
        "Suspend anyway",
        "—",
        ...AWAKE_AFTER_SUSPEND,
      ]);
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });

    it("keeps a refusal the server offers no confirmation for, reading no host status", async () => {
      const hostStatus = vi.fn(() => Promise.resolve(statusOf([ASKED], 1, 0)));
      const { answer, binding, row } = await suspendAnyway(ASKED, hostStatus);
      await answerWith(answer, refusal(409, "sandbox_busy"));

      await within(row).findByRole("alert");
      expect(await rowMenu(row)).toEqual([
        "Retry suspend",
        "—",
        ...AWAKE_AFTER_SUSPEND,
      ]);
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

    await within(row).findByRole("alert");
    expect(statusLines(row)).toEqual(["Couldn't suspend", "SBX-0601"]);
    const menu = await openMenuIn(row);
    expect(menuLines(menu)).toEqual([
      "Retry suspend",
      "Suspend anyway",
      "—",
      ...AWAKE_AFTER_SUSPEND,
    ]);
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Suspend anyway" }),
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
    await chooseInRow(row, "Suspend anyway");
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
    await waitForState(row, "Suspended");
  });

  it("suspends an unconfigured guest after a busy refusal and confirmation", async () => {
    const { answer, binding, main, other } = setup(SUSPEND_CASE, {
      guestConfigured: false,
    });
    const row = await press(SUSPEND_CASE);
    await act(async () => {
      answer.resolve({
        ...refusal(409, "sandbox_busy"),
        forceSuspendSupported: true,
      });
      await answer.promise;
    });
    await within(row).findByRole("alert");
    expect(statusLines(row)).toEqual(["Couldn't suspend", "SBX-0601"]);

    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "suspended",
    });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await chooseInRow(row, "Suspend anyway");
    const confirmation = await screen.findByRole("dialog");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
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
    await waitForState(row, "Suspended");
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
    await within(row).findByRole("alert");
    const forced = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(forced.promise);
    await chooseInRow(row, "Suspend anyway");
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

    await within(row).findByRole("alert");
    expect(await rowMenu(row)).toEqual([
      "Retry suspend",
      "—",
      ...AWAKE_AFTER_SUSPEND,
    ]);
    const retried = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(retried.promise);
    await chooseInRow(row, "Retry suspend");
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
    await within(row).findByRole("alert");
    expect((await rowMenu(row)).slice(0, 3)).toEqual([
      "Retry suspend",
      "Suspend anyway",
      "—",
    ]);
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
    await chooseInRow(row, "Suspend anyway");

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
    await waitForState(row, "Waiting for a machine");
    expect(statusLines(row)[1]).toBe("Starts when one is free");
    expect(await rowMenu(row)).toEqual(["Cancel"]);
    await chooseInRow(row, "Cancel");
    const setDrawn = (drawn: boolean): void =>
      act(() => useRowDrawingStore.setState({ drawn }));

    setDrawn(false);
    expect(within(row).queryByRole("button")).toBeNull();
    setDrawn(true);
    expect(statusLines(row)[0]).toBe("Cancelling…");
    expect(menuButton(row).getAttribute("aria-disabled")).not.toBe("true");
    await chooseInRow(row, "Cancel");
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      "sbx-build",
      operationId,
    );

    setDrawn(false);
    await act(async () => {
      cancellation.resolve(refusal(503, "provider_unavailable"));
      await cancellation.promise;
    });
    setDrawn(true);

    await within(row).findByRole("alert");
    expect(statusLines(row)).toEqual([
      "Couldn't cancel the wait",
      "Starts when one is free",
    ]);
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
    await waitForState(row, "Waiting for a machine");
    await chooseInRow(row, "Cancel");

    const { capacityWait: _capacityWait, ...activeWake } = main;
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [activeWake, other] },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitForState(row, "Starting…");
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
    await within(row).findByRole("alert");
    await chooseInRow(row, "Suspend anyway");
    expect(await screen.findByRole("dialog")).toBeTruthy();

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "suspended" }, other] },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitForState(row, "Suspended");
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
      await within(row).findByRole("alert");
      expect((await rowMenu(row)).slice(0, 2)).toEqual([
        `Retry ${testCase.verb}`,
        "—",
      ]);
    },
  );

  it.each(CASES)(
    "shows $verb pending with its menu held, leaves another sandbox alone, and settles on success",
    async (testCase) => {
      const { answer, binding, main, other } = setup(testCase, null);
      const row = await press(testCase);

      await within(row).findByRole("status");
      expect(statusLines(row)[0]).toBe(testCase.pending);
      expect(menuButton(row).getAttribute("aria-disabled")).toBe("true");
      const otherRow = screen.getByRole("region", { name: "other-box" });
      expect(within(otherRow).queryByRole("status")).toBeNull();
      expect(menuButton(otherRow).getAttribute("aria-disabled")).not.toBe(
        "true",
      );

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
        await waitFor(() =>
          expect(within(row).queryByRole("status")).toBeNull(),
        );
        await waitFor(() =>
          expect(menuButton(row).getAttribute("aria-disabled")).not.toBe(
            "true",
          ),
        );
        await waitFor(async () =>
          expect((await rowMenu(row))[0]).toBe(nextLabel),
        );
      }
    },
  );

  it.each(CASES)(
    "puts Retry $verb first after a typed refusal, tells its reason on the sandbox's page, and runs it again",
    async (testCase) => {
      const { answer, binding, client, main } = setup(testCase, null);
      const row = await press(testCase);
      await act(async () => {
        answer.resolve(refusal(409, "sandbox_busy"));
        await answer.promise;
      });
      await within(row).findByRole("alert");
      const reason =
        "It's in use (an agent turn or a running shell), so it stays awake.";
      const failed = [`Couldn't ${testCase.verb}`, testCase.reference];
      expect(statusLines(row)).toEqual(failed);
      // An identical list refresh must not erase the local outcome.
      await act(async () => {
        await client.invalidateQueries();
      });
      expect(statusLines(row)).toEqual(failed);
      expect(
        within(screen.getByRole("region", { name: "other-box" })).queryByRole(
          "alert",
        ),
      ).toBeNull();

      const lines = await rowMenu(row);
      expect(lines.slice(0, 2)).toEqual([`Retry ${testCase.verb}`, "—"]);
      expect(lines).not.toContain(testCase.label);
      const history = await failureOnPage(main, client);
      expect(history.textContent).toContain(
        `Couldn't ${testCase.verb} build-box`,
      );
      expect(history.textContent).toContain(reason);
      expect(history.textContent).not.toContain("sandbox_busy");
      expect(history.textContent).toContain(
        `Support reference: ${testCase.reference}`,
      );

      const retry = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValue(retry.promise);
      binding.auth.destroySandbox.mockReturnValue(retry.promise);
      await chooseInRow(row, `Retry ${testCase.verb}`);
      if (testCase.verb === "destroy") await confirmDestroy();
      await within(row).findByRole("status");
      expect(statusLines(row)[0]).toBe(testCase.pending);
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
            payerLost={false}
            frozenOffersAddCredits={false}
            now={Date.now()}
            settingsFailed={false}
          />
        </section>
        <div data-testid="sandbox-header-actions">
          <SandboxHeaderActions
            sandbox={sandbox}
            onDestroyed={null}
            renderActions={sandboxHeaderMenu(main.displayName, undefined)}
          />
          <SandboxHeaderNotices
            sandbox={sandbox}
            teamName={null}
            onDestroyed={null}
          />
        </div>
      </>,
      client,
    );
    const row = await screen.findByRole("region", {
      name: "Settings pod row",
    });
    await chooseInRow(row, "Destroy");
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
      await within(header).findByRole("button", { name: "Try again" }),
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
