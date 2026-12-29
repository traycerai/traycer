import {
  mocks,
  usageSummaryResponse,
  firstArgAt,
  renderDialog,
  FIRST_PAGE,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
  type SandboxUsageRequest,
  type SandboxUsageResponse,
} from "@/components/epic-canvas/panels/__tests__/epic-usage-dialog-harness";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  openSandboxUsageFromCard,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/** The one-sandbox read among the calls made. */
function byId(
  calls: readonly (readonly [SandboxUsageRequest])[],
): SandboxUsageRequest {
  const found = calls.find(([request]) => request.sandboxId !== null);
  if (found === undefined) throw new Error("no one-sandbox read");
  return found[0];
}

/** Answers the list at once and holds the one-sandbox read. */
function detailHeldBy(held: Promise<SandboxUsageResponse>) {
  return (
    request: SandboxUsageRequest,
  ): SandboxUsageResponse | Promise<SandboxUsageResponse> =>
    request.page === null
      ? held
      : sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [],
        });
}

/** One dollar amount each: `sandbox-7`, named "Box 7", was charged $7. */
const CHARGED_TWELVE = [3, 11, 7, 1, 12, 5, 9, 2, 10, 4, 8, 6];
const CHARGED_TWELVE_LARGEST_FIRST = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

function usage(dollars: number): SandboxUsageResponse["sandboxes"][number] {
  return {
    sandboxId: `sandbox-${String(dollars)}`,
    settledAmountMc: dollars * 1000,
    awakeMinutes: 1,
    suspendedMinutes: 0,
    label: null,
    lifetimeAwakeMinutes: 1,
    days: [],
  };
}

function listCharged(dollars: readonly number[]): void {
  mocks.sandboxRows = dollars.map((amount) =>
    sandboxSummaryFixture({
      id: `sandbox-${String(amount)}`,
      hostId: `host-${String(amount)}`,
      displayName: `Box ${String(amount)}`,
    }),
  );
  mocks.taskHosts = dollars.map((amount) => `host-${String(amount)}`);
}

/** A host charged those amounts, paging and reading by id as the server does. */
function answerFrom(dollars: readonly number[]) {
  return (request: SandboxUsageRequest): SandboxUsageResponse =>
    sandboxUsageAnswer(request, {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: dollars.map(usage),
    });
}

function namesFor(dollars: readonly number[]): string[] {
  return dollars.map((amount) => `Box ${String(amount)}`);
}

function listedNames(): string[] {
  return within(screen.getByTestId("task-sandbox-usage"))
    .getAllByRole("button", { name: /^Box / })
    .map((button) => button.textContent);
}

/** The names of the listed rows that open. */
function listedButtons(): (string | null)[] {
  return within(screen.getByTestId("task-sandbox-usage"))
    .getAllByRole("button")
    .map((button) => button.textContent);
}

/** Every listed row's name, whether or not it opens. */
function rowNames(): (string | null)[] {
  return within(screen.getByTestId("task-sandbox-usage"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0].textContent);
}

describe("<EpicUsageDialog /> sandbox usage", () => {
  it("does not dispatch model usage for card-selected detail until All usage", async () => {
    const user = userEvent.setup();
    act(() => openSandboxUsageFromCard("epic-1", "sandbox-a", "Alpha"));
    mocks.selectedSandboxId =
      useSandboxUsageNavigation.getState().request?.sandboxId ?? null;
    const modelHandler = vi.fn(usageSummaryResponse);
    const { queryClient, rerender } = renderDialog(modelHandler, undefined);
    mocks.overviewAction.mockImplementation(() => {
      mocks.selectedSandboxId = null;
      rerender();
    });
    await screen.findByTestId("selected-sandbox-lifetime");
    await waitFor(() => {
      const observed = queryClient.getQueryCache().findAll({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.summary",
          ) && query.getObserversCount() > 0,
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]?.isActive()).toBe(false);
    });
    expect(modelHandler).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "All usage" }));
    expect(mocks.overviewAction).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(modelHandler).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("usage-cost-figure")).toBeDefined();
  });

  it("shows sandbox reporting loading while an initial authorized report is pending", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(() => pending.promise);
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(
      within(screen.getByTestId("task-sandbox-usage")).queryByRole("table"),
    ).toBeNull();
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [],
        }),
      );
      await pending.promise;
    });
  });

  it("passes report loading to selected detail until the authorized response arrives", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    mocks.selectedSandboxId = "sandbox-a";
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(detailHeldBy(pending.promise));
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
      "Loading…",
    );
    expect(screen.getByTestId("selected-sandbox-daily").textContent).toBe(
      "Loading…",
    );
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(byId(handler.mock.calls), {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [
            {
              sandboxId: "sandbox-a",
              settledAmountMc: 1250,
              awakeMinutes: 35,
              suspendedMinutes: 8,
              label: null,
              lifetimeAwakeMinutes: 900,
              days: [],
            },
          ],
        }),
      );
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
        "900 min",
      ),
    );
  });

  it("keeps a verified sandbox row and its focus while its report refreshes", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const row = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [row],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    const button = await screen.findByRole("button", { name: "Alpha" });
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    let refresh: Promise<void> | undefined;
    act(() => {
      refresh = queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.sandboxSummary",
          ),
      });
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Sandboxes · Loading…" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Alpha" })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.queryByText("$1.25")).toBeNull();
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [row],
        }),
      );
      await refresh;
    });
    expect(document.activeElement).toBe(button);
  });

  it("keeps the largest-first row order while its report refreshes", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-b",
        hostId: "host-b",
        displayName: "Beta",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-b"];
    const alpha = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const beta = {
      sandboxId: "sandbox-b",
      settledAmountMc: 2000,
      awakeMinutes: 10,
      suspendedMinutes: 1,
      label: null,
      lifetimeAwakeMinutes: 200,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [beta, alpha],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await screen.findByRole("heading", { name: "Sandboxes · $3.25" });
    const alphaRow = screen
      .getByRole("button", { name: "Alpha" })
      .closest("tr");
    const betaRow = screen.getByRole("button", { name: "Beta" }).closest("tr");
    if (
      alphaRow === null ||
      betaRow === null ||
      alphaRow.parentElement === null ||
      alphaRow.parentElement !== betaRow.parentElement
    )
      throw new Error("sandbox rows do not share a table body");
    const rows = alphaRow.parentElement;
    const before = Array.from(rows.children);
    expect(before).toEqual([betaRow, alphaRow]);
    let refresh: Promise<void> | undefined;
    act(() => {
      refresh = queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.sandboxSummary",
          ),
      });
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Alpha" }).closest("tr")).toBe(
      alphaRow,
    );
    expect(screen.getByRole("button", { name: "Beta" }).closest("tr")).toBe(
      betaRow,
    );
    expect(Array.from(rows.children)).toEqual(before);
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [beta, alpha],
        }),
      );
      await refresh;
    });
    expect(screen.getByRole("button", { name: "Alpha" }).closest("tr")).toBe(
      alphaRow,
    );
    expect(screen.getByRole("button", { name: "Beta" }).closest("tr")).toBe(
      betaRow,
    );
  });

  it("moves focus to the row of the sandbox left through All usage", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-b",
        hostId: "host-b",
        displayName: "Beta",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-b"];
    mocks.selectedSandboxId = "sandbox-b";
    const { rerender } = renderDialog(
      usageSummaryResponse,
      (request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: ["sandbox-a", "sandbox-b"].map((sandboxId) => ({
            sandboxId,
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          })),
        }),
    );
    mocks.overviewAction.mockImplementation(() => {
      mocks.selectedSandboxId = null;
      rerender();
    });
    await waitFor(() =>
      expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
        "900 min",
      ),
    );
    await user.click(screen.getByRole("button", { name: "All usage" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Beta" }),
    );
  });

  it("keeps the list expanded after a sandbox's detail closes, with focus on its row", async () => {
    const user = userEvent.setup();
    listCharged(CHARGED_TWELVE);
    const handler = vi.fn(answerFrom(CHARGED_TWELVE));
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    mocks.overviewAction.mockImplementation(() => {
      mocks.selectedSandboxId = null;
      rerender();
    });
    await screen.findByRole("heading", { name: "Sandboxes · $78.00" });
    expect(screen.queryByRole("button", { name: "Box 1" })).toBeNull();
    await user.click(screen.getByTestId("sandbox-usage-show-more"));
    await user.click(screen.getByRole("button", { name: "Box 1" }));
    mocks.selectedSandboxId =
      useSandboxUsageNavigation.getState().request?.sandboxId ?? null;
    expect(mocks.selectedSandboxId).toBe("sandbox-1");
    rerender();
    await screen.findByTestId("selected-sandbox-lifetime");
    await user.click(screen.getByRole("button", { name: "All usage" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Box 1" }),
    );
    expect(screen.queryByTestId("sandbox-usage-show-more")).toBeNull();
    // The two pages, then the sandbox by id: the list is not read again.
    expect(handler.mock.calls.map(([request]) => request.sandboxId)).toEqual([
      null,
      null,
      "sandbox-1",
    ]);
  });

  it("defaults to the last 7 days", async () => {
    const handler = vi.fn(
      (_request: UsageSummaryRequest): UsageSummaryResponse =>
        usageSummaryResponse(),
    );
    renderDialog(handler, undefined);
    await screen.findByTestId("usage-cost-figure");

    expect(handler.mock.calls.at(0)?.at(0)).toMatchObject({
      windowDays: 7,
      window: undefined,
      epicId: "epic-1",
      owner: null,
    });
    expect(
      screen.getByTestId("usage-window-7").getAttribute("data-state"),
    ).toBe("active");
  });

  it("shows sandbox-only task usage and changes its selected window", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    const sandboxHandler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: request.windowDays === 7 ? 1250 : 4500,
            awakeMinutes: request.windowDays === 7 ? 35 : 70,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    renderDialog(() => {
      const base = usageSummaryResponse();
      return {
        ...base,
        summary: {
          ...base.summary,
          totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
          buckets: [],
          chatBuckets: [],
        },
      };
    }, sandboxHandler);

    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(
      within(empty).getByText("No model usage in the last 7 days"),
    ).toBeDefined();
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(sandboxHandler.mock.calls[0]?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 7,
    });
    await user.click(screen.getByTestId("usage-window-30"));
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $4.50" }),
    ).toBeDefined();
    expect(sandboxHandler.mock.calls.at(-1)?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 30,
    });
    expect(screen.getByText("1h 10m")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-1",
      sandboxId: "sandbox-a",
      name: "Alpha",
      origin: "task",
      viewerId: "user-fixture-1",
    });
  });

  it.each(["complete", "partial"] as const)(
    "lists a sandbox none of the task's chats run on under the answer's total, with %s coverage",
    async (coverage) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
        sandboxSummaryFixture({
          id: "sandbox-old",
          hostId: "host-old",
          displayName: "Former sandbox",
        }),
        sandboxSummaryFixture({
          id: "sandbox-new",
          hostId: "host-new",
          displayName: "Created box",
          createdByTaskId: "epic-1",
        }),
      ];
      mocks.taskHosts = ["host-a"];
      renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage,
          sandboxes: [
            {
              sandboxId: "sandbox-a",
              settledAmountMc: 1250,
              awakeMinutes: 35,
              suspendedMinutes: 8,
              label: null,
              lifetimeAwakeMinutes: 900,
              days: [],
            },
            {
              sandboxId: "sandbox-old",
              settledAmountMc: 5000,
              awakeMinutes: 50,
              suspendedMinutes: 3,
              label: null,
              lifetimeAwakeMinutes: 700,
              days: [],
            },
            {
              sandboxId: "sandbox-new",
              settledAmountMc: 1000,
              awakeMinutes: 5,
              suspendedMinutes: 0,
              label: null,
              lifetimeAwakeMinutes: 5,
              days: [],
            },
          ],
        }),
      );
      const heading = await screen.findByRole("heading", {
        name: "Sandboxes · $7.25",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      expect(screen.getByRole("button", { name: "Alpha" })).toBeDefined();
      if (coverage === "partial")
        expect(
          within(summary).getByText("Sandbox charges are still catching up."),
        ).toBeDefined();
      expect(screen.getByRole("button", { name: "Created box" })).toBeDefined();
      expect(within(summary).getByText("Former sandbox")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Former sandbox" }),
      ).toBeNull();
      expect(within(summary).getByText("$5.00")).toBeDefined();
    },
  );

  it("hides cached charges when a pinned host loses its RPC endpoint and waits for a fresh recovery report", async () => {
    const listeners = new Set<() => void>();
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => {
          if (hostId !== mockLocalHostEntry.hostId) return null;
          return mocks.endpointAvailable
            ? mockLocalHostEntry
            : { ...mockLocalHostEntry, websocketUrl: null };
        },
        onDirectoryChanged: (listener) => {
          listeners.add(listener);
          return {
            dispose: () => {
              listeners.delete(listener);
            },
          };
        },
      },
      leases: null,
    });
    onTestFinished(() => resetHostConnectionRegistryForTest());
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const row = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [row],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const { client } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    act(() => {
      mocks.endpointAvailable = false;
      for (const listener of listeners) listener();
    });
    expect(client.getActiveHostId()).toBe(mockLocalHostEntry.hostId);
    expect(client.getActiveHost()?.websocketUrl).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.getByRole("heading", { name: "Sandboxes" })).toBeDefined();
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    act(() => {
      mocks.endpointAvailable = true;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [{ ...row, settledAmountMc: 2500 }],
        }),
      );
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
  });

  it("keeps the rows, without their old figures, while a changed membership awaits its replacement", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Former sandbox",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-old"];
    const active = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const former = {
      sandboxId: "sandbox-old",
      settledAmountMc: 5000,
      awakeMinutes: 50,
      suspendedMinutes: 3,
      label: null,
      lifetimeAwakeMinutes: 700,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [active, former],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $6.25" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-a"];
    act(() => rerender());
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.getByText("Former sandbox")).toBeDefined();
    expect(screen.queryByText("$5.00")).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $6.25" }),
    ).toBeNull();
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [active],
        }),
      );
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
  });

  it.each([
    {
      change: "is renamed",
      apply: () => {
        mocks.sandboxRows = mocks.sandboxRows.map((row) =>
          row.id === "sandbox-b" ? { ...row, displayName: "Renamed" } : row,
        );
      },
      shown: "Renamed",
      opens: true,
    },
    {
      change: "leaves the list",
      apply: () => {
        mocks.sandboxRows = mocks.sandboxRows.filter(
          (row) => row.id !== "sandbox-b",
        );
      },
      shown: "Beta at report",
      opens: false,
    },
    {
      change: "is destroyed",
      apply: () => {
        mocks.sandboxRows = mocks.sandboxRows.map((row) =>
          row.id === "sandbox-b" ? { ...row, state: "destroyed" } : row,
        );
      },
      shown: "Beta at report",
      opens: false,
    },
    {
      change: "ends on its computer",
      apply: () => {
        mocks.endedTaskHosts = ["host-b"];
      },
      shown: "Beta",
      opens: false,
    },
    {
      change: "leaves the task's computers",
      apply: () => {
        mocks.taskHosts = ["host-a"];
      },
      shown: "Beta",
      opens: false,
    },
  ])(
    "keeps the row order during a held reload when a sandbox $change",
    async ({ apply, shown, opens }) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
        sandboxSummaryFixture({
          id: "sandbox-b",
          hostId: "host-b",
          displayName: "Beta",
        }),
      ];
      mocks.taskHosts = ["host-a", "host-b"];
      const report = {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete" as const,
        sandboxes: [
          { ...usage(2), sandboxId: "sandbox-a" },
          { ...usage(1), sandboxId: "sandbox-b", label: "Beta at report" },
        ],
      };
      const pending = Promise.withResolvers<SandboxUsageResponse>();
      const handler = vi
        .fn()
        .mockImplementationOnce((request: SandboxUsageRequest) =>
          sandboxUsageAnswer(request, report),
        )
        .mockReturnValue(pending.promise);
      const { queryClient, rerender } = renderDialog(
        usageSummaryResponse,
        handler,
      );
      await screen.findByRole("button", { name: "Beta" });

      act(() => {
        void queryClient.invalidateQueries();
      });
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
      apply();
      act(() => rerender());

      expect(screen.getByText("Loading sandbox usage…")).toBeDefined();
      expect(rowNames()).toEqual(["Alpha", shown]);
      expect(listedButtons()).toEqual(opens ? ["Alpha", shown] : ["Alpha"]);
    },
  );

  it("revalidates a prior A report after membership changes A to B to A", async () => {
    mocks.queryStaleTime = 60_000;
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-b",
        hostId: "host-b",
        displayName: "Beta",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const rowA = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const rowB = {
      sandboxId: "sandbox-b",
      settledAmountMc: 2000,
      awakeMinutes: 10,
      suspendedMinutes: 1,
      label: null,
      lifetimeAwakeMinutes: 200,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [rowA],
        }),
      )
      .mockImplementationOnce((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [rowB],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-b"];
    act(() => rerender());
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.00" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-a"];
    act(() => rerender());
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(3));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [{ ...rowA, settledAmountMc: 3000 }],
        }),
      );
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $3.00" }),
    ).toBeDefined();
  });

  it("lists the sandboxes a task with no computers created, a destroyed one as plain text", async () => {
    mocks.taskHosts = [];
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-live",
        hostId: "host-live",
        displayName: "Live box",
        createdByTaskId: "epic-1",
      }),
    ];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          { ...usage(3), sandboxId: "destroyed", label: "Old box" },
          { ...usage(2), sandboxId: "destroyed-unnamed", label: null },
          { ...usage(1), sandboxId: "sandbox-live", label: "Earlier name" },
        ],
      }),
    );
    await screen.findByRole("heading", { name: "Sandboxes · $6.00" });
    const section = screen.getByTestId("task-sandbox-usage");
    expect(
      within(section)
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[0].textContent),
    ).toEqual(["Old box", "Sandbox", "Live box"]);
    expect(
      within(section)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Live box"]);
  });

  it("includes an attached ended sandbox's charges alongside an active sandbox without offering ended navigation", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Ended sandbox",
      }),
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-old", "host-a"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-old",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2000,
            awakeMinutes: 50,
            suspendedMinutes: 3,
            label: null,
            lifetimeAwakeMinutes: 700,
            days: [],
          },
        ],
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $3.25" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Ended sandbox" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      sandboxId: "sandbox-a",
      origin: "task",
    });
  });

  it("keeps an authorized ended-host charge when the destroyed sandbox is absent from the account list", async () => {
    mocks.sandboxRows = [];
    mocks.taskHosts = ["host-old"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "destroyed-omitted",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(within(summary).getByText("$1.25")).toBeDefined();
    expect(within(summary).queryAllByRole("button")).toHaveLength(0);
  });

  it("includes attached ended-only charges without offering navigation", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Ended sandbox",
      }),
    ];
    mocks.taskHosts = ["host-old"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-old",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Ended sandbox" })).toBeNull();
  });

  it.each(["denied", "unknown"] as const)(
    "withholds attached charges when task membership is %s",
    async (scope) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-old",
          hostId: "host-old",
          displayName: "Ended sandbox",
        }),
      ];
      mocks.taskHosts = ["host-old"];
      mocks.endedTaskHosts = ["host-old"];
      mocks.taskHostsDenied = scope === "denied";
      mocks.taskHostsResolved = scope !== "unknown";
      renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [
            {
              sandboxId: "sandbox-old",
              settledAmountMc: 1250,
              awakeMinutes: 35,
              suspendedMinutes: 8,
              label: null,
              lifetimeAwakeMinutes: 900,
              days: [],
            },
          ],
        }),
      );
      await screen.findByTestId("usage-cost-figure");
      expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
      expect(screen.queryByText("$1.25")).toBeNull();
    },
  );

  it("shows only the heading and status for a listed sandbox when reporting is down", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByText("Sandbox usage unavailable.");
    const section = screen.getByTestId("task-sandbox-usage");
    expect(
      within(section).getByRole("heading", { name: "Sandboxes" }),
    ).toBeDefined();
    expect(within(section).queryByRole("table")).toBeNull();
  });

  it.each([
    { label: "no sandbox", listed: [] },
    { label: "uncharged sandboxes only", listed: ["sandbox-0", "sandbox-1"] },
  ])("draws no sandbox section for a task with $label", async ({ listed }) => {
    mocks.sandboxRows = listed.map((id) =>
      sandboxSummaryFixture({ id, hostId: `host-${id}`, displayName: id }),
    );
    mocks.taskHosts = listed.map((id) => `host-${id}`);
    const handler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [],
      }),
    );
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
    expect(screen.queryByText("No sandbox usage in this period.")).toBeNull();
  });

  it("reads a first page of ten and heads the list with the total over every page", async () => {
    listCharged(CHARGED_TWELVE);
    const handler = vi.fn(answerFrom(CHARGED_TWELVE));
    renderDialog(usageSummaryResponse, handler);
    await screen.findByRole("heading", { name: "Sandboxes · $78.00" });
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      page: { limit: 10, cursor: null },
      sandboxId: null,
    });
    // The ten rows add up to $75.00.
    expect(listedNames()).toEqual(namesFor([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]));
  });

  it("appends the next page on Show more, under the newest total, until no page follows", async () => {
    const user = userEvent.setup();
    listCharged(CHARGED_TWELVE);
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const answer = answerFrom(CHARGED_TWELVE);
    const handler = vi.fn(
      (
        request: SandboxUsageRequest,
      ): SandboxUsageResponse | Promise<SandboxUsageResponse> =>
        request.page?.cursor === null ? answer(request) : pending.promise,
    );
    renderDialog(usageSummaryResponse, handler);
    await screen.findByRole("heading", { name: "Sandboxes · $78.00" });
    const first = listedNames();
    const more = screen.getByTestId("sandbox-usage-show-more");
    await user.click(more);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    const second = firstArgAt(handler.mock.calls, 1);
    expect(second.page).toEqual({
      limit: 10,
      cursor: answer(firstArgAt(handler.mock.calls, 0)).nextCursor,
      sortBy: "charge",
    });
    expect(more.hasAttribute("disabled")).toBe(true);
    expect(listedNames()).toEqual(first);
    expect(
      screen.getByRole("heading", { name: "Sandboxes · $78.00" }),
    ).toBeDefined();
    await act(async () => {
      pending.resolve({
        ...answer(second),
        totals: { settledAmountMc: 90_000, sandboxCount: 12, days: [] },
      });
      await pending.promise;
    });
    await screen.findByRole("heading", { name: "Sandboxes · $90.00" });
    expect(listedNames()).toEqual(namesFor(CHARGED_TWELVE_LARGEST_FIRST));
    expect(screen.queryByTestId("sandbox-usage-show-more")).toBeNull();
  });

  it("lists every sandbox the server pages, on the task's computers or not", async () => {
    const user = userEvent.setup();
    const charged = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    listCharged(charged);
    mocks.taskHosts = ["host-1"];
    renderDialog(usageSummaryResponse, answerFrom(charged));
    await screen.findByRole("heading", { name: "Sandboxes · $66.00" });
    expect(rowNames()).toEqual(namesFor(charged.slice(0, 10)));
    await user.click(screen.getByTestId("sandbox-usage-show-more"));
    await screen.findByRole("button", { name: "Box 1" });
    expect(rowNames()).toEqual(namesFor(charged));
    expect(listedNames()).toEqual(["Box 1"]);
    expect(screen.queryByTestId("sandbox-usage-show-more")).toBeNull();
  });

  it("lists a sandbox on two pages once, with its newest amount in its newest place", async () => {
    const user = userEvent.setup();
    listCharged([30, 20, 18]);
    const handler = vi.fn(
      (request: SandboxUsageRequest): SandboxUsageResponse => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        totals: { settledAmountMc: 63_000, sandboxCount: 3, days: [] },
        sortedBy: "charge",
        ...(request.page?.cursor === null
          ? { nextCursor: "after-20", sandboxes: [usage(30), usage(20)] }
          : {
              nextCursor: null,
              sandboxes: [usage(18), { ...usage(20), settledAmountMc: 15_000 }],
            }),
      }),
    );
    renderDialog(usageSummaryResponse, handler);
    await user.click(await screen.findByTestId("sandbox-usage-show-more"));
    await screen.findByRole("button", { name: "Box 18" });
    expect(listedNames()).toEqual(namesFor([30, 18, 20]));
    const moved = screen.getByRole("row", { name: /Box 20/ });
    expect(within(moved).getByText("$15.00")).toBeDefined();
    expect(screen.queryByText("$20.00")).toBeNull();
  });

  it.each(["fails", "is unavailable"] as const)(
    "keeps the pages read when the next one %s, and reads it on a second press",
    async (outcome) => {
      const user = userEvent.setup();
      listCharged(CHARGED_TWELVE);
      const answer = answerFrom(CHARGED_TWELVE);
      let laterReads = 0;
      const handler = vi.fn(
        (
          request: SandboxUsageRequest,
        ): SandboxUsageResponse | Promise<SandboxUsageResponse> => {
          if (request.page?.cursor === null) return answer(request);
          laterReads += 1;
          if (laterReads > 1) return answer(request);
          if (outcome === "is unavailable")
            return sandboxUsageAnswer(request, {
              window: { fromAtMs: 0, toAtMs: 1 },
              coverage: "unavailable",
              sandboxes: [],
            });
          return Promise.reject(
            new HostRpcError({
              code: "RPC_ERROR",
              message: "Unreachable",
              requestId: "sandbox-page",
              method: "host.usage.sandboxSummary",
              fatalDetails: null,
            }),
          );
        },
      );
      renderDialog(usageSummaryResponse, handler);
      await screen.findByRole("heading", { name: "Sandboxes · $78.00" });
      const first = listedNames();
      const more = screen.getByTestId("sandbox-usage-show-more");
      await user.click(more);
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't load more sandboxes.",
      );
      expect(listedNames()).toEqual(first);
      expect(
        screen.getByRole("heading", { name: "Sandboxes · $78.00" }),
      ).toBeDefined();
      expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
      await user.click(more);
      await screen.findByRole("button", { name: "Box 1" });
      expect(listedNames()).toEqual(namesFor(CHARGED_TWELVE_LARGEST_FIRST));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("reloads every page read, the second from the new first page's cursor", async () => {
    const user = userEvent.setup();
    listCharged(CHARGED_TWELVE);
    const answer = answerFrom(CHARGED_TWELVE);
    let generation = "old";
    const handler = vi.fn(
      (request: SandboxUsageRequest): SandboxUsageResponse => {
        if (request.page?.cursor === null)
          return { ...answer(request), nextCursor: `${generation}-cursor` };
        return { ...answer(request), nextCursor: null };
      },
    );
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await user.click(await screen.findByTestId("sandbox-usage-show-more"));
    await waitFor(() =>
      expect(screen.queryByTestId("sandbox-usage-show-more")).toBeNull(),
    );
    generation = "new";
    await act(() => queryClient.invalidateQueries());
    expect(handler.mock.calls.map(([request]) => request.page?.cursor)).toEqual(
      [null, "old-cursor", null, "new-cursor"],
    );
  });

  it("keeps a row the sandbox list lacks through a reload, a joining host and a leaving one", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-old"];
    const report = {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete" as const,
      sandboxes: [
        { ...usage(2), sandboxId: "sandbox-a" },
        { ...usage(1), sandboxId: "destroyed" },
      ],
    };
    let held = Promise.withResolvers<SandboxUsageResponse>();
    let reads = 0;
    const handler = vi.fn(
      (
        request: SandboxUsageRequest,
      ): SandboxUsageResponse | Promise<SandboxUsageResponse> => {
        reads += 1;
        return reads === 1 ? sandboxUsageAnswer(request, report) : held.promise;
      },
    );
    const answerHeld = async () => {
      await act(async () => {
        held.resolve(
          sandboxUsageAnswer(firstArgAt(handler.mock.calls, -1), report),
        );
        await held.promise;
      });
      held = Promise.withResolvers<SandboxUsageResponse>();
    };
    const { queryClient, rerender } = renderDialog(
      usageSummaryResponse,
      handler,
    );
    await screen.findByRole("heading", { name: "Sandboxes · $3.00" });
    const destroyed = screen.getByText("$1.00").closest("tr");
    const listed = screen.getByRole("button", { name: "Alpha" }).closest("tr");

    act(() => {
      void queryClient.invalidateQueries();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Loading sandbox usage…")).toBeDefined();
    expect(destroyed?.isConnected).toBe(true);
    await answerHeld();

    mocks.taskHosts = ["host-a", "host-old", "host-new"];
    act(() => rerender());
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Loading sandbox usage…")).toBeDefined();
    expect(destroyed?.isConnected).toBe(true);
    await answerHeld();

    mocks.taskHosts = ["host-a", "host-new"];
    act(() => rerender());
    expect(destroyed?.isConnected).toBe(true);
    expect(listed?.isConnected).toBe(true);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(4));
    await answerHeld();
    expect(destroyed?.isConnected).toBe(true);
  });

  it("draws the sandbox it opens on from its own read, and lists the page read beside it on All usage", async () => {
    const user = userEvent.setup();
    listCharged(CHARGED_TWELVE);
    mocks.selectedSandboxId = "sandbox-7";
    const answer = answerFrom(CHARGED_TWELVE);
    const handler = vi.fn((request: SandboxUsageRequest) =>
      request.page === null
        ? sandboxUsageAnswer(request, {
            window: { fromAtMs: 0, toAtMs: 1 },
            coverage: "complete",
            sandboxes: [{ ...usage(7), lifetimeAwakeMinutes: 42 }],
          })
        : answer(request),
    );
    const { queryClient, rerender } = renderDialog(
      usageSummaryResponse,
      handler,
    );
    mocks.overviewAction.mockImplementation(() => {
      mocks.selectedSandboxId = null;
      rerender();
    });
    await waitFor(() =>
      expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
        "42 min",
      ),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    // Both reads go out together: the order between them carries nothing.
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map(([request]) => request)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          page: { limit: 10, cursor: null, sortBy: "charge" },
          sandboxId: null,
        }),
        expect.objectContaining({ page: null, sandboxId: "sandbox-7" }),
      ]),
    );
    await user.click(screen.getByRole("button", { name: "All usage" }));
    expect(
      screen.getByRole("heading", { name: "Sandboxes · $78.00" }),
    ).toBeDefined();
    expect(listedNames()).toEqual(namesFor([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("keeps a charged sandbox out of the model figure and lists it below", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    const figure = await screen.findByTestId("usage-cost-figure");
    expect(screen.getByText("Models")).toBeDefined();
    expect(within(figure).getByText(/\$2\.50/)).toBeDefined();
    expect(screen.queryByText(/\$3\.75/)).toBeNull();
    const section = screen.getByTestId("task-sandbox-usage");
    expect(
      within(section).getByText(
        "A sandbox shared with other tasks shows its full charge.",
      ),
    ).toBeDefined();
    expect(figure.compareDocumentPosition(section)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it.each(["unresolved", "denied"] as const)(
    "does not dispatch the sandbox report while task membership is %s, then dispatches when resolved",
    async (state) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
      ];
      mocks.taskHosts = ["host-a"];
      mocks.taskHostsResolved = state !== "unresolved";
      mocks.taskHostsDenied = state === "denied";
      const handler = vi.fn((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [
            {
              sandboxId: "sandbox-a",
              settledAmountMc: 1250,
              awakeMinutes: 1,
              suspendedMinutes: 0,
              label: null,
              lifetimeAwakeMinutes: 1,
              days: [],
            },
          ],
        }),
      );
      const { queryClient, rerender } = renderDialog(
        usageSummaryResponse,
        handler,
      );
      await screen.findByTestId("usage-cost-figure");
      await waitFor(() => {
        const observed = queryClient.getQueryCache().findAll({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "host.usage.sandboxSummary",
            ) && query.getObserversCount() > 0,
        });
        expect(observed).toHaveLength(1);
        expect(observed[0]?.isActive()).toBe(false);
      });
      expect(handler).not.toHaveBeenCalled();
      expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
      mocks.taskHostsResolved = true;
      mocks.taskHostsDenied = false;
      act(() => rerender());
      expect(
        await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
      ).toBeDefined();
      expect(handler).toHaveBeenCalledTimes(1);
    },
  );

  it("does not offer task navigation to a bot-style caller", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    await screen.findByText("Alpha");
    expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("offers no way back from selected detail without an overview callback", async () => {
    mocks.taskNavigation = false;
    mocks.selectedSandboxId = "sandbox-a";
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("selected-sandbox-lifetime");
    expect(screen.queryByRole("button", { name: "All usage" })).toBeNull();
  });

  it.each([
    { scope: "report-only", taskNavigation: false, expectedStaleTime: 60_000 },
    { scope: "task", taskNavigation: true, expectedStaleTime: 0 },
  ])(
    "uses the expected query stale time for $scope usage",
    async ({ taskNavigation, expectedStaleTime }) => {
      mocks.queryStaleTime = 60_000;
      mocks.taskNavigation = taskNavigation;
      const handler = vi.fn((request: SandboxUsageRequest) =>
        sandboxUsageAnswer(request, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "complete",
          sandboxes: [],
        }),
      );
      const { queryClient } = renderDialog(usageSummaryResponse, handler);
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
      const query = queryClient
        .getQueryCache()
        .findAll({
          predicate: (entry) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              entry.queryKey,
              "host.usage.sandboxSummary",
            ),
        })
        .at(0);
      if (query === undefined) throw new Error("missing sandbox usage query");
      expect(query.options).toHaveProperty("staleTime", expectedStaleTime);
    },
  );

  it("shows the partial sandbox total and catching-up message to a report-only bot caller", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderDialog(usageSummaryResponse, (request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "partial",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 10,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 10,
            days: [],
          },
        ],
      }),
    );
    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
  });

  it("draws no sandbox section for a report-only task until its charges arrive", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [];
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(() => pending.promise);
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();

    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(FIRST_PAGE, {
          window: { fromAtMs: 0, toAtMs: 1 },
          coverage: "partial",
          sandboxes: [
            {
              sandboxId: "destroyed-sandbox",
              settledAmountMc: 1250,
              awakeMinutes: 35,
              suspendedMinutes: 8,
              label: null,
              lifetimeAwakeMinutes: 900,
              days: [],
            },
          ],
        }),
      );
      await pending.promise;
    });

    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
  });

  it("withholds a report-only task charge when its endpoint becomes unavailable", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [];
    mocks.sandboxListError = false;
    mocks.sandboxListFetching = false;
    mocks.sandboxListStale = false;
    const handler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "destroyed-sandbox",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });

    mocks.endpointAvailable = false;
    act(() => rerender());

    await waitFor(() =>
      expect(screen.queryByTestId("task-sandbox-usage")).toBeNull(),
    );
  });

  it("draws no sandbox section when reporting fails and the task lists no sandbox", async () => {
    mocks.taskHosts = [];
    mocks.sandboxRows = [];
    const { queryClient } = renderDialog(usageSummaryResponse, () =>
      Promise.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );

    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
  });

  it("does not pass lifetime minutes from an unavailable report into selected detail", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "unavailable",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalled());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
      "Unavailable",
    );
    expect(screen.getByTestId("selected-sandbox-daily").textContent).toBe(
      "null",
    );
  });

  it("passes the selected sandbox daily report for the current window", async () => {
    const user = userEvent.setup();
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: request.windowDays === 7 ? 100 : 200 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1000,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 10,
            days: [
              {
                date: request.windowDays === 7 ? "2026-12-09" : "2026-12-01",
                settledAmountMc: request.windowDays === 7 ? -250 : 12345,
              },
            ],
          },
          {
            sandboxId: "sandbox-other",
            settledAmountMc: 5000,
            awakeMinutes: 2,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 20,
            days: [{ date: "2026-12-10", settledAmountMc: 5000 }],
          },
        ],
      }),
    );
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "complete",
        days: [{ date: "2026-12-09", settledAmountMc: -250 }],
        windowDays: 7,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 100,
      }),
    );
    await user.click(screen.getByTestId("usage-window-30"));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "complete",
        days: [{ date: "2026-12-01", settledAmountMc: 12345 }],
        windowDays: 30,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 200,
      }),
    );
    expect(handler.mock.calls.at(-1)?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 30,
    });
  });

  it("passes the report request timezone even if the renderer timezone changes while it is pending", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    mocks.timezone = "America/Los_Angeles";
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(detailHeldBy(pending.promise));
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(byId(handler.mock.calls)).toMatchObject({
      timezone: "America/Los_Angeles",
    });
    mocks.timezone = "Asia/Kolkata";
    act(() => rerender());
    await act(async () => {
      pending.resolve(
        sandboxUsageAnswer(byId(handler.mock.calls), {
          window: { fromAtMs: 0, toAtMs: 100 },
          coverage: "complete",
          sandboxes: [
            {
              sandboxId: "sandbox-a",
              settledAmountMc: 1250,
              awakeMinutes: 1,
              suspendedMinutes: 0,
              label: null,
              lifetimeAwakeMinutes: 10,
              days: [{ date: "2026-12-01", settledAmountMc: 1250 }],
            },
          ],
        }),
      );
      await pending.promise;
    });
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toMatchObject({
        timezone: "America/Los_Angeles",
        days: [{ date: "2026-12-01", settledAmountMc: 1250 }],
      }),
    );
  });

  it("passes partial reporting as partial rather than a complete daily chart", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn((request: SandboxUsageRequest) =>
      sandboxUsageAnswer(request, {
        window: { fromAtMs: 0, toAtMs: 200 },
        coverage: "partial",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: null,
            awakeMinutes: null,
            suspendedMinutes: null,
            label: null,
            lifetimeAwakeMinutes: null,
            days: [{ date: "2026-12-01", settledAmountMc: 500 }],
          },
        ],
      }),
    );
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "partial",
        days: [{ date: "2026-12-01", settledAmountMc: 500 }],
        windowDays: 7,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 200,
      }),
    );
  });
});
