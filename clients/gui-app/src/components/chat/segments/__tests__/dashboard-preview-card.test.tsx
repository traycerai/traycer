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
  within,
} from "@testing-library/react";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  FactoryDashboardPersonEdit,
  FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard";
import type { ReactElement } from "react";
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
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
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
          call={{ by: "request", requestId: "request-1" }}
          renderRequest={undefined}
          fallback={<p>ordinary tool row</p>}
        />
      </EpicViewTabContext>
    </QueryClientProvider>
  );
}

type CallStatus = "completed" | "errored" | "streaming";

/** An agent's change of the dashboard, as its chat draws the call. */
function changeCall(
  input: Readonly<Record<string, string>>,
  status: CallStatus,
) {
  return (
    <ToolSegment
      headerFindUnitId={null}
      id="call-1"
      toolName="mcp__traycer_a2a__traycer_dashboard"
      inputSummary={null}
      inputDetail={{
        kind: "fields",
        entries: Object.entries({ action: "change", ...input }).map(
          ([key, value]) => ({ key, label: key, value }),
        ),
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
      isStreaming={status === "streaming"}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={0}
      durationMs={null}
      variant="row"
    />
  );
}

/** Calls in the chat of the agent that made them, a region for each. */
function chatOf(
  agentId: string,
  calls: Readonly<Record<string, ReactElement>>,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicViewTabContext value={viewTabId}>
        <ChatExpansionTestProviders tileInstanceId="tile-1">
          <ChatTranscriptProvider
            value={{
              chatId: agentId,
              hostId: DASHBOARD_HOST_ID,
              payerHostId: DASHBOARD_HOST_ID,
            }}
          >
            {Object.entries(calls).map(([name, call]) => (
              <section key={name} aria-label={name}>
                {call}
              </section>
            ))}
          </ChatTranscriptProvider>
        </ChatExpansionTestProviders>
      </EpicViewTabContext>
    </QueryClientProvider>
  );
}

/** The agent's finished call that answered the request. */
function finishedCall(status: CallStatus) {
  return chatOf("agent-canvas", {
    answer: changeCall({ requestId: "request-1" }, status),
  });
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

describe("a change a person asked for in the chat", () => {
  const RENAME_WORK: FactoryDashboardPersonEdit[] = [
    { op: "renameTab", tabId: "work", title: "Deliveries" },
  ];
  const asked = (operationId: string) => ({ preview: "true", operationId });
  const call = (name: string) => within(screen.getByRole("region", { name }));
  const CARD = "dashboard-preview-card";

  it("draws the card, and saves the change with Keep", async () => {
    const requestId = host.previewAskedInChat(
      { agentId: "agent-canvas", operationId: "hide-tokens" },
      HIDE_TOKENS,
    );
    render(
      chatOf("agent-canvas", {
        asked: changeCall(asked("hide-tokens"), "completed"),
      }),
    );
    await waiting();
    expect(button("Open preview")).toBeDefined();
    expect(button("Discard")).toBeDefined();

    fireEvent.click(button("Keep"));

    await screen.findByText("You kept this dashboard preview");
    expect(host.request(requestId).state).toBe("kept");
  });

  it("answers its own preview and leaves the chat's other one waiting", async () => {
    const agentId = "agent-canvas";
    const first = host.previewAskedInChat(
      { agentId, operationId: "hide-tokens" },
      HIDE_TOKENS,
    );
    const second = host.previewAskedInChat(
      { agentId, operationId: "rename-work" },
      RENAME_WORK,
    );
    render(
      chatOf(agentId, {
        first: changeCall(asked("hide-tokens"), "completed"),
        second: changeCall(asked("rename-work"), "completed"),
      }),
    );
    await call("first").findByText("Preview of Usage is ready");
    await call("second").findByText(/^Preview of .*Deliveries.* is ready$/);

    fireEvent.click(call("second").getByRole("button", { name: "Discard" }));

    await call("second").findByText("You discarded this dashboard preview");
    expect(host.request(second).state).toBe("discarded");
    expect(host.request(first).state).toBe("preview");
    expect(call("first").getByRole("button", { name: "Keep" })).toBeDefined();
  });

  it("is not taken for another agent's change with the same operation id", async () => {
    const other = host.previewAskedInChat(
      { agentId: "agent-boot", operationId: "change-1" },
      RENAME_WORK,
    );
    const own = host.previewAskedInChat(
      { agentId: "agent-canvas", operationId: "change-1" },
      HIDE_TOKENS,
    );
    render(
      chatOf("agent-canvas", {
        asked: changeCall(asked("change-1"), "completed"),
      }),
    );
    await waiting();

    fireEvent.click(button("Discard"));

    await screen.findByText("You discarded this dashboard preview");
    expect(host.request(own).state).toBe("discarded");
    expect(host.request(other).state).toBe("preview");
    await readAgain();
    expect(queryButton("Keep")).toBeNull();
  });

  it("reads as closed when its preview was answered before", async () => {
    const requestId = host.previewAskedInChat(
      { agentId: "agent-canvas", operationId: "hide-tokens" },
      HIDE_TOKENS,
    );
    host.answer("keep", requestId);
    render(
      chatOf("agent-canvas", {
        asked: changeCall(asked("hide-tokens"), "completed"),
      }),
    );

    await screen.findByText("This dashboard request is closed");
    expect(queryButton("Keep")).toBeNull();
  });

  it.each<{
    readonly what: string;
    readonly said: (dashboard: FactoryDashboardV2) => FactoryDashboardV2;
  }>([
    {
      what: "a computer that does not say which call made a preview",
      said: (dashboard) => ({ ...dashboard, previewCalls: null }),
    },
    {
      what: "such a computer once no preview waits",
      said: (dashboard) => ({ ...dashboard, previews: [], previewCalls: null }),
    },
    {
      what: "a call whose preview the dashboard does not list",
      said: (dashboard) => ({ ...dashboard, previews: [] }),
    },
    {
      what: "a call that fits two waiting previews",
      said: (dashboard) => ({
        ...dashboard,
        previewCalls: dashboard.previews.map(({ requestId }) => ({
          operationId: "hide-tokens",
          requestId,
        })),
      }),
    },
  ])("draws no card for $what", async ({ said }) => {
    const agentId = "agent-canvas";
    host = createDashboardChangesHost({
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.factory.dashboard.get": () => said(host.dashboard()),
      },
    });
    mocks.host = host;
    host.previewAskedInChat(
      { agentId, operationId: "hide-tokens" },
      HIDE_TOKENS,
    );
    host.previewAskedInChat(
      { agentId, operationId: "rename-work" },
      RENAME_WORK,
    );
    render(
      chatOf(agentId, { asked: changeCall(asked("hide-tokens"), "completed") }),
    );
    await waitFor(() => expect(lastRead()).toBe("success"));
    await readAgain();

    expect(screen.queryByTestId(CARD)).toBeNull();
    expect(call("asked").getByText(/dashboard/i)).toBeDefined();
  });

  it.each<{
    readonly what: string;
    readonly input: Readonly<Record<string, string>>;
    readonly status: CallStatus;
  }>([
    { what: "failed", input: {}, status: "errored" },
    { what: "still runs", input: {}, status: "streaming" },
    {
      what: "was saved without a preview",
      input: { preview: "false" },
      status: "completed",
    },
    {
      what: "only brought a tab back",
      input: { tabs: JSON.stringify([{ op: "bringBack", tabId: "usage" }]) },
      status: "completed",
    },
  ])("draws no card when the call $what", async ({ input, status }) => {
    host.previewAskedInChat(
      { agentId: "agent-canvas", operationId: "hide-tokens" },
      HIDE_TOKENS,
    );
    render(
      chatOf("agent-canvas", {
        other: changeCall({ ...asked("hide-tokens"), ...input }, status),
        asked: changeCall(asked("hide-tokens"), "completed"),
      }),
    );

    await call("asked").findByText("Preview of Usage is ready");
    expect(call("other").queryByTestId(CARD)).toBeNull();
  });
});
