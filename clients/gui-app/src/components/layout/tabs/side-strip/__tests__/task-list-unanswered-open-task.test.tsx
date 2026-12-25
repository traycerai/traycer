import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { HeaderTab } from "@/stores/tabs/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  groupTaskList,
  localEnvironmentId,
  taskListEnvironments,
  TASK_LIST_PERSONAL_ID,
} from "../task-list-grouping";
import { taskListTabRows, useOpenTaskFacts } from "../task-list-tab-rows";

/**
 * Where an open task stands in the task list while the computer that serves
 * its tab has not answered about it: under that computer's group from the
 * start, never under Personal until an answer moves it.
 *
 * The facts are the list's own (`useOpenTaskFacts`) and the rows its own
 * (`taskListTabRows`), grouped as the list groups them; only the cloud
 * listing's pages are stood in for.
 */

/** The computer the task list is read from. */
const LIST_HOST = "host-list";
/** Another computer, which serves the open task's tab. */
const OTHER_HOST = "host-b";
const USER_ID = "user-test";
const TASK_ID = "task-open";
const OPEN_TASKS = [TASK_ID];

const listPage = vi.hoisted(
  (): { tasks: unknown[]; hostId: string | null } => ({
    tasks: [],
    hostId: null,
  }),
);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: listPage.tasks,
    currentUserId: USER_ID,
    hostId: listPage.hostId,
  }),
}));

function listedTask(id: string, home: "cloud" | "local"): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: `Title ${id}`,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home,
  };
}

function epicTab(epicId: string, hostId: string | null): HeaderTab {
  return {
    kind: "epic",
    id: `tab-${epicId}`,
    epicId,
    hostId,
    route: `/epics/${epicId}`,
    name: `Name ${epicId}`,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

/** The sections the task `TASK_ID` ends up under, as the list groups them. */
function sectionKeysOfOpenTask(
  servingHostId: string,
  tab: HeaderTab,
): readonly string[] {
  const serving = new Map([[TASK_ID, servingHostId]]);
  const { result } = renderHook(() => useOpenTaskFacts([TASK_ID], serving));
  const facts = result.current;
  const environments = taskListEnvironments(
    [],
    [
      { hostId: OTHER_HOST, label: "My Mac" },
      { hostId: LIST_HOST, label: "Desk" },
    ],
  );
  const rows = taskListTabRows({
    stripRows: [
      {
        itemId: "item-open",
        stripIndex: 0,
        memberOffset: 0,
      },
    ],
    items: [{ kind: "tab", id: "item-open", tab }],
    facts: facts.byId,
    localHostById: facts.localHostById,
    introDrafts: [],
    newTaskTeamId: null,
    activeItemId: null,
    assistantTaskId: null,
    environments,
    viewerId: USER_ID,
  });
  const model = groupTaskList({
    rows,
    environments,
    viewerId: USER_ID,
    groupBy: "kind",
  });
  return model.environmentSections
    .filter((section) => section.rows.some((row) => row.id === TASK_ID))
    .map((section) => section.key);
}

const PERSONAL_SECTION = TASK_LIST_PERSONAL_ID;

beforeEach(() => {
  listPage.tasks = [];
  listPage.hostId = LIST_HOST;
  useHostLocalTasksStore.setState({
    accountId: null,
    byHost: {},
    cloudTaskIds: {},
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

describe("an open task whose serving computer has not answered about it", () => {
  it("is under that computer's group, not Personal, when it is served by a computer other than the list's", () => {
    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      localEnvironmentId(OTHER_HOST),
    ]);
  });

  it("is under Personal when it is served by the list's own computer, which the listing speaks for", () => {
    expect(sectionKeysOfOpenTask(LIST_HOST, epicTab(TASK_ID, null))).toEqual([
      PERSONAL_SECTION,
    ]);
  });

  it("is Shared when the cloud listing carries no canonical Personal owner", () => {
    listPage.tasks = [listedTask(TASK_ID, "cloud")];
    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      "shared",
    ]);
  });

  it("is not on a computer once something trusted has said it is in the cloud", () => {
    useHostLocalTasksStore.getState().markCloud(USER_ID, [TASK_ID]);
    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      PERSONAL_SECTION,
    ]);
  });

  it("is not on a computer when its serving computer answered that it is not kept only there", () => {
    useHostLocalTasksStore.getState().report(USER_ID, OTHER_HOST, {
      [TASK_ID]: { row: null, local: false, ownerAnswered: true },
    });
    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      PERSONAL_SECTION,
    ]);
  });

  it("is under Personal while the listing has not loaded, though its tab is served by a computer", () => {
    listPage.hostId = null;

    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      PERSONAL_SECTION,
    ]);
  });

  it("is under Personal once the listing has loaded from the computer that serves its tab, with no row for it: the list's own computer speaks", () => {
    listPage.hostId = OTHER_HOST;

    expect(sectionKeysOfOpenTask(OTHER_HOST, epicTab(TASK_ID, null))).toEqual([
      PERSONAL_SECTION,
    ]);
  });

  it("keeps what the listing last said of a task kept only on the list's computer for that computer alone", () => {
    listPage.tasks = [listedTask(TASK_ID, "local")];
    const { result, rerender } = renderHook(
      ({ serving }) => useOpenTaskFacts(OPEN_TASKS, serving),
      { initialProps: { serving: new Map([[TASK_ID, LIST_HOST]]) } },
    );
    listPage.tasks = [];
    rerender({ serving: new Map([[TASK_ID, LIST_HOST]]) });
    expect(result.current.byId.get(TASK_ID)?.localHostId).toBe(LIST_HOST);

    rerender({ serving: new Map([[TASK_ID, OTHER_HOST]]) });
    expect(result.current.byId.has(TASK_ID)).toBe(false);
  });
});
