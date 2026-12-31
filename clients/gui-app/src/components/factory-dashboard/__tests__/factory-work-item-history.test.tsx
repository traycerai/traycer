import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HostWorkItemsReadResponseV11,
  WorkItemReport,
} from "@traycer/protocol/host/factory-dashboard";
import {
  DASHBOARD_EPIC_ID,
  workItemAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  OLDER_WORK_ANSWERS,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import {
  OTHER_TASK_ID,
  READABLE_ELSEWHERE,
  titlesByTask,
  UNANSWERED_ELSEWHERE,
} from "./work-answers";
import {
  renderWorkDashboard,
  setWorkingAgents,
} from "./work-dashboard-harness";

/** The shared task, its history answers changed as `change` says. */
function renderHistory(
  change: (
    answer: HostWorkItemsReadResponseV11,
  ) => HostWorkItemsReadResponseV11,
  onAskTitle: (taskId: string) => void,
) {
  return renderWorkDashboard({
    age: "current",
    tabs: BUILT_IN_TABS,
    overrides: {
      ...titlesByTask(onAskTitle),
      "host.work.items.read": ({ itemId }) => change(workItemAnswer(itemId)),
    },
  });
}

function renderShared() {
  return renderHistory(
    (answer) => answer,
    () => undefined,
  );
}

function renderReport(
  report: Partial<WorkItemReport>,
  onAskTitle: (taskId: string) => void,
) {
  return renderHistory(
    (answer) => ({
      ...answer,
      reports: (answer.reports ?? []).map((entry) => ({ ...entry, ...report })),
    }),
    onAskTitle,
  );
}

/** An item whose result is an artifact the agent named by its path. */
function artifactItem(itemId: string): HostWorkItemsReadResponseV11 {
  const answer = workItemAnswer(itemId);
  return {
    ...answer,
    item: {
      ...answer.item,
      kind: "artifact",
      result: {
        type: "artifact",
        path: `.traycer/epics/${DASHBOARD_EPIC_ID}/artifacts/notes`,
      },
    },
  };
}

const NOTES: ArtifactProjection = {
  id: "notes",
  kind: "spec",
  title: "Notes",
  folderName: "notes",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
};

async function openByDefects(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "1 open" }));
  return history();
}

async function history(): Promise<HTMLElement> {
  const region = await screen.findByTestId("factory-work-item-history");
  await within(region).findByRole("list");
  return region;
}

function steps(region: HTMLElement): string[] {
  return within(region)
    .getAllByTestId("factory-work-item-step")
    .map((step) => step.textContent);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a work item's history", () => {
  it("opens from the open count with who reported what, and that it is not fixed", async () => {
    renderShared();
    const region = await openByDefects();

    await waitFor(() =>
      expect(steps(region)).toEqual([
        expect.stringContaining("Delivered by Sandbox settings"),
        expect.stringContaining("Revised 3 times"),
        expect.stringContaining("Defect reported by Reviews"),
      ]),
    );
    expect(
      within(region).getByTestId("factory-work-item-reason").textContent,
    ).toBe(
      "After a restart, the picker forgets the computer you chose and shows the sandbox instead.",
    );
    expect(
      within(region).getByTestId("factory-work-item-now").textContent,
    ).toContain("Not fixed yet.");
  });

  it("says in which revision a defect was fixed", async () => {
    renderShared();
    fireEvent.click(
      await screen.findByRole("button", { name: "Rename a sandbox in place" }),
    );
    const region = await history();

    expect(steps(region).at(-1)).toContain("in revision 1");
    expect(steps(region).at(-1)).toContain("Fixed");
  });

  it.each([
    ["markup", "<b>bold</b> **stars** [link](https://example.com)"],
    ["10,000 characters", "x".repeat(10_000)],
  ])("shows a reason of %s letter for letter", async (_name, reason) => {
    renderReport({ reason }, () => undefined);
    const region = await openByDefects();
    const shown = within(region).getByTestId("factory-work-item-reason");

    expect(shown.textContent).toBe(reason);
    expect(shown.children).toHaveLength(0);
  });

  it("names another task's reporter that can be read, and opens its chat there", async () => {
    const { answered, navigate, onOpenChange } = renderReport(
      {
        reporter: {
          epicId: OTHER_TASK_ID,
          agentId: READABLE_ELSEWHERE.agentId,
          kind: "bot",
        },
      },
      () => undefined,
    );
    const region = await openByDefects();
    await answered();
    expect(steps(region).at(-1)).toContain(
      `Defect reported by ${READABLE_ELSEWHERE.title}`,
    );

    fireEvent.click(
      within(region).getByRole("button", { name: "Open the report in chat" }),
    );

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(navigate.mock.calls).toMatchObject([
      [
        {
          params: { epicId: OTHER_TASK_ID },
          search: { focusArtifactId: READABLE_ELSEWHERE.agentId },
        },
      ],
    ]);
  });

  it.each([
    ["may not be read", "agent-private"],
    ["is still on its way", UNANSWERED_ELSEWHERE],
  ])(
    "opens the report of another task's agent whose title %s",
    async (_name, agentId) => {
      const asked: string[] = [];
      const { navigate } = renderReport(
        { reporter: { epicId: OTHER_TASK_ID, agentId, kind: "bot" } },
        (taskId) => asked.push(taskId),
      );
      const region = await openByDefects();
      await waitFor(() => expect(asked).toContain(OTHER_TASK_ID));

      expect(steps(region).at(-1)).toContain("Defect reported by another task");
      fireEvent.click(
        within(region).getByRole("button", { name: "Open the report in chat" }),
      );
      expect(navigate.mock.calls).toMatchObject([
        [
          {
            params: { epicId: OTHER_TASK_ID },
            search: { focusArtifactId: agentId },
          },
        ],
      ]);
    },
  );

  it("has no way to the chat of a reporter it is not told", async () => {
    const { answered } = renderReport(
      { reporter: { epicId: null, agentId: null, kind: "bot" } },
      () => undefined,
    );
    const region = await openByDefects();
    await answered();

    expect(steps(region).at(-1)).toContain("Defect reported by another task");
    expect(within(region).queryByTestId("factory-open-report")).toBeNull();
  });

  it("opens the chat of this task's agent that reported", async () => {
    const { viewTabId, onOpenChange } = renderShared();
    const region = await openByDefects();

    fireEvent.click(
      within(region).getByRole("button", { name: "Open the report in chat" }),
    );

    expect(onOpenChange).toHaveBeenCalledWith(false);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    expect(Object.values(canvas?.tilesByInstanceId ?? {})).toContainEqual(
      expect.objectContaining({ type: "chat", id: "agent-reviews" }),
    );
  });

  it("says the agent is working only while it is", async () => {
    renderHistory(
      (answer) => ({
        ...answer,
        item: { ...answer.item, status: "revising" },
      }),
      () => undefined,
    );
    const region = await openByDefects();
    expect(
      within(region).queryByTestId("factory-work-item-at-work"),
    ).toBeNull();

    act(() => setWorkingAgents(["agent-settings"], DASHBOARD_EPIC_ID));

    await waitFor(() =>
      expect(
        within(region).getByTestId("factory-work-item-at-work").textContent,
      ).toBe(" Sandbox settings is working on it."),
    );
  });

  it("says another task's agent is at work as another task", async () => {
    renderHistory(
      (answer) => ({
        ...answer,
        item: {
          ...answer.item,
          status: "revising",
          producer: {
            ...answer.item.producer,
            epicId: OTHER_TASK_ID,
            agentId: UNANSWERED_ELSEWHERE,
          },
        },
      }),
      () => undefined,
    );
    const region = await openByDefects();

    act(() => setWorkingAgents([UNANSWERED_ELSEWHERE], OTHER_TASK_ID));

    await waitFor(() =>
      expect(
        within(region).getByTestId("factory-work-item-at-work").textContent,
      ).toBe(" Another task is working on it."),
    );
  });

  it("says an artifact is gone, not that it failed, when the task no longer has it", async () => {
    const failed = vi.spyOn(toast, "error");
    renderWorkDashboard({
      age: "current",
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.work.items.read": ({ itemId }) => artifactItem(itemId),
        "epic.resolveArtifactByPath": () => ({ artifact: null }),
      },
    });
    const region = await openByDefects();

    fireEvent.click(
      within(region).getByRole("button", { name: "Open artifact" }),
    );

    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith(
        "This artifact is no longer in the task.",
      ),
    );
  });

  it("drops an artifact's late answer once its dashboard closed", async () => {
    const failed = vi.spyOn(toast, "error");
    const { promise: lookup, resolve: answer } = Promise.withResolvers<{
      readonly artifact: null;
    }>();
    const { answered } = renderWorkDashboard({
      age: "current",
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.work.items.read": ({ itemId }) => artifactItem(itemId),
        "epic.resolveArtifactByPath": () => lookup,
      },
    });
    const region = await openByDefects();
    fireEvent.click(
      within(region).getByRole("button", { name: "Open artifact" }),
    );

    cleanup();
    answer({ artifact: null });
    await answered();

    expect(failed).not.toHaveBeenCalled();
  });

  it("opens a late artifact without closing the dashboard opened since", async () => {
    const { answered, onOpenChange, reopen, session, viewTabId } =
      renderWorkDashboard({
        age: "current",
        tabs: BUILT_IN_TABS,
        overrides: {
          "host.work.items.read": ({ itemId }) => artifactItem(itemId),
          "epic.resolveArtifactByPath": () => ({
            artifact: { artifactId: "notes", kind: "spec" },
          }),
        },
      });
    const region = await openByDefects();
    fireEvent.click(
      within(region).getByRole("button", { name: "Open artifact" }),
    );
    await answered();

    reopen();
    act(() => {
      session.store.setState({
        artifacts: { allIds: ["notes"], byId: { notes: NOTES } },
      });
    });

    const { tilesByInstanceId } =
      useEpicCanvasStore.getState().canvasByTabId[viewTabId] ?? {};
    expect(Object.values(tilesByInstanceId ?? {})).toEqual([
      expect.objectContaining({ id: "notes" }),
    ]);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("shows the history without reasons on an older computer", async () => {
    renderWorkDashboard({
      age: "older",
      tabs: BUILT_IN_TABS,
      overrides: OLDER_WORK_ANSWERS,
    });
    const region = await openByDefects();

    expect(steps(region).at(-1)).toContain("Defect reported");
    expect(within(region).queryByTestId("factory-work-item-reason")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
