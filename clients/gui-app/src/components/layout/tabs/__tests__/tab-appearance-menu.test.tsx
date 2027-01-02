import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
  PermissionDto,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TabAppearanceMenu } from "../tab-appearance-menu";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  ACME,
  activeHostId,
  moveHarness,
  NORTH,
  organizationFixture,
  resetMoveHarness,
} from "./task-menu-test-support";
import {
  directHistoryGrant,
  organizationHistoryGrant,
  taskContextsAt14,
  type TaskContextScenarioAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

interface OrganizationFixtureState {
  organization: OrganizationContextValue | null;
  readonly listeners: Set<() => void>;
  loadTaskContext: Mock<() => Promise<GetTaskContextsResponse>>;
}

vi.mock("@/components/task-bots/task-type-menu", () => ({
  TaskTypeMenu: () => <div data-testid="stub-task-type-menu" />,
}));

const navigation = vi.hoisted(() => ({ navigate: vi.fn(), open: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigation.navigate,
}));
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: navigation.open,
}));
vi.mock("@/lib/commands/actions/new-epic", () => ({
  openNewEpicIntent: () => ({ kind: "new-epic" }),
}));
const organizationState = vi.hoisted((): OrganizationFixtureState => ({
  organization: null,
  listeners: new Set(),
  loadTaskContext: vi.fn<() => Promise<GetTaskContextsResponse>>(),
}));
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", async () => {
  const support = await import("./task-menu-test-support");
  return {
    useEpicGetTaskContexts: support.taskContextsHookFrom(() =>
      organizationState.loadTaskContext(),
    ),
  };
});
vi.mock("@/hooks/task-move/use-task-move-teams", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-teams")
  >()),
  useTaskMoveTeams: () => moveHarness.teams,
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useSendTaskMoveRequest: () => ({ sending: false }),
  useTaskMoveAvailable: (taskId: string | null) =>
    taskId === null ? false : moveHarness.available,
}));

const TAB: HeaderTab = {
  kind: "epic",
  id: "tab-a",
  epicId: "epic-a",
  hostId: null,
  route: "/epics/epic-a",
  name: "Alpha",
  icon: null,
  canClose: true,
  canDuplicate: false,
  canOpenInNewWindow: false,
};

function PublishedOrganization(props: { readonly children: ReactNode }) {
  const organization = useSyncExternalStore(
    (listener) => {
      organizationState.listeners.add(listener);
      return () => organizationState.listeners.delete(listener);
    },
    () => organizationState.organization,
  );
  return (
    <OrganizationContext value={organization}>
      {props.children}
    </OrganizationContext>
  );
}

function renderMenu(): void {
  renderMenuFor(TAB);
}

function renderMenuFor(tab: HeaderTab): void {
  render(
    <QueryClientProvider client={queryClient}>
      <PublishedOrganization>
        <ContextMenu open>
          <ContextMenuTrigger>Open</ContextMenuTrigger>
          <ContextMenuContent>
            <TabAppearanceMenu tab={tab} />
          </ContextMenuContent>
        </ContextMenu>
      </PublishedOrganization>
    </QueryClientProvider>,
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
const OWN_LABEL: LabelDefinition = {
  ownerId: "user-1",
  labelId: "mine",
  kind: "custom",
  systemKey: null,
  name: "Mine",
  color: "#112233",
  version: "0",
};

/** The account's view: it has a label, and the task's labels have loaded. */
function accountView(): OrganizationView {
  return {
    catalog: [OWN_LABEL],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: { "epic-a": { labels: [], removed: [] } },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

function labelsCanEdit(): boolean {
  fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
  return !screen
    .getByRole("menuitemcheckbox", { name: "Mine" })
    .hasAttribute("disabled");
}

function publishOrganization(next: OrganizationContextValue): void {
  act(() => {
    organizationState.organization = next;
    for (const listener of organizationState.listeners) listener();
  });
}

/** Tasks the signed-in account (`user-1`) created, which it may label. */
function personalTaskContextScenarios(
  taskIds: readonly string[],
): TaskContextScenarioAt14[] {
  return taskIds.map((taskId) => ({
    kind: "cloud-found",
    taskId,
    title: "Alpha",
    grant: directHistoryGrant("owner", "user-1"),
    recentAt: undefined,
    pinned: false,
  }));
}

function taskContextsResponse(
  scenarios: readonly TaskContextScenarioAt14[],
): GetTaskContextsResponse {
  return taskContextsAt14(
    scenarios.map((scenario) => scenario.taskId),
    scenarios,
  );
}

/** A task with no context answer the host can authorize for this account. */
function unresolvedTaskContextsResponse(
  found: readonly string[],
): GetTaskContextsResponse {
  return taskContextsResponse(
    found.map((taskId) => ({
      kind: "unknown",
      taskId,
      reason: "not-found-or-not-permitted",
    })),
  );
}

/** The menu's rows that every task tab gets, whatever its lookup says. */
function expectAccountMenu(): void {
  expect(screen.getByRole("menuitem", { name: "Labels" })).toBeTruthy();
  expect(
    screen.queryByRole("menuitem", { name: "Task appearance" }),
  ).toBeNull();
  expect(screen.queryByText("Tab appearance")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Retry/i })).toBeNull();
}

describe("tab appearance controls", () => {
  beforeEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useTabsStore.setState({
      items: [
        {
          kind: "tab",
          id: "tab:epic:tab-a",
          ref: { kind: "epic", id: "tab-a" },
        },
      ],
      stripOrder: [{ kind: "epic", id: "tab-a" }],
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    organizationState.loadTaskContext.mockReset();
    activeHostId.mockReturnValue("host-1");
    resetMoveHarness();
    useTaskMoveDialogStore.setState(
      useTaskMoveDialogStore.getInitialState(),
      true,
    );
  });
  afterEach(() => {
    // Unmount first: a menu still mounted can start a lookup in the cleared
    // cache, which the next test would then join.
    cleanup();
    organizationState.organization = null;
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    queryClient.clear();
  });

  it("shows retry for task-context errors and restores authorized controls after recovery", async () => {
    organizationState.organization = organizationFixture(accountView());
    let resolveRecovery: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    const recovery = new Promise<GetTaskContextsResponse>((resolve) => {
      resolveRecovery = resolve;
    });
    organizationState.loadTaskContext
      .mockRejectedValueOnce(new Error("task context failed"))
      .mockImplementationOnce(() => recovery);
    const refetchQueries = vi.spyOn(queryClient, "refetchQueries");
    renderMenu();

    const retry = await screen.findByRole("menuitem", {
      name: /Couldn't load task organization\. Retry/i,
    });
    expect(screen.queryByText("Tab appearance")).toBeNull();

    fireEvent.click(retry);
    expect(refetchQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.epicTaskContexts("host-1", "user-1", ["epic-a"]),
      exact: true,
      type: "active",
    });
    await waitFor(() =>
      expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      resolveRecovery(
        taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
      );
      await recovery;
    });
    expect(
      await screen.findByRole("menuitem", { name: "Labels" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Retry/i })).toBeNull();
    refetchQueries.mockRestore();
  });

  it("keeps Labels beside Retry when the task's details fail to load, with nothing editable", async () => {
    const mine = {
      ownerId: "user-1",
      labelId: "mine",
      kind: "custom",
      systemKey: null,
      name: "Mine",
      color: "#112233",
      version: "0",
    } as const;
    organizationState.organization = organizationFixture({
      ...accountView(),
      catalog: [mine],
      taskLabels: { "epic-a": { labels: [], removed: [] } },
    });
    organizationState.loadTaskContext.mockRejectedValue(
      new Error("task context failed"),
    );
    renderMenu();
    await screen.findByRole("menuitem", {
      name: /Couldn't load task organization\. Retry/i,
    });

    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(
      screen.queryByRole("menuitemcheckbox", { name: /Factory/ }),
    ).toBeNull();
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Mine" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(labelsCanEdit()).toBe(false);
  });

  describe("the account's labels, whatever the task's lookup says", () => {
    const stripBatchKey = (userId: string) =>
      hostQueryKeys.epicTaskContexts("host-1", userId, ["epic-a", "epic-b"]);

    beforeEach(() => {
      activeHostId.mockReturnValue("host-1");
      organizationState.organization = organizationFixture(accountView());
      organizationState.loadTaskContext.mockReturnValue(
        new Promise<GetTaskContextsResponse>(() => undefined),
      );
    });

    // The batch is a different cache entry from the tab's own lookup. A render
    // while the own lookup is pending (here the organization view loading)
    // must find it; the compiled memo kept the stand-in empty until the own
    // lookup answered.
    it("picks up a batch that lands while the tab's own lookup is still pending", () => {
      organizationState.organization = organizationFixture(undefined);
      renderMenu();
      expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();

      act(() => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
      });
      publishOrganization(
        organizationFixture({
          catalog: [],
          groups: { version: "0", groups: [], memberships: [] },
          appearances: [],
          taskLabels: {},
          ready: true,
          authenticationRequired: false,
          pending: [],
          failures: [],
        }),
      );

      expect(screen.getByRole("menuitem", { name: "Labels" })).toBeTruthy();
    });

    it("offers the account's labels, editable, to a task whose lookup says it is still local-homed", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
          ...personalTaskContextScenarios(["epic-b"]),
        ]),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(true);
    });

    it("disables label edits while the host cannot take organization commands, and enables them when it can", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );

      // The view is present, so the rows stay on screen with the account's
      // cached labels; only the right to change them is withdrawn.
      organizationState.organization = {
        ...organizationFixture(accountView()),
        supported: false,
      };
      renderMenu();
      expect(labelsCanEdit()).toBe(false);

      publishOrganization(organizationFixture(accountView()));
      expect(labelsCanEdit()).toBe(true);
    });

    it("offers the same menu to a task whose lookup has not answered", () => {
      renderMenu();

      expectAccountMenu();
    });

    it("shows the organization controls at once from a batch another surface cached", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

      expectAccountMenu();
      expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(1);
    });

    it("takes a task's own answer over the cached batch's when it comes: local-homed means the account's own task", async () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        unresolvedTaskContextsResponse(["epic-a", "epic-b"]),
      );
      let answerOwnLookup: (response: GetTaskContextsResponse) => void = () =>
        undefined;
      const ownLookup = new Promise<GetTaskContextsResponse>((resolve) => {
        answerOwnLookup = resolve;
      });
      organizationState.loadTaskContext.mockReturnValue(ownLookup);
      renderMenu();
      expect(labelsCanEdit()).toBe(false);

      await act(async () => {
        answerOwnLookup(
          taskContextsResponse([
            {
              kind: "local-home-found",
              taskId: "epic-a",
              title: "Alpha",
              userId: "user-1",
              recentAt: 1,
              pinned: false,
            },
          ]),
        );
        await ownLookup;
      });

      await waitFor(() => expect(labelsCanEdit()).toBe(true));
      expectAccountMenu();
    });

    // A task deleted (or no longer visible) since the strip's batch was cached
    // must not keep editing rights once the tab's own, fresher lookup says so.
    // It keeps its menu: the labels are the account's, not the task's.
    const unresolvedScenarios = [
      { kind: "confirmed-absent", taskId: "epic-a" },
      {
        kind: "unknown",
        taskId: "epic-a",
        reason: "not-found-or-not-permitted",
      },
    ] as const satisfies readonly TaskContextScenarioAt14[];
    it.each(unresolvedScenarios)(
      "keeps the menu but drops the stand-in's editing rights when the tab's own lookup settles as $kind",
      async (scenario) => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
        let answerOwnLookup: (response: GetTaskContextsResponse) => void = () =>
          undefined;
        const ownLookup = new Promise<GetTaskContextsResponse>((resolve) => {
          answerOwnLookup = resolve;
        });
        organizationState.loadTaskContext.mockReturnValue(ownLookup);
        renderMenu();
        expect(labelsCanEdit()).toBe(true);

        await act(async () => {
          answerOwnLookup(taskContextsResponse([scenario]));
          await ownLookup;
        });

        await waitFor(() => expect(labelsCanEdit()).toBe(false));
        expectAccountMenu();
      },
    );

    it.each(unresolvedScenarios)(
      "does not bring the stand-in's editing rights back while the tab's own lookup refetches after settling as $kind",
      async (scenario) => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
        // The first answer settles the lookup; every later call stays in
        // flight, which is what a background refetch looks like to the menu.
        organizationState.loadTaskContext
          .mockResolvedValueOnce(taskContextsResponse([scenario]))
          .mockReturnValue(
            new Promise<GetTaskContextsResponse>(() => undefined),
          );
        renderMenu();
        await waitFor(() => expect(labelsCanEdit()).toBe(false));
        const ownLookupKey = hostQueryKeys.epicTaskContexts(
          "host-1",
          "user-1",
          ["epic-a"],
        );

        act(() => {
          void queryClient.refetchQueries({
            queryKey: ownLookupKey,
            exact: true,
          });
        });

        await waitFor(() =>
          expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(2),
        );
        expect(queryClient.isFetching({ queryKey: ownLookupKey })).toBe(1);
        expect(labelsCanEdit()).toBe(false);
        expectAccountMenu();
      },
    );

    it("keeps the menu, view-only, when the cached batch did not resolve the task", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(personalTaskContextScenarios(["epic-b"])),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("does not let a batch cached for another account grant editing rights", () => {
      queryClient.setQueryData(
        stripBatchKey("user-2"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    // Hosts can disagree about a task (whether it is local-homed, who can
    // edit it), so only the host this tab's own lookup asks may stand in for it.
    it("does not let a batch cached for another host grant editing rights", () => {
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-2", "user-1", [
          "epic-a",
          "epic-b",
        ]),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("takes the tab's own host's answer when another host's batch disagrees", () => {
      // Cached first, so a lookup that ignored the host would meet it first.
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-2", "user-1", [
          "epic-a",
          "epic-b",
        ]),
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
          ...personalTaskContextScenarios(["epic-b"]),
        ]),
      );
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        unresolvedTaskContextsResponse(["epic-a", "epic-b"]),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("keeps the account menu and disables label edits when the client has no host", () => {
      activeHostId.mockReturnValue(null);
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });
  });

  describe("the Labels submenu of a task tab", () => {
    const MINE = {
      ownerId: "user-1",
      labelId: "mine",
      kind: "custom",
      systemKey: null,
      name: "Mine",
      color: "#112233",
      version: "0",
    } as const;
    const TEAMS = {
      ...MINE,
      ownerId: "team-1",
      labelId: "teams",
      name: "Teams",
    };

    function labelsMenu(): OrganizationContextValue {
      const view = accountView();
      const organization = organizationFixture({
        ...view,
        catalog: [MINE, TEAMS],
        taskLabels: {
          "epic-a": {
            labels: [],
            removed: [],
          },
        },
      });
      organizationState.organization = organization;
      organizationState.loadTaskContext.mockResolvedValue(
        taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
      );
      return organization;
    }

    it("lists only the labels of the task's catalog", () => {
      labelsMenu();
      renderMenu();

      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

      const names = Array.from(
        document.querySelectorAll('[role^="menuitem"]'),
        (item) => item.textContent,
      );
      expect(names.filter((name) => ["Mine", "Teams"].includes(name))).toEqual([
        "Mine",
      ]);
    });

    it("gives a task of the account's own computer New label and the pencils before the host holds a label entry for it, and sends create, then attach", async () => {
      const randomUuid = vi
        .spyOn(crypto, "randomUUID")
        .mockReturnValue("00000000-0000-4000-8000-000000000001");
      onTestFinished(() => {
        randomUuid.mockRestore();
      });
      // The host keeps no label entry for a task still on its owner's computer.
      const organization = organizationFixture({
        ...accountView(),
        taskLabels: {},
      });
      const command = vi.spyOn(organization, "command");
      organizationState.organization = organization;
      organizationState.loadTaskContext.mockResolvedValue(
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
        ]),
      );
      const user = userEvent.setup();
      renderMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

      await user.click(
        await screen.findByRole("button", { name: "New label" }),
      );

      expect(screen.getByRole("button", { name: "Edit Mine" })).toBeTruthy();
      expect(
        screen
          .getByRole("menuitemcheckbox", { name: "Mine" })
          .hasAttribute("disabled"),
      ).toBe(true);
      await user.type(
        screen.getByRole("textbox", { name: "Name of the new label" }),
        "Chores{Enter}",
      );
      expect(command.mock.calls.map(([action]) => action)).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: "00000000-0000-4000-8000-000000000001",
            name: "Chores",
            color: "#8ab4f8",
          },
        },
        {
          kind: "labels",
          taskId: "epic-a",
          operations: [
            {
              operation: "attach",
              labelId: "00000000-0000-4000-8000-000000000001",
            },
          ],
        },
      ]);
    });
  });

  it("ignores the group and the appearance an older host still sends", async () => {
    organizationState.organization = organizationFixture({
      ...accountView(),
      groups: {
        version: "0",
        groups: [
          { groupId: "work", name: "Work", color: "#81c995", position: 0 },
        ],
        memberships: [{ taskId: "epic-a", groupId: "work", position: 0 }],
      },
      appearances: [
        { taskId: "epic-a", version: "0", color: "#fdd663", icon: "AB" },
      ],
    });
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    renderMenu();

    expect(
      await screen.findByRole("menuitem", { name: "Labels" }),
    ).toBeTruthy();
    for (const name of [
      "Task appearance",
      "Add to group",
      "Move to group",
      "Edit group…",
    ]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.queryByLabelText("Icon")).toBeNull();
  });

  it("omits Type from the task tab right-click menu while keeping Labels available", async () => {
    organizationState.organization = organizationFixture(accountView());
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    renderMenu();
    expect(
      await screen.findByRole("menuitem", { name: "Labels" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("stub-task-type-menu")).toBeNull();
  });

  describe("Move to…", () => {
    /**
     * The task's lookup already cached: the menu reads it at first paint, and
     * the same answer comes back from the refetch.
     */
    function cacheTaskAnswer(response: GetTaskContextsResponse): void {
      organizationState.organization = organizationFixture(accountView());
      organizationState.loadTaskContext.mockResolvedValue(response);
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-1", "user-1", ["epic-a"]),
        response,
      );
    }

    function cloudTask(grant: PermissionDto): GetTaskContextsResponse {
      return taskContextsResponse([
        {
          kind: "cloud-found",
          taskId: "epic-a",
          title: "Alpha",
          grant,
          recentAt: undefined,
          pinned: false,
        },
      ]);
    }

    const ownTask = () => cloudTask(directHistoryGrant("owner", "user-1"));
    const teamTask = () =>
      cloudTask(organizationHistoryGrant("owner", ACME.teamId, "user-2"));

    const moveItem = (): HTMLElement | null =>
      screen.queryByRole("menuitem", { name: "Move to…" });

    it("opens the overview for the right-clicked tab's task and leaves the active tab alone", async () => {
      useTabsStore.setState({
        items: ["tab-a", "tab-b"].map((id) => ({
          kind: "tab" as const,
          id: `tab:epic:${id}`,
          ref: { kind: "epic" as const, id },
        })),
        stripOrder: [
          { kind: "epic", id: "tab-a" },
          { kind: "epic", id: "tab-b" },
        ],
        activeItemId: "tab:epic:tab-a",
      });
      const before = useTabsStore.getState();
      organizationState.organization = organizationFixture(accountView());
      organizationState.loadTaskContext.mockResolvedValue(
        taskContextsResponse([
          {
            kind: "cloud-found",
            taskId: "epic-b",
            title: "Before the rename",
            grant: directHistoryGrant("owner", "user-1"),
            recentAt: undefined,
            pinned: false,
          },
        ]),
      );
      const user = userEvent.setup();
      renderMenuFor({
        ...TAB,
        id: "tab-b",
        epicId: "epic-b",
        route: "/epics/epic-b",
        name: "Bravo",
      });

      await user.click(
        await screen.findByRole("menuitem", { name: "Move to…" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: NORTH.name }),
      );

      expect(useTaskMoveDialogStore.getState().target).toEqual({
        taskId: "epic-b",
        taskTitle: "Bravo",
        environmentId: NORTH.environmentId,
        teamName: NORTH.name,
        inBackground: true,
      });
      expect(useTabsStore.getState().activeItemId).toBe(before.activeItemId);
      expect(useTabsStore.getState().items).toEqual(before.items);
    });

    it("is offered on a task the person created", () => {
      cacheTaskAnswer(ownTask());
      renderMenu();

      expect(moveItem()).not.toBeNull();
    });

    it("is not offered on a task shared with the person as an editor", () => {
      cacheTaskAnswer(cloudTask(directHistoryGrant("editor", "user-2")));
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("offers a team's task to an Admin of that team, with Personal and A person…", async () => {
      moveHarness.teams = {
        ...moveHarness.teams,
        adminOf: new Set([ACME.teamId]),
      };
      cacheTaskAnswer(teamTask());
      renderMenu();

      const user = userEvent.setup();
      await waitFor(() =>
        expect(moveItem()?.getAttribute("aria-disabled")).not.toBe("true"),
      );
      await user.click(screen.getByRole("menuitem", { name: "Move to…" }));

      expect(
        await screen.findByRole("menuitem", { name: "Personal" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("menuitem", { name: "A person…" }));
      expect(useTaskMoveDialogStore.getState().requestTarget).toMatchObject({
        taskId: "epic-a",
        inBackground: true,
      });
    });

    it("is not offered on a team's task to an Editor of that team", () => {
      cacheTaskAnswer(teamTask());
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is not offered on a task still on this computer", () => {
      cacheTaskAnswer(
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
        ]),
      );
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is not offered on a phase", () => {
      const phase: ListTaskLight = {
        epic: null,
        phase: {
          light: {
            id: "epic-a",
            title: "Alpha",
            userQuery: "",
            phaseLength: 1,
            status: "active",
            createdAt: 1,
            updatedAt: 1,
            createdBy: "user-1",
            version: "1",
          },
          permission: directHistoryGrant("owner", "user-1"),
          repos: [],
          workspaces: [],
          roomInfo: null,
        },
        pinned: false,
      };
      cacheTaskAnswer({
        tasks: { "epic-a": { status: "found", task: phase } },
        localHomedTaskIds: [],
      });
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is not offered on an open task whose cloud copy was deleted with local edits kept", () => {
      onTestFinished(coolAllEpics);
      warmEpic("epic-a", []);
      const handle = __getOpenEpicRegistryForTests().peek("epic-a");
      if (handle === null) throw new Error("epic-a is not warm");
      act(() => {
        handle.store.setState({
          durabilityPauseReason: "orphaned-local-edits-after-cloud-delete",
        });
      });
      cacheTaskAnswer(ownTask());
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is not offered when the server allows no new move", () => {
      moveHarness.available = false;
      cacheTaskAnswer(ownTask());
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is offered when the computer cannot organize tasks", async () => {
      organizationState.organization = {
        ...organizationFixture(accountView()),
        supported: false,
      };
      organizationState.loadTaskContext.mockResolvedValue(ownTask());
      renderMenu();

      expect(
        await screen.findByRole("menuitem", { name: "Move to…" }),
      ).toBeTruthy();
    });

    it("is not offered, and the task is not looked up, while the sign-in is unverified, whatever is cached", () => {
      cacheTaskAnswer(ownTask());
      useAuthStore.setState({ status: "unverified" });
      organizationState.organization = {
        ...organizationFixture(accountView()),
        supported: false,
      };
      renderMenu();

      expect(organizationState.loadTaskContext).not.toHaveBeenCalled();
      expect(moveItem()).toBeNull();
    });

    it("is not offered while the app's account is not the one the host answers for", () => {
      cacheTaskAnswer(ownTask());
      useAuthStore.setState({
        contextMetadata: { userId: "user-2", username: "user-2" },
      });
      renderMenu();

      expect(moveItem()).toBeNull();
    });

    it("is disabled while the task's lookup is on its way again, then enabled", async () => {
      const refetch = Promise.withResolvers<GetTaskContextsResponse>();
      cacheTaskAnswer(ownTask());
      organizationState.loadTaskContext.mockReturnValue(refetch.promise);
      renderMenu();

      expect(moveItem()?.getAttribute("aria-disabled")).toBe("true");

      refetch.resolve(ownTask());
      await waitFor(() =>
        expect(
          screen
            .getByRole("menuitem", { name: "Move to…" })
            .getAttribute("aria-disabled"),
        ).not.toBe("true"),
      );
    });

    it("is disabled on the strip's answer while the task's own lookup cannot run", () => {
      moveHarness.computerReachable = false;
      organizationState.organization = organizationFixture(accountView());
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-1", "user-1", [
          "epic-a",
          "epic-b",
        ]),
        ownTask(),
      );
      renderMenu();

      expect(
        screen
          .getByRole("menuitem", { name: "Move to…" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("is withdrawn when looking the task up again fails", async () => {
      const refetch = Promise.withResolvers<GetTaskContextsResponse>();
      cacheTaskAnswer(ownTask());
      organizationState.loadTaskContext.mockReturnValue(refetch.promise);
      renderMenu();
      expect(moveItem()).not.toBeNull();

      refetch.reject(new Error("task context failed"));

      await waitFor(() => expect(moveItem()).toBeNull());
    });
  });
});
