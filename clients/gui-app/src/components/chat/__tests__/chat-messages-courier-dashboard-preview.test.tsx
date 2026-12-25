import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import type { FactoryDashboardPersonEdit } from "@traycer/protocol/host/factory-dashboard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";

const mocks = vi.hoisted(() => ({
  host: null as DashboardChangesHost | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.host?.client ?? null,
}));

import { dashboardPreviewConversation } from "@/components/chat/__tests__/dashboard-preview-conversation";
import {
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  scene,
  settle,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { SceneProviders } from "@/components/chat/__tests__/chat-messages-old-history-support";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { createDashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  BUILT_IN_TABS,
  builtInTab,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

const HIDE_TOKENS: FactoryDashboardPersonEdit[] = builtInTab("usage")
  .effective.filter((widget) => widget.widgetId === "tokens")
  .map((widget) => ({
    op: "putWidget",
    tabId: "usage",
    widget: { ...widget, layout: { ...widget.layout, hidden: true } },
  }));

let host: DashboardChangesHost;
let queryClient: QueryClient;

/** The bot's chat, as people see it by default or in its Detailed view. */
function renderConversation(
  requestId: string,
  view: "default" | "detailed",
): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "Dashboard bot",
      userId: "me",
      hostId: DASHBOARD_HOST_ID,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, DASHBOARD_HOST_ID);
  handle.store.setState({ permissionRole: "editor" });
  render(
    <EpicViewTabContext value="view-1">
      <SceneProviders
        client={queryClient}
        handle={handle}
        scene={{
          ...scene(null, dashboardPreviewConversation(requestId, 5_000)),
          hostId: DASHBOARD_HOST_ID,
          courierSkin: view === "default",
        }}
      />
    </EpicViewTabContext>,
  );
}

beforeEach(async () => {
  installOldHistoryEnvironment();
  queryClient = createAppQueryClient();
  negotiateDashboardHost(DASHBOARD_METHODS);
  host = createDashboardChangesHost({ tabs: BUILT_IN_TABS, overrides: {} });
  mocks.host = host;
  const create = host.handlers["host.factory.dashboard.request"];
  if (create === undefined) throw new Error("no request handler");
  await create({
    action: "create",
    epicId: EPIC_ID,
    operationId: "operation-1",
    about: { kind: "tab", tabId: "usage" },
    note: "Show tokens by model on Usage",
    agentId: BOT,
  });
  host.preview("request-1", HIDE_TOKENS);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  cleanUpOldHistoryEnvironment();
});

describe("a dashboard preview in a bot's conversation", () => {
  it("waits on the person as a request, and closes to a line once it is kept", async () => {
    renderConversation("request-1", "default");
    await settle();
    const card = await screen.findByRole("region", {
      name: "Dashboard request",
    });
    await within(card).findByText("Needs you");
    expect(within(card).getByText("Preview of Usage is ready")).toBeDefined();
    expect(
      within(card).getByRole("button", { name: "Open preview" }),
    ).toBeDefined();
    expect(within(card).getByRole("button", { name: "Discard" })).toBeDefined();

    fireEvent.click(within(card).getByRole("button", { name: "Keep" }));

    const line = await screen.findByRole("button", {
      name: /^Kept/,
    });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(host.request("request-1").state).toBe("kept");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Keep" })).toBeNull(),
    );
  });

  it("offers Keep in the Detailed view too", async () => {
    renderConversation("request-1", "detailed");
    await settle();

    expect(await screen.findByRole("button", { name: "Keep" })).toBeDefined();
  });

  it("draws nothing for a change that answers no request", async () => {
    // What an input of `null` is stored as.
    renderConversation("null", "default");
    await settle();

    await screen.findByText("The new layout is ready to look at.");
    expect(screen.queryByRole("region", { name: /dashboard/i })).toBeNull();
  });
});
