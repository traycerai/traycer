import { useState, type ReactNode } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  createDashboardChangesHost,
  type DashboardChangesHost,
} from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_HOST_ID,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { openDashboard } from "@/components/factory-dashboard/__tests__/dashboard-page";
import {
  madeRequest,
  resetWork,
  sentRequest,
} from "@/components/factory-dashboard/__tests__/dashboard-work-page";
import {
  TaskDashboardDialog,
  TaskDashboardTile,
} from "@/components/factory-dashboard/task-dashboard-dialog";
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import { draftedRequests } from "@/lib/factory-dashboard/drafted-requests";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";

afterEach(() => {
  resetWork();
  __resetEpicDraftGuardForTests();
});

const WORK_TILE = makeDashboardTileRef({
  epicId: DASHBOARD_EPIC_ID,
  hostId: DASHBOARD_HOST_ID,
  dashboardTabId: "work",
});

/** The dashboard's tile in a pane, which the button puts behind another one. */
function PaneWithTile(): ReactNode {
  const [front, setFront] = useState<boolean | null>(null);
  return (
    <>
      <button onClick={() => setFront((was) => was !== true)}>Switch</button>
      {front === null ? null : (
        <TabBodySelectedContext value={front}>
          <TaskDashboardTile
            node={WORK_TILE}
            epicId={DASHBOARD_EPIC_ID}
            viewTabId="view-tab"
          />
        </TabBodySelectedContext>
      )}
    </>
  );
}

it("a sent request is not read again behind another tile, and once when its tile is back", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  await sentRequest(task, { kind: "tab", tabId: "work" });
  const read = vi.fn(() => task.dashboard());
  const { user } = await openDashboard({
    surface: { kind: "elements", elements: <PaneWithTile /> },
    overrides: { ...task.handlers, "host.factory.dashboard.get": read },
  });
  const button = await screen.findByRole("button", { name: "Switch" });
  const switchTile = () => user.click(button);
  // The bar's interval has to begin on the clock this test moves.
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: DASHBOARD_NOW,
  });
  await switchTile();
  await screen.findByTestId("dashboard-request-bar-working");
  const first = read.mock.calls.length;
  await pass(5_000);
  await waitFor(() => expect(read.mock.calls.length).toBe(first + 1));
  await pass(5_000);
  await waitFor(() => expect(read.mock.calls.length).toBe(first + 2));

  await switchTile();
  await pass(60_000);
  expect(read.mock.calls.length).toBe(first + 2);

  await switchTile();
  await waitFor(() => expect(read.mock.calls.length).toBe(first + 3));
});

it("a request that left its draft is read at once, and again until the computer has it as sent", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  const requestId = await madeRequest(task, { kind: "tab", tabId: "work" });
  const chat = { epicId: DASHBOARD_EPIC_ID, chatId: "agent-boot" };
  const read = vi.fn(() => task.dashboard());
  await openDashboard({
    surface: { kind: "tile", dashboardTabId: "work" },
    overrides: { ...task.handlers, "host.factory.dashboard.get": read },
  });
  const drafts = useComposerDraftStore.getState();
  act(() => drafts.setSnapshot(chat, contentWithRequests([requestId]), null));
  await screen.findByTestId("dashboard-request-bar-unsent");
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: DASHBOARD_NOW,
  });
  const before = read.mock.calls.length;

  act(() => drafts.clearDraft(chat));
  await waitFor(() => expect(read.mock.calls.length).toBe(before + 1));
  expect(screen.queryByTestId("dashboard-request-bar-working")).toBeNull();

  task.send(requestId);
  await pass(5_000);
  expect(
    await screen.findByTestId("dashboard-request-bar-working"),
  ).toBeDefined();
});

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The dashboard as its caller holds it: closing takes it off the screen. */
function ClosableDashboard(props: {
  readonly as: "dialog" | "tile";
  readonly task: DashboardChangesHost;
}): ReactNode {
  const [open, setOpen] = useState(true);
  if (props.as === "dialog")
    return (
      <TaskDashboardDialog
        epicId={DASHBOARD_EPIC_ID}
        viewTabId="view-tab"
        hostId={DASHBOARD_HOST_ID}
        client={props.task.client}
        open={open}
        onOpenChange={setOpen}
        initialTabId="work"
        sandboxId={null}
        onSandboxBack={() => undefined}
      />
    );
  return (
    <>
      <button onClick={() => setOpen(false)}>Close</button>
      {open ? (
        <TaskDashboardTile
          node={WORK_TILE}
          epicId={DASHBOARD_EPIC_ID}
          viewTabId="view-tab"
        />
      ) : null}
    </>
  );
}

it.each(["dialog", "tile"] as const)(
  "closing the %s while a request is made cancels it",
  async (as) => {
    const task = createDashboardChangesHost({
      tabs: BUILT_IN_TABS,
      overrides: {},
    });
    const { user } = await openDashboard({
      surface: {
        kind: "elements",
        elements: <ClosableDashboard as={as} task={task} />,
      },
      overrides: task.handlers,
    });
    await user.click(
      await screen.findByRole("button", { name: "Change dashboard" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "What should change" }),
      "Count reviews",
    );
    const release = task.holdWrites();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(task.writes()).toEqual(["create"]));

    await user.click(screen.getByRole("button", { name: "Close" }));
    release();

    await waitFor(() =>
      expect(task.request("request-1").state).toBe("cancelled"),
    );
    expect(draftedRequests(DASHBOARD_EPIC_ID)).toEqual([]);
  },
);

it("closing the dialog without Cancel releases the open task's draft guard", async () => {
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  const { user } = await openDashboard({
    surface: {
      kind: "elements",
      elements: <ClosableDashboard as="dialog" task={task} />,
    },
    overrides: task.handlers,
  });
  await user.click(
    await screen.findByRole("button", { name: "Change dashboard" }),
  );
  await user.type(
    screen.getByRole("textbox", { name: "What should change" }),
    "Count reviews",
  );
  expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(true);

  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.queryByTestId("task-dashboard-dialog")).toBeNull(),
  );
  expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);
});

describe("Escape in a field beside the open form", () => {
  const surfaces = [
    { kind: "dialog", initialTabId: "work" },
    { kind: "tile", dashboardTabId: "work" },
  ] as const;
  const fields = [
    { entry: "Rename tab", name: "Tab name" },
    { entry: "Filter by label", name: "Filter work by label" },
  ];

  it.each(
    surfaces.flatMap((surface) =>
      fields.map((field) => ({ ...field, surface, where: surface.kind })),
    ),
  )("closes “$name” alone in the $where", async ({ entry, name, surface }) => {
    const { onOpenChange, user } = await openDashboard({ surface });
    await user.click(screen.getByRole("button", { name: "Change dashboard" }));
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: entry }));
    await user.click(await screen.findByRole("textbox", { name }));

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("textbox", { name })).toBeNull();
    expect(screen.queryByTestId("dashboard-change-form")).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
