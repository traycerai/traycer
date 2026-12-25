import {
  notifyManager,
  QueryClientProvider,
  type QueryClient,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { FactoryDashboardPersonEdit } from "@traycer/protocol/host/factory-dashboard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { DashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";

const mocks = vi.hoisted(() => ({
  host: null as DashboardChangesHost | null,
  role: "editor" as PermissionRole | null,
  openTile: vi.fn<(intent: TileOpenIntent) => void>(),
}));

// The card reads where it is from the open task: these stand in for it.
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => "epic-dashboard",
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", async () => {
  const { DASHBOARD_HOST_ID } =
    await import("@/components/factory-dashboard/__tests__/dashboard-host-fixture");
  return { useEpicSessionHostId: () => DASHBOARD_HOST_ID };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.host?.client ?? null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => mocks.role,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));

import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { DashboardPreviewCard } from "@/components/chat/segments/dashboard-preview-card";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { createAppQueryClient } from "@/lib/query-client";
import { createDashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  BUILT_IN_TABS,
  builtInTab,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { DASHBOARD_EPIC_ID } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { savedDashboardTile } from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";

const HIDE_TOKENS: FactoryDashboardPersonEdit[] = builtInTab("usage")
  .effective.filter((widget) => widget.widgetId === "tokens")
  .map((widget) => ({
    op: "putWidget",
    tabId: "usage",
    widget: { ...widget, layout: { ...widget.layout, hidden: true } },
  }));

let host: DashboardChangesHost;
let queryClient: QueryClient;
/** The task's tab the card is in. */
let viewTabId: string;

function card() {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicViewTabContext value={viewTabId}>
        <DashboardPreviewCard
          requestId="request-1"
          renderRequest={undefined}
          fallback={<p>ordinary tool row</p>}
        />
      </EpicViewTabContext>
    </QueryClientProvider>
  );
}

/** The agent's finished call that answered the request, as the chat draws it. */
function finishedCall(status: "completed" | "errored") {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicViewTabContext value={viewTabId}>
        <ChatExpansionTestProviders tileInstanceId="tile-1">
          <ToolSegment
            headerFindUnitId={null}
            id="call-1"
            toolName="mcp__traycer_a2a__traycer_dashboard"
            inputSummary={null}
            inputDetail={{
              kind: "fields",
              entries: [
                { key: "action", label: "Action", value: "change" },
                { key: "requestId", label: "Request", value: "request-1" },
              ],
            }}
            imageResults={[]}
            artifact={null}
            mcpApp={null}
            feedbackDraft={null}
            skillChange={null}
            error={null}
            agentMessageSend={null}
            managedCommand={null}
            agentMessageReceipt={null}
            agentMessageDelivery={null}
            status={status}
            isStreaming={false}
            endState={null}
            stopped={false}
            progress={null}
            backgroundOutput={null}
            backgroundTask={false}
            startedAt={0}
            durationMs={null}
            variant="row"
          />
        </ChatExpansionTestProviders>
      </EpicViewTabContext>
    </QueryClientProvider>
  );
}

async function requested(): Promise<void> {
  const create = host.handlers["host.factory.dashboard.request"];
  if (create === undefined) throw new Error("no request handler");
  await create({
    action: "create",
    epicId: DASHBOARD_EPIC_ID,
    operationId: "operation-1",
    about: { kind: "tab", tabId: "usage" },
    note: "Hide tokens",
    agentId: "agent-canvas",
  });
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function queryButton(name: string): HTMLElement | null {
  return screen.queryByRole("button", { name });
}

async function waiting(): Promise<void> {
  await screen.findByText("Preview of Usage is ready");
}

async function readAgain(): Promise<void> {
  await act(async () => {
    await queryClient.invalidateQueries();
  });
}

function lastRead(): string | undefined {
  return queryClient.getQueryCache().getAll().at(0)?.state.status;
}

beforeEach(async () => {
  viewTabId = "view-1";
  mocks.role = "editor";
  mocks.openTile.mockClear();
  queryClient = createAppQueryClient();
  negotiateDashboardHost(DASHBOARD_METHODS);
  host = createDashboardChangesHost({ tabs: BUILT_IN_TABS, overrides: {} });
  mocks.host = host;
  await requested();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the preview card in the chat", () => {
  it("says what waits and offers to open, keep or discard it", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    expect(screen.getByText("1 chart hidden")).toBeDefined();
    expect(button("Open preview")).toBeDefined();
    expect(button("Keep")).toBeDefined();
    expect(button("Discard")).toBeDefined();
  });

  it("is what the chat draws for the agent's finished call", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(finishedCall("completed"));
    await waiting();

    expect(button("Keep")).toBeDefined();
  });

  it("is not drawn for a call that failed without saying why", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(finishedCall("errored"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  });

  it("opens the dashboard on the tab the preview touches", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    fireEvent.click(button("Open preview"));

    expect(mocks.openTile).toHaveBeenCalledOnce();
    expect(mocks.openTile.mock.calls[0][0]).toMatchObject({
      node: { epicId: DASHBOARD_EPIC_ID, dashboardTabId: "usage" },
    });
  });

  it("turns a dashboard that is open to its first tab for a preview that names no tab", async () => {
    const canvas = useEpicCanvasStore.getState();
    viewTabId = canvas.openEpicTab(DASHBOARD_EPIC_ID, "Task");
    canvas.openTileInTab(
      viewTabId,
      makeDashboardTileRef({
        epicId: DASHBOARD_EPIC_ID,
        hostId: DASHBOARD_HOST_ID,
        dashboardTabId: "usage",
      }),
    );
    host.preview("request-1", []);
    render(card());

    fireEvent.click(
      await screen.findByRole("button", { name: "Open preview" }),
    );

    expect(
      savedDashboardTile(useEpicCanvasStore.getState(), viewTabId),
    ).toMatchObject({ dashboardTabId: null });
  });

  it.each([
    { press: "Keep", state: "kept", said: "You kept this dashboard preview" },
    {
      press: "Discard",
      state: "discarded",
      said: "You discarded this dashboard preview",
    },
  ])("answers it with $press", async ({ press, state, said }) => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    fireEvent.click(button(press));

    await screen.findByText(said);
    expect(host.request("request-1").state).toBe(state);
    expect(queryButton("Keep")).toBeNull();
    expect(queryButton("Discard")).toBeNull();
  });

  it("says the request is closed once it was answered elsewhere", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    host.answer("keep", "request-1");
    await readAgain();

    await screen.findByText("This dashboard request is closed");
    expect(queryButton("Keep")).toBeNull();
  });

  it("speaks of no preview for a request that was saved without one", async () => {
    host.bringBack("request-1");
    render(card());

    await screen.findByText("This dashboard request is closed");
    expect(screen.queryByText(/preview/i)).toBeNull();
    expect(screen.queryByRole("group", { name: /preview/i })).toBeNull();
  });

  it("offers no Keep once the dashboard changed under the preview", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    host.personEdits([{ op: "renameTab", tabId: "usage", title: "Usage" }]);
    await readAgain();

    await screen.findByText(
      "The dashboard changed after this preview was made, so it can no longer be kept.",
    );
    expect(queryButton("Keep")).toBeNull();
    expect(button("Discard")).toBeDefined();
  });

  it("gives a person who may not edit neither Keep nor Discard", async () => {
    mocks.role = null;
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();

    expect(button("Open preview")).toBeDefined();
    expect(queryButton("Keep")).toBeNull();
    expect(queryButton("Discard")).toBeNull();
  });

  it("waits for a new answer when the last one is older than the request", async () => {
    let answers = true;
    host = createDashboardChangesHost({
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.factory.dashboard.get": () => {
          if (answers) return host.dashboard();
          throw new RetryableTransportError({
            code: "RPC_ERROR",
            message: "no answer",
            requestId: "dashboard-read",
            method: "host.factory.dashboard.get",
            fatalDetails: null,
            replaySafetyFromKey: false,
          });
        },
      },
    });
    mocks.host = host;
    const earlier = render(card());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    earlier.unmount();
    await requested();
    host.preview("request-1", HIDE_TOKENS);
    answers = false;

    render(card());
    await waitFor(() => expect(lastRead()).toBe("error"));
    expect(screen.getByText("ordinary tool row")).toBeDefined();

    answers = true;
    await readAgain();
    await waiting();
  });

  it("sends one write for two quick presses on Keep", async () => {
    host.preview("request-1", HIDE_TOKENS);
    render(card());
    await waiting();
    const release = host.holdWrites();
    const keep = button("Keep");
    const held: Array<() => void> = [];
    notifyManager.setScheduler((callback) => {
      held.push(callback);
    });

    try {
      await act(async () => {
        fireEvent.click(keep);
        fireEvent.click(keep);
        await Promise.resolve();
      });
      await waitFor(() => expect(host.writes()).toContain("keep"));
      release();
    } finally {
      notifyManager.setScheduler((callback) => setTimeout(callback, 0));
      for (const callback of held) callback();
    }

    // Counted once the first write has settled: a second would be here by now.
    await screen.findByText("You kept this dashboard preview");
    expect(host.writes()).toEqual(["create", "keep"]);
  });
});
