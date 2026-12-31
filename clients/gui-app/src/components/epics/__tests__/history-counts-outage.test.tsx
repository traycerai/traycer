import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { cloudEpicTasksPageIdentity } from "@/stores/epics/cloud-epic-tasks-pages-store";
import { parseHistorySearch } from "@/lib/history-search";
import { createAppQueryClient } from "@/lib/query-client";
import {
  completeLocalHistoryRead,
  preservedCloudLocalHistoryRow,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  historyPanelElement,
  routedHistoryElement,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  committed,
  historyServerWithFacetOmission,
  onePage,
  tick,
  type HistoryServer,
  type Reply,
} from "@/lib/history-composition/test-support/history-on-screen";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { PickerEpicsListPanel } from "@/components/epics/epics-list-panel";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { requestedFirstPage } from "@/lib/cloud-epic-tasks-query/first-page-refresh";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { createElement, type ReactElement } from "react";

const KEY = cloudEpicTasksQueryKey(
  POOL_HOST_ID,
  USER_ID,
  LIST_CLOUD_TASKS_REQUEST,
);
const outage: Reply = () => Promise.reject(new Error("cloud unavailable"));

function sidebar(server: HistoryServer): ReactElement {
  return routedHistoryElement(server.queryClient, server.binding, () =>
    createElement(SidebarTaskHistory, {
      onNavigate: () => undefined,
      shown: true,
      surface: "menu",
    }),
  );
}

function picker(server: HistoryServer): ReactElement {
  return routedHistoryElement(server.queryClient, server.binding, () =>
    createElement(PickerEpicsListPanel, {
      className: undefined,
      onSelectEpic: null,
      onOpenItem: null,
      historyNowMs: null,
      autoFocusSearch: false,
    }),
  );
}

function historyPanel(server: HistoryServer): ReactElement {
  return createElement(
    PaneVisibilityContext.Provider,
    { value: true },
    historyPanelElement(
      server.queryClient,
      server.binding,
      parseHistorySearch({}),
    ),
  );
}

async function setup(mode: "sidebar" | "picker") {
  const server = await historyServerWithFacetOmission(outage);
  server.queryClient.setDefaultOptions(
    createAppQueryClient().getDefaultOptions(),
  );
  server.serveLocalHistory(() =>
    completeLocalHistoryRead(
      [],
      [preservedCloudLocalHistoryRow("computer-row", "Computer row", 100, 1)],
      [],
    ),
  );
  if (mode === "sidebar") render(sidebar(server));
  else render(historyPanel(server));
  await server.settle();
  const query = server.queryClient.getQueryCache().find<ListTasksResponse>({
    queryKey: KEY,
    exact: true,
  });
  if (!query) throw new Error("Expected cached cloud task page");
  return { server, query };
}

describe("Task counts during a cloud outage", () => {
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    setDesktopWindowOnScreen(true);
    await viewReplicaStore.evict({ kind: "identity-retired" });
  });

  it.each(["sidebar", "picker"] as const)(
    "starts only one full read per %s opening and recovers when the cloud returns",
    async (mode) => {
      const { server, query } = await setup(mode);
      expect(query.state.data?.completeness?.cloudPage).toBe("unavailable");
      await tick(3_100);
      const beforeOpening = server.reads().length;
      const opened = Date.now();
      const attempts: number[] = [];
      server.serve((params) => {
        attempts.push(Date.now());
        // Bound a broken immediate retry loop so the test reports every call.
        return attempts.length <= 6 ? outage(params) : onePage();
      });
      const open = () => {
        if (mode === "picker") return render(picker(server));
        fireEvent.click(screen.getByTestId("sidebar-task-history-filter"));
        return null;
      };
      const pickerView = open();
      await server.settle();
      expect(attempts).toEqual([opened]);
      expect(server.reads()).toHaveLength(beforeOpening + 1);
      expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
      expect(query.state.data?.completeness?.cloudPage).toBe("unavailable");
      if (pickerView) {
        pickerView.unmount();
        await tick(3_100);
      } else {
        expect(screen.getByTestId("sidebar-task-history-filters")).toBeTruthy();
        fireEvent.keyDown(document, { key: "Escape" });
        await committed(() =>
          expect(
            screen.queryByTestId("sidebar-task-history-filters"),
          ).toBeNull(),
        );
      }
      expect(server.reads()).toHaveLength(beforeOpening + 1);
      server.serve(onePage);
      open();
      await server.settle();
      expect(server.reads()).toHaveLength(beforeOpening + 2);
      expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
      expect(query.state.data?.completeness?.cloudPage).toBe("settled");
      const identity = cloudEpicTasksPageIdentity(
        POOL_HOST_ID,
        USER_ID,
        LIST_CLOUD_TASKS_REQUEST,
      );
      expect(requestedFirstPage(identity, query, "resume", 0)).toBeNull();
    },
  );
});
