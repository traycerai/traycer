import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentsAnswer,
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
  DASHBOARD_TASK_TITLE,
  metricsAnswer,
  usageAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  builtInTab,
  DASHBOARD_HOST_ID,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  agentRow,
  canvasTiles,
  card,
  figure,
  openDashboard,
  summaries,
} from "@/components/factory-dashboard/__tests__/dashboard-page";
import { resetTaskDashboard } from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";

afterEach(resetTaskDashboard);

describe("Overview", () => {
  it("shows the totals the Work and Usage tabs show for the same period", async () => {
    const { user } = await openDashboard({});
    await summaries();
    await within(card("workSummary")).findByText("4 revised");
    expect(
      within(card("workSummary")).getByText("1 open defect"),
    ).toBeDefined();

    await user.click(screen.getByRole("tab", { name: "Work" }));
    await screen.findByTestId("factory-widget-headlineDeliveries");
    await waitFor(() => expect(figure("headlineDeliveries")).toBe("14"));
    await waitFor(() => expect(figure("revised")).toBe("4"));
    expect(figure("openDefects")).toBe("1");
    await user.click(screen.getByRole("tab", { name: "Usage" }));
    await waitFor(() => expect(figure("modelCost")).toBe("$328.76*"));
  });

  it("asks usage for the whole task and work for its age in days", async () => {
    const metrics = vi.fn(metricsAnswer);
    const usage = vi.fn(usageAnswer);
    const { user } = await openDashboard({
      overrides: {
        "host.factory.metrics": metrics,
        "host.usage.summary": usage,
      },
    });
    await summaries();

    await user.click(screen.getByTestId("dashboard-period"));
    await user.click(screen.getByRole("menuitemradio", { name: "Whole task" }));

    await waitFor(() =>
      expect(usage.mock.lastCall?.[0]).toMatchObject({ window: "epic" }),
    );
    await waitFor(() =>
      expect(metrics.mock.lastCall?.[0]).toMatchObject({ windowDays: 100 }),
    );
  });

  it("offers Needs you only for a waiting approval, and opens that chat", async () => {
    const [waiting, working] = DASHBOARD_AGENTS;
    const dashboard = await openDashboard({});
    act(() => {
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: {
          entries: [
            {
              id: "approval",
              updatedAt: DASHBOARD_NOW,
              readAt: null,
              kind: "approval.requested",
              sourceRef: "approval",
              severity: "needs_action",
              outcome: null,
              resolvedAt: null,
              epicId: DASHBOARD_EPIC_ID,
              chatId: waiting.agentId,
              payload: {
                kind: "approval",
                epicId: DASHBOARD_EPIC_ID,
                chatId: waiting.agentId,
                chatTitle: waiting.title,
                taskTitle: DASHBOARD_TASK_TITLE,
                approvalId: "approval",
              },
            },
          ],
          nextCursor: null,
        },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
      const runs = new Set([working.agentId]);
      useAgentActivityStore.setState({
        byHost: new Map([
          [
            DASHBOARD_HOST_ID,
            {
              servedBy: null,
              connectionStatus: "open",
              cloudSyncStatus: null,
              byEpic: new Map([
                [
                  DASHBOARD_EPIC_ID,
                  {
                    working: runs,
                    turn: runs,
                    since: new Map([
                      [working.agentId, DASHBOARD_NOW - 12 * 60_000],
                    ]),
                  },
                ],
              ]),
              stateFrameSeenThisEpoch: true,
              settled: true,
            },
          ],
        ]),
      });
    });
    await screen.findByTestId("dashboard-agents");
    expect(
      within(agentRow(working.agentId)).getByText("Working 12 min"),
    ).toBeDefined();
    const needsYou = screen.getAllByRole("button", { name: /^Needs you/ });
    expect(needsYou).toHaveLength(1);
    expect(agentRow(waiting.agentId).contains(needsYou[0])).toBe(true);

    await dashboard.user.click(needsYou[0]);

    expect(dashboard.onOpenChange).toHaveBeenCalledWith(false);
    expect(canvasTiles(dashboard.viewTabId).tiles).toMatchObject([
      { type: "chat", id: waiting.agentId },
    ]);
  });

  it("counts an agent's workers in its row", async () => {
    await openDashboard({});
    await screen.findByTestId("dashboard-agents");

    expect(
      within(agentRow("agent-settings")).getByText("includes 3 workers"),
    ).toBeDefined();
  });

  it("lists ten agents until Show all", async () => {
    const { user } = await openDashboard({
      overrides: {
        "host.work.agents": (request) => {
          const answer = agentsAnswer(request);
          return {
            ...answer,
            rows: Array.from({ length: 12 }, (_, index) => ({
              ...answer.rows[0],
              agentId: `agent-${String(index)}`,
            })),
          };
        },
      },
    });
    await screen.findByTestId("dashboard-agents");
    const rows = () => screen.getAllByTestId(/^dashboard-agent-row-/);
    expect(rows()).toHaveLength(10);

    await user.click(screen.getByRole("button", { name: "Show all 12" }));

    expect(rows()).toHaveLength(12);
  });

  it("offers no way to Work once that tab is removed", async () => {
    await openDashboard({
      tabs: [builtInTab("overview"), builtInTab("usage")],
    });
    await summaries();

    expect(screen.getByRole("button", { name: "Open Usage" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Open Work" })).toBeNull();
  });

  it("drops the week before once comparison is off, the next time too", async () => {
    const { user } = await openDashboard({});
    await within(card("workSummary")).findByText("9 the week before");
    await within(card("usageSummary")).findByText("$241.10* the week before");

    await user.click(screen.getByTestId("dashboard-period"));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Compare on Overview" }),
    );

    expect(screen.queryByText(/the week before/)).toBeNull();
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    await openDashboard({});
    await summaries();
    expect(screen.queryByText(/the week before/)).toBeNull();
  });

  it("drops the week before once midnight falls between its answer and the week's", async () => {
    let nextDay = false;
    const { agentChanges } = await openDashboard({
      overrides: {
        "host.factory.metrics": (request) => {
          const answer = metricsAnswer(request);
          if (!nextDay || request.windowDays !== 14) return answer;
          const { window } = answer;
          return {
            ...answer,
            window: {
              ...window,
              endAtExclusive: window.endAtExclusive + 86_400_000,
            },
          };
        },
      },
    });
    await within(card("workSummary")).findByText("9 the week before");

    nextDay = true;
    await agentChanges((dashboard) => dashboard);

    await waitFor(() =>
      expect(
        within(card("workSummary")).queryByText(/the week before/),
      ).toBeNull(),
    );
    expect(within(card("workSummary")).getByText("14 delivered")).toBeDefined();
  });

  it("shows the picked day's figures on both cards until the chart is left", async () => {
    const { user } = await openDashboard({});
    await summaries();
    const picked = (id: "workSummary" | "usageSummary") =>
      within(card(id)).queryByTestId("dashboard-chart-picked-values")
        ?.textContent ?? null;
    act(() =>
      screen
        .getByRole("slider", { name: "Deliveries per day by kind" })
        .focus(),
    );

    // The first press picks the last day, the next two go back from it.
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");

    expect(picked("workSummary")).toContain("Dec 19: 4");
    expect(picked("usageSummary")).toContain("Dec 19: $61.00*");
    await user.tab();
    expect(picked("workSummary")).toBeNull();
    expect(picked("usageSummary")).toBeNull();
  });
});
