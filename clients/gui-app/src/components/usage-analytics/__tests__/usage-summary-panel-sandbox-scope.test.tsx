import { act, screen, waitFor, within } from "@testing-library/react";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  PERSONAL_ID,
  TEAM_ID,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  type SandboxResponse,
  destroyedSandboxReport,
  fixture,
  resetSandboxPanelFixture,
  cleanUpSandboxPanel,
  renderPanel,
  openPane,
  renderSandboxes,
  chargesTotal,
  findChargesTotal,
  chargesSection,
  SELECT_PROMPT,
} from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { UNPAGED_SANDBOX_ANSWER } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import userEvent from "@testing-library/user-event";

const retryMocks = vi.hoisted(() => ({
  redial: vi.fn<(hostId: string) => void>(),
}));
vi.mock("@/lib/host/session-connectivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/session-connectivity")>()),
  redialHostForRetry: retryMocks.redial,
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: fixture.accountSandboxRows },
    isSuccess: !fixture.accountSandboxListError,
    isError: fixture.accountSandboxListError,
  }),
}));

const EMPTY_REPORT_CASES: {
  readonly label: string;
  readonly report: SandboxResponse | null;
  readonly failed: boolean;
  readonly expected: "empty" | "unavailable" | "catching-up";
}[] = [
  {
    label: "a complete empty report",
    report: {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "complete",
      sandboxes: [],
    },
    failed: false,
    expected: "empty",
  },
  {
    label: "unavailable report coverage",
    report: {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "unavailable",
      sandboxes: [],
    },
    failed: false,
    expected: "unavailable",
  },
  {
    label: "partial report coverage with no report rows",
    report: {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "partial",
      sandboxes: [],
    },
    failed: false,
    expected: "catching-up",
  },
  {
    label: "a denied report request",
    report: null,
    failed: true,
    expected: "unavailable",
  },
];
beforeEach(() => {
  resetSandboxPanelFixture();
  retryMocks.redial.mockReset();
});
afterEach(cleanUpSandboxPanel);

describe("account sandbox usage scope", () => {
  it.each(EMPTY_REPORT_CASES)(
    "shows $expected for $label when the live account list is empty",
    async ({ report, failed, expected }) => {
      fixture.accountSandboxRows = [];
      if (failed) {
        fixture.initialSandboxFailure = new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        });
      }
      fixture.initialSandboxReply = report;
      await renderSandboxes();

      const visibleStatusByCase = {
        empty: "No sandbox usage in this period.",
        unavailable: "Sandbox usage unavailable.",
        "catching-up": "Sandbox charges are still catching up.",
      };
      const visibleStatus = visibleStatusByCase[expected];
      const status = await screen.findByText(visibleStatus);
      const sandboxSection = status.closest("section");
      if (sandboxSection === null) throw new Error("missing sandbox summary");
      if (expected !== "empty") {
        expect(
          within(sandboxSection).queryByText(
            "No sandbox usage in this period.",
          ),
        ).toBeNull();
      }
      if (expected === "unavailable") {
        expect(
          screen.queryByRole("button", { name: "Retry sandbox usage" }),
        ).toBeNull();
      }
      if (expected === "empty") {
        expect(
          within(sandboxSection).queryByText("Sandbox usage unavailable."),
        ).toBeNull();
        expect(within(sandboxSection).queryByRole("table")).toBeNull();
      }
      expect(within(sandboxSection).queryByText("$0.00")).toBeNull();
    },
  );

  it("keeps an absent destroyed sandbox report row and its amount", async () => {
    fixture.accountSandboxRows = [];
    fixture.target = "pool";
    recordNegotiatedHostMethods(POOL_HOST_ID, [
      "host.usage.summary",
      "host.usage.sandboxSummary",
    ]);
    fixture.initialSandboxReply = destroyedSandboxReport(750);
    const user = userEvent.setup();
    const { sandboxRequests, messenger, setSandboxReply } = renderPanel(null);
    await openPane("Sandboxes");
    await findChargesTotal("$0.75");
    expect(sandboxRequests.at(-1)).toMatchObject({
      owner: { kind: "environment", environmentId: PERSONAL_ID },
      page: null,
      sandboxId: null,
    });
    fixture.initialSandboxReply = null;
    setSandboxReply(() => destroyedSandboxReport(1250));
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        owner: { kind: "environment", environmentId: TEAM_ID },
      }),
    );
    expect(
      messenger.calls
        .filter((call) => call.method === "host.usage.sandboxSummary")
        .at(-1)?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);

    await findChargesTotal("$1.25");
    expect(screen.queryByText("$0.75")).toBeNull();
    const sandboxSection = chargesSection();
    const reportRow = within(sandboxSection).getByRole("row", {
      name: /Unavailable/,
    });
    expect(within(reportRow).getByText("$1.25")).toBeDefined();
    // With no name there is nothing to pick, so nothing asks for a pick.
    expect(within(reportRow).queryByRole("button")).toBeNull();
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("keeps an empty account unavailable on a pool without sandbox usage support", async () => {
    fixture.accountSandboxRows = [];
    fixture.target = "pool";
    recordNegotiatedHostMethods(POOL_HOST_ID, ["host.usage.summary"]);
    const { messenger, queryClient } = await renderSandboxes();

    await screen.findByText("Sandbox usage unavailable.");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      messenger.calls.some(
        (call) => call.method === "host.usage.sandboxSummary",
      ),
    ).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(screen.queryByText("No sandbox usage in this period.")).toBeNull();

    const sandboxQueries = queryClient.getQueryCache().findAll({
      predicate: (entry) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          entry.queryKey,
          "host.usage.sandboxSummary",
        ),
    });
    expect(sandboxQueries).toHaveLength(1);
    const sandboxQuery = sandboxQueries[0];
    expect(sandboxQuery.isDisabled()).toBe(true);
    expect(sandboxQuery.state.fetchFailureCount).toBe(0);
  });

  it("keeps unreadable coverage unavailable while the account list has a sandbox", async () => {
    fixture.initialSandboxReply = {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "unavailable",
      sandboxes: [],
    };
    const { sandboxRequests, queryClient } = await renderSandboxes();

    await waitFor(() => expect(sandboxRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    const sandboxSection = chargesSection();
    expect(
      within(sandboxSection).getByText("Sandbox usage unavailable."),
    ).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("uses cached sandbox names after the account list refresh fails", async () => {
    fixture.accountSandboxListError = true;
    fixture.initialSandboxReply = {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    };
    await renderSandboxes();

    const sandboxSection = chargesSection();
    expect(
      within(sandboxSection).getByRole("row", { name: /Alpha/ }),
    ).toBeDefined();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("does not treat cached empty rows as proof of emptiness after list refresh fails", async () => {
    fixture.accountSandboxListError = true;
    fixture.accountSandboxRows = [];
    fixture.initialSandboxFailure = new HostRpcError({
      code: "FORBIDDEN",
      message: "Access denied",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const { sandboxRequests, queryClient } = await renderSandboxes();

    await waitFor(() => expect(sandboxRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    const sandboxSection = chargesSection();
    expect(
      within(sandboxSection).queryByText("No sandbox usage in this period."),
    ).toBeNull();
  });

  it("shows an empty complete report even while the account list has sandboxes", async () => {
    fixture.initialSandboxReply = {
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "complete",
      sandboxes: [],
    };
    await renderSandboxes();

    await screen.findByText("No sandbox usage in this period.");
    const sandboxSection = chargesSection();
    expect(
      within(sandboxSection).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(within(sandboxSection).queryByRole("table")).toBeNull();
  });

  it("withholds the previous viewer's cached sandbox summary across sign-out and identity change", async () => {
    const { sandboxRequests, spine, queryClient, setSandboxReply } =
      await renderSandboxes();
    await findChargesTotal("$1.25");
    const beforeSignOut = sandboxRequests.length;
    act(() => {
      spine.setRequestContext(null);
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    expect(screen.queryByText("$1.25")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    await act(() => queryClient.invalidateQueries());
    expect(sandboxRequests).toHaveLength(beforeSignOut);

    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    act(() => {
      spine.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-2",
          identity: {
            userId: "viewer-b",
            username: "viewer-b",
            providerHandle: null,
          },
        }),
      );
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer-b", username: "viewer-b" },
      });
    });
    await waitFor(() =>
      expect(sandboxRequests.length).toBeGreaterThan(beforeSignOut),
    );
    expect(screen.queryByText("$1.25")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    await act(async () => {
      pending.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [],
      });
      await pending.promise;
    });
    await screen.findByText("No sandbox usage in this period.");
    const emptySection = chargesSection();
    expect(
      within(emptySection).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(within(emptySection).queryByRole("table")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("shows available sandbox charges while the report is catching up without inventing unknown zeros", async () => {
    const { queryClient, setSandboxReply } = await renderSandboxes();
    await findChargesTotal("$1.25");
    const known = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const unknown = {
      sandboxId: "sandbox-b",
      settledAmountMc: null,
      awakeMinutes: null,
      suspendedMinutes: null,
      lifetimeAwakeMinutes: null,
      days: [],
    };
    setSandboxReply(() => ({
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "partial",
      sandboxes: [known, unknown],
    }));
    await act(() => queryClient.invalidateQueries());
    await within(chargesSection()).findByRole("row", { name: /Beta/ });
    expect(chargesTotal()).toBe("$1.25");
    const summary = chargesSection();
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    const beta = within(summary).getByRole("row", { name: /Beta/ });
    expect(within(beta).getAllByText("Unavailable")).toHaveLength(3);
    expect(beta.textContent).not.toContain("$0.00");

    setSandboxReply(() => ({
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "partial",
      sandboxes: [unknown],
    }));
    await act(() => queryClient.invalidateQueries());
    await findChargesTotal("Unavailable");
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    const unknownRow = within(summary).getByRole("row", { name: /Beta/ });
    expect(within(unknownRow).getAllByText("Unavailable")).toHaveLength(3);
    expect(unknownRow.textContent).not.toContain("$0.00");

    setSandboxReply(() => ({
      ...UNPAGED_SANDBOX_ANSWER,
      coverage: "partial",
      sandboxes: [],
    }));
    await act(() => queryClient.invalidateQueries());
    await waitFor(() =>
      expect(within(summary).queryByRole("table")).toBeNull(),
    );
    expect(chargesTotal()).toBe("Unavailable");
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
  });

  it("retries a transient account sandbox-report failure without replacing model usage", async () => {
    const user = userEvent.setup();
    const { queryClient, sandboxRequests, setSandboxReply } =
      await renderSandboxes();
    await findChargesTotal("$1.25");
    setSandboxReply(() =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Sandbox usage is unavailable",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    const requestsBeforeRetry = sandboxRequests.length;
    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox usage" }),
    );
    await waitFor(() =>
      expect(sandboxRequests).toHaveLength(requestsBeforeRetry + 1),
    );
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(retryMocks.redial).not.toHaveBeenCalled();
    expect(screen.queryByText("$1.25")).toBeNull();
    await act(async () => {
      pending.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await pending.promise;
    });
    await findChargesTotal("$2.50");

    setSandboxReply(() =>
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
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(retryMocks.redial).not.toHaveBeenCalled();
    await openPane("Models");
    expect(screen.getByTestId("usage-cost-figure")).toBeDefined();
  });

  it("keeps cold-failure Retry busy and mounted until the held retry succeeds", async () => {
    fixture.initialSandboxFailure = new HostRpcError({
      code: "RPC_ERROR",
      message: "Sandbox usage is unavailable",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = await renderSandboxes();
    await screen.findByText("Sandbox usage unavailable.");
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox usage",
    });
    const before = sandboxRequests.length;
    const pending = Promise.withResolvers<SandboxResponse>();
    fixture.initialSandboxFailure = null;
    setSandboxReply(() => pending.promise);
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(screen.getByRole("button", { name: "Retry sandbox usage" })).toBe(
      retry,
    );
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await pending.promise;
    });
    await findChargesTotal("$2.50");
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
  });

  it("does not carry a pending cold retry into another payer's report", async () => {
    fixture.initialSandboxFailure = new HostRpcError({
      code: "RPC_ERROR",
      message: "Sandbox usage is unavailable",
      requestId: "sandbox-read",
      method: "host.usage.sandboxSummary",
      fatalDetails: null,
    });
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = await renderSandboxes();
    await screen.findByText("Sandbox usage unavailable.");
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox usage",
    });
    const oldReport = Promise.withResolvers<SandboxResponse>();
    const teamReport = Promise.withResolvers<SandboxResponse>();
    fixture.initialSandboxFailure = null;
    setSandboxReply((request) =>
      request.owner?.kind === "environment" &&
      request.owner.environmentId === TEAM_ID
        ? teamReport.promise
        : oldReport.promise,
    );
    const before = sandboxRequests.length;
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(retry.getAttribute("aria-busy")).toBe("true");
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        owner: { kind: "environment", environmentId: TEAM_ID },
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    await act(async () => {
      teamReport.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 2500,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await teamReport.promise;
    });
    await findChargesTotal("$2.50");
    await act(async () => {
      oldReport.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 99000,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await oldReport.promise;
    });
    expect(chargesTotal()).toBe("$2.50");
    expect(screen.queryByText("$99.00")).toBeNull();
  });

  it("redials the requester's host after transport refusal before retrying sandbox reporting", async () => {
    fixture.currentHostId = "different-ui-host";
    const user = userEvent.setup();
    const { queryClient, sandboxRequests, setSandboxReply } =
      await renderSandboxes();
    await findChargesTotal("$1.25");
    setSandboxReply(() =>
      Promise.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "connection interrupted",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Sandbox usage unavailable.");
    const pending = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => pending.promise);
    const before = sandboxRequests.length;
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox usage" }),
    );
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));
    expect(retryMocks.redial).toHaveBeenCalledExactlyOnceWith(
      mockLocalHostEntry.hostId,
    );
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({
        ...UNPAGED_SANDBOX_ANSWER,
        coverage: "complete",
        sandboxes: [],
      });
      await pending.promise;
    });
  });

  it("retains the QueryClient default stale time for account sandbox reporting", async () => {
    fixture.staleTime = 60_000;
    const { queryClient } = await renderSandboxes();
    await findChargesTotal("$1.25");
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
    expect(query.options).toHaveProperty("staleTime", 60_000);
  });

  it("reads the selected payer and window", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, queryClient } = await renderSandboxes();
    await findChargesTotal("$1.25");
    expect(sandboxRequests.at(-1)).toMatchObject({
      epicId: null,
      owner: { kind: "environment", environmentId: PERSONAL_ID },
      windowDays: 30,
    });
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await user.click(screen.getByTestId("usage-window-7"));
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        epicId: null,
        owner: { kind: "environment", environmentId: TEAM_ID },
        windowDays: 7,
      }),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(chargesTotal()).toBe("$1.25");
  });

  it("keeps the signed-in team's all-computer sandbox summary loading until typed refusal settles", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, queryClient, setSandboxReply } =
      await renderSandboxes();
    await findChargesTotal("$1.25");
    const heldSummary = Promise.withResolvers<SandboxResponse>();
    setSandboxReply(() => heldSummary.promise);
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject({
        epicId: null,
        owner: { kind: "environment", environmentId: TEAM_ID },
        windowDays: 30,
      }),
    );
    const duringFetch = {
      loading: screen.queryByText("Loading sandbox usage…") !== null,
      unavailable: screen.queryByText("Sandbox usage unavailable.") !== null,
    };

    await act(async () => {
      heldSummary.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      );
      await heldSummary.promise.catch(() => undefined);
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.queryByText("Loading sandbox usage…")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
    expect(duringFetch).toEqual({ loading: true, unavailable: false });
  });

  it("draws no panes and reads no charges on the local-only plane", async () => {
    const { sandboxRequests, queryClient } = renderPanel("local-only");
    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("tablist", { name: "Usage" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandbox charges" }),
    ).toBeNull();
    expect(sandboxRequests).toEqual([]);
    expect(fixture.resourceRequests).toEqual([]);
  });
});
