import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  hostFactoryDashboardResetDowngradeV21ToV10,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import {
  BUILT_IN_TABS,
  builtInTab,
  createDashboardHost,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  DASHBOARD_DEFAULTS,
  renderTaskDashboard,
  resetTaskDashboard,
  savedDashboardTile,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

afterEach(resetTaskDashboard);

const RELEASES = ownTab("releases", "Releases", builtInTab("work").effective);

function openTab(): string | null {
  return screen.getByRole("tab", { selected: true }).textContent;
}

describe("a dashboard tile on one of the task's tabs", () => {
  function savedTabId(viewTabId: string): string | null | undefined {
    return savedDashboardTile(useEpicCanvasStore.getState(), viewTabId)
      ?.dashboardTabId;
  }

  it("keeps its tab while the task's tabs cannot be read", async () => {
    const tabs = [...BUILT_IN_TABS, RELEASES];
    const { dashboard } = createDashboardHost({ tabs, overrides: {} });
    let failing = true;
    const { agentChanges, viewTabId } = await renderTaskDashboard({
      ...DASHBOARD_DEFAULTS,
      tabs,
      overrides: {
        "host.factory.dashboard.get": () => {
          if (!failing) return dashboard();
          throw new HostRpcError({
            code: "RPC_ERROR",
            message: "no answer",
            requestId: "dashboard-read",
            method: "host.factory.dashboard.get",
            fatalDetails: null,
          });
        },
      },
      surface: { kind: "tile", dashboardTabId: "releases" },
    });
    expect(openTab()).toBe("Overview");
    expect(savedTabId(viewTabId)).toBe("releases");

    failing = false;
    await agentChanges((current) => current);

    await waitFor(() => expect(openTab()).toBe("Releases"));
  });

  it("moves to the first tab for good when an agent removes its own", async () => {
    const { agentChanges, viewTabId } = await renderTaskDashboard({
      ...DASHBOARD_DEFAULTS,
      tabs: [...BUILT_IN_TABS, RELEASES],
      surface: { kind: "tile", dashboardTabId: "releases" },
    });
    expect(openTab()).toBe("Releases");

    await agentChanges((current) => ({ ...current, tabs: [...BUILT_IN_TABS] }));

    await waitFor(() => expect(savedTabId(viewTabId)).toBe("overview"));
    expect(openTab()).toBe("Overview");
  });
});

describe("the dashboard of a computer from before tabs", () => {
  const CHANGED_WORK: FactoryDashboardTab = {
    ...builtInTab("work"),
    version: 3,
    overriddenWidgetIds: ["messages"],
  };

  async function openMenuOnWork(work: FactoryDashboardTab) {
    const reset = vi.fn(
      (
        _request: RequestOfMethod<
          HostRpcRegistry,
          "host.factory.dashboard.reset"
        >,
      ): never => {
        throw new Error("only the request is read here");
      },
    );
    const page = await renderTaskDashboard({
      ...DASHBOARD_DEFAULTS,
      methods: "released",
      tabs: [builtInTab("overview"), work, builtInTab("usage")],
      overrides: { "host.factory.dashboard.reset": reset },
      surface: { kind: "dialog", initialTabId: "work" },
    });
    await page.user.click(screen.getByTestId("dashboard-menu"));
    return { ...page, reset };
  }

  it("resets Work's changed charts in the computer's own words", async () => {
    const { reset, user } = await openMenuOnWork(CHANGED_WORK);
    expect(screen.queryByRole("menuitem", { name: "Rename tab" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Reset all tabs to default" }),
    ).toBeNull();

    await user.click(
      screen.getByRole("menuitem", { name: "Reset this tab to default" }),
    );

    await act(() => waitFor(() => expect(reset).toHaveBeenCalledOnce()));
    expect(
      hostFactoryDashboardResetDowngradeV21ToV10.downgradeRequest(
        reset.mock.calls[0][0],
      ),
    ).toMatchObject({ ok: true, value: { expectedVersion: 3 } });
  });

  it("offers no reset while Work's charts are the default ones", async () => {
    await openMenuOnWork(builtInTab("work"));

    expect(
      screen.queryByRole("menuitem", { name: "Reset this tab to default" }),
    ).toBeNull();
  });
});
