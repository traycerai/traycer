import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { TaskHoverCard } from "../task-hover-card";
import { TaskList } from "../task-list";
import { taskListEnvironments } from "../task-list-grouping";

import {
  HOST_A,
  PERSONAL,
  TEAM,
  VIEWER,
  controller,
  epicTab,
  inTeam,
  mine,
  openTabs,
  resetWorld,
  sharedWithMe,
  world,
} from "./task-list-sections-world";

/**
 * A task's hover card draws, under its name, the environment it is in and
 * its custom labels, each only when there is something to show. Whether the
 * card names an environment is the list's call: the person has more than one,
 * no heading already names it, and the task is not under Shared.
 */

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

/** The computer the list is read from; `null` until the listing has loaded. */
const listing = vi.hoisted(() => ({ hostId: null as string | null }));

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: world.tasks,
    currentUserId: world.viewerId,
    hostId: listing.hostId,
  }),
}));
vi.mock("@/hooks/epic/use-epic-list-pinned-query", () => ({
  useEpicListPinned: () => ({ data: undefined }),
  useEpicListPinnedPeerId: () => null,
}));
vi.mock("@/hooks/epic/use-epic-reorder-pinned-mutation", () => ({
  useEpicReorderPinned: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-pinned-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >()),
    useEpicSetPinned: () => ({ mutate: vi.fn() }),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({ getActiveHostId: () => null }),
}));
vi.mock("@/stores/tabs/use-header-tabs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-header-tabs")>();
  return { ...actual, useHeaderStripItems: () => world.items };
});
vi.mock("../use-task-list-environments", () => ({
  useTaskListEnvironments: () => world.environments,
  useTaskListEnvironmentsRead: () => ({
    environments: world.environments,
    answered: true,
  }),
}));
vi.mock("../host-local-tasks-probe", () => ({
  HostLocalTasksProbes: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (world.entries.get(hostId) ?? null),
}));
vi.mock("@/hooks/host/use-host-lease", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostLease: () => null,
}));
// The card of a task that is not open reads its chats from its computer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-1",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: { kind: "snapshot", chats: [] },
    isError: false,
    fetchStatus: "idle",
  }),
}));
vi.mock("../task-card-status", () => ({
  TaskCardStatus: () => null,
  TaskCardDialogsHost: () => null,
}));

const organizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {},
  }),
});

function label(name: string, kind: "custom" | "system"): TaskLabel {
  return {
    ownerId: kind === "system" ? "__system_labels__" : VIEWER,
    labelId: name.toLowerCase(),
    assignmentId: `${name.toLowerCase()}-assignment`,
    kind,
    systemKey: kind === "system" ? "imported" : null,
    name,
    color: "#8ab4f8",
    version: "0",
  };
}

/** A custom label of `ownerId`'s, which may have no colour. */
function ownedLabel(input: {
  readonly name: string;
  readonly ownerId: string;
  readonly color: string | null;
}): TaskLabel {
  return {
    ...label(input.name, "custom"),
    ownerId: input.ownerId,
    labelId: `${input.ownerId}-${input.name.toLowerCase()}`,
    assignmentId: `${input.ownerId}-${input.name.toLowerCase()}-assignment`,
    color: input.color,
  };
}

/** The person's organization view, holding `labels` on `taskId`. */
function organizationWith(
  taskId: string,
  labels: readonly TaskLabel[],
): OrganizationContextValue {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "1", groups: [], memberships: [] },
    appearances: [],
    taskLabels: { [taskId]: { labels: [...labels], removed: [] } },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    client: organizationClient,
    supported: true,
    hostSupport: true,
    userId: VIEWER,
    ...organizationViewSource(view),
    register: () => () => undefined,
    command: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
    openDialog: () => undefined,
  };
}

function Providers(props: {
  readonly organization: OrganizationContextValue;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <OrganizationContext.Provider value={props.organization}>
            <TooltipProvider>
              <StrictMode>{props.children}</StrictMode>
            </TooltipProvider>
          </OrganizationContext.Provider>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function renderCard(input: {
  readonly environmentName: string | null;
  readonly labels: readonly TaskLabel[];
}): Promise<void> {
  render(
    <Providers organization={organizationWith("task-1", input.labels)}>
      <TaskHoverCard
        task={{
          id: "task-1",
          title: "A task",
          onOpen: () => undefined,
          servingHostId: null,
          tabId: "tab-1",
          factoryBadge: null,
          environmentName: input.environmentName,
          counts: null,
          close: {
            label: "Close",
            testId: "tab-close-task-1",
            disabled: false,
            onClose: () => undefined,
          },
        }}
      />
    </Providers>,
  );
  await screen.findByText("A task");
}

beforeEach(() => {
  resetWorld();
  listing.hostId = null;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
});

const ENVIRONMENT = "task-hover-card-environment";
const LABELS = "task-hover-card-labels";

describe("the card's environment line and labels", () => {
  it("draws the environment and each custom label under the task's name", async () => {
    await renderCard({
      environmentName: "acme",
      labels: [label("Backend", "custom"), label("Urgent", "custom")],
    });

    expect(screen.getByTestId(ENVIRONMENT).textContent).toBe("acme");
    expect(
      Array.from(screen.getByTestId(LABELS).children).map(
        (chip) => chip.textContent,
      ),
    ).toEqual(["Backend", "Urgent"]);
  });

  it("draws no environment line where the card names none, and keeps the labels", async () => {
    await renderCard({
      environmentName: null,
      labels: [label("Backend", "custom")],
    });

    expect(screen.queryByTestId(ENVIRONMENT)).toBeNull();
    expect(screen.getByTestId(LABELS).textContent).toBe("Backend");
  });

  it.each([
    { name: "no label", labels: [] },
    { name: "only system labels", labels: [label("Imported", "system")] },
  ])("draws no labels block for a task with $name", async ({ labels }) => {
    await renderCard({ environmentName: "acme", labels });

    expect(screen.queryByTestId(LABELS)).toBeNull();
    expect(screen.getByTestId(ENVIRONMENT).textContent).toBe("acme");
  });

  it("lists the viewer's own labels by name, ignoring case, then other people's, and gives a label with no colour its chip", async () => {
    await renderCard({
      environmentName: null,
      labels: [
        ownedLabel({ name: "Urgent", ownerId: VIEWER, color: "#f28b82" }),
        ownedLabel({ name: "Aardvark", ownerId: "user-9", color: "#81c995" }),
        ownedLabel({ name: "backend", ownerId: VIEWER, color: null }),
        ownedLabel({ name: "Q1", ownerId: VIEWER, color: "#8ab4f8" }),
      ],
    });

    expect(
      Array.from(screen.getByTestId(LABELS).children).map(
        (chip) => chip.textContent,
      ),
    ).toEqual(["backend", "Q1", "Urgent", "Aardvark"]);
  });

  it("leaves a system label out beside custom ones", async () => {
    await renderCard({
      environmentName: null,
      labels: [label("Imported", "system"), label("Backend", "custom")],
    });

    expect(screen.getByTestId(LABELS).textContent).toBe("Backend");
  });
});

/** The card of the row for task `id`, opened by the pointer after the strip's preview delay. */
function hoverCardOf(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-task-list-row="${id}"]`,
  );
  if (row === null) throw new Error(`no row for ${id}`);
  fireEvent.pointerEnter(row, { pointerType: "mouse" });
  fireEvent.mouseEnter(row);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const card = document.querySelector<HTMLElement>(
    '[data-slot="hover-card-content"]',
  );
  if (card === null) throw new Error(`no card opened for ${id}`);
  return card;
}

async function renderList(
  organization: OrganizationContextValue,
): Promise<void> {
  render(
    <Providers organization={organization}>
      <TaskList controller={controller()} edge="left" />
    </Providers>,
  );
  await screen.findByRole("tablist", { name: "Open tabs" });
  vi.useFakeTimers({ shouldAdvanceTime: true });
}

function environmentLineOf(card: HTMLElement): string | null {
  return within(card).queryByTestId(ENVIRONMENT)?.textContent ?? null;
}

describe("which environment a row's card names", () => {
  beforeEach(() => {
    openTabs(
      [epicTab("a"), epicTab("t1"), epicTab("s")],
      [mine("a"), inTeam("t1"), sharedWithMe("s")],
      "a",
    );
  });

  it.each([
    { id: "a", named: "Personal" },
    { id: "t1", named: "acme" },
  ])(
    "names $named on the card of $id in the flat list, the person having Personal and a team",
    async ({ id, named }) => {
      await renderList(organizationWith("t1", []));

      expect(environmentLineOf(hoverCardOf(id))).toBe(named);
    },
  );

  it("names the computer on the card of a task kept only on it", async () => {
    listing.hostId = "host-list";
    world.environments = taskListEnvironments(
      [PERSONAL, TEAM],
      [{ hostId: "host-c", label: "Ada's Mac" }],
    );
    openTabs(
      [epicTab("a"), { ...epicTab("c"), hostId: "host-c" }],
      [mine("a")],
      "a",
    );
    await renderList(organizationWith("t1", []));

    expect(environmentLineOf(hoverCardOf("c"))).toBe("Ada's Mac");
  });

  it("names none for a task under Shared", async () => {
    await renderList(organizationWith("t1", []));

    expect(environmentLineOf(hoverCardOf("s"))).toBeNull();
  });

  it("names none while the list is grouped by environment, whose headings say it", async () => {
    useSideTabStripStore.setState({ groupBy: "environment" });
    await renderList(organizationWith("t1", []));

    expect(environmentLineOf(hoverCardOf("t1"))).toBeNull();
  });

  it.each([
    {
      name: "only Personal",
      environments: taskListEnvironments([PERSONAL], []),
    },
    {
      name: "Personal and a computer's group",
      environments: taskListEnvironments(
        [PERSONAL],
        [{ hostId: HOST_A, label: "Ada's Mac" }],
      ),
    },
  ])(
    "names none when the person has $name, which is one environment",
    async ({ environments }) => {
      world.environments = environments;
      await renderList(organizationWith("t1", []));

      expect(environmentLineOf(hoverCardOf("a"))).toBeNull();
    },
  );

  it("still draws the task's labels where it names no environment", async () => {
    world.environments = taskListEnvironments([PERSONAL], []);
    await renderList(organizationWith("a", [label("Q1", "custom")]));

    const card = hoverCardOf("a");

    expect(environmentLineOf(card)).toBeNull();
    expect(within(card).getByTestId(LABELS).textContent).toBe("Q1");
  });
});
