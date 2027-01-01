import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EPIC_ID,
  HOST,
  OWNER,
  TEAMMATE,
  archived,
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  setShowArchived,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

function named(id: string, title: string) {
  return { ...bot(id, 1), title };
}

function teammate(chatId: string, title: string) {
  return {
    ...TEAMMATE,
    identity: { ...TEAMMATE.identity, chatId },
    title,
  };
}

/** The names the bot rows show, top to bottom. */
function botNames(): string[] {
  const title = /^(Audit|Check|Inspect|New bot|Review|Triage|Validate|Verify)$/;
  return screen
    .getAllByTestId(/^task-panel-(bot|teammate-bot|archived-bot)-row$/)
    .map((row) => within(row).getByText(title).textContent);
}

beforeEach(() => {
  resetBotsListBeforeEach();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  act(() => {
    useLeftPanelStore
      .getState()
      .setBotsOrdering(EPIC_ID, { field: "name", direction: "asc" });
  });
});

afterEach(() => {
  cleanupBotsListAfterEach();
  useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, null);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

describe("a sorted task's bot groups", () => {
  it("lets an untouched task follow the live layout default", () => {
    act(() => {
      useLeftPanelStore.setState({ botsOrderingByEpicId: {} });
      useLayoutStore.setState({
        ...DEFAULT_LAYOUT_SNAPSHOT,
        arrangement: {
          ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
          botsOrdering: { field: "name", direction: "asc" },
        },
      });
    });
    mountBotsList([
      named("verify-task", "Verify"),
      named("audit-task", "Audit"),
      named("review-task", "Review"),
    ]);

    expect(botNames().slice(0, 3)).toEqual(["Audit", "Review", "Verify"]);

    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: {
          ...state.arrangement,
          botsOrdering: { field: "name", direction: "desc" },
        },
      }));
    });

    expect(botNames().slice(0, 3)).toEqual(["Verify", "Review", "Audit"]);
  });

  it("lets an explicit task sort win over the layout default", () => {
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: {
          ...state.arrangement,
          botsOrdering: { field: "name", direction: "desc" },
        },
      }));
      useLeftPanelStore.setState({
        botsOrderingByEpicId: {
          [EPIC_ID]: { field: "name", direction: "asc" },
        },
      });
    });
    mountBotsList([
      named("verify-task", "Verify"),
      named("audit-task", "Audit"),
      named("review-task", "Review"),
    ]);

    expect(botNames().slice(0, 3)).toEqual(["Audit", "Review", "Verify"]);
  });

  it.each<{
    readonly served: string;
    readonly botOrders: OrganizationView["botOrders"];
    readonly live: string[];
  }>([
    {
      served: "no order served: own bots, then teammates'",
      botOrders: undefined,
      live: ["Audit", "New bot", "Verify", "Check", "Inspect"],
    },
    {
      served: "an order served: own and teammates' together",
      botOrders: [{ taskId: EPIC_ID, version: "1", entries: [] }],
      live: ["Audit", "Check", "Inspect", "New bot", "Verify"],
    },
  ])("sorts inside each group, archived apart ($served)", (input) => {
    botsListState.teammates = teammateTaskBots(
      [teammate("inspect-task", "Inspect"), teammate("check-task", "Check")],
      new Set(),
    );
    const mounted = mountBotsList([
      named("verify-task", "Verify"),
      named("audit-task", "Audit"),
      // A blank title sorts under its displayed name, New bot.
      named("untitled", ""),
      archived(named("validate-task", "Validate")),
      archived(named("triage-task", "Triage")),
    ]);
    mounted.view.rerender(
      <OrganizationBotOrderFixture botOrders={input.botOrders}>
        {mounted.panelTree("visible")}
      </OrganizationBotOrderFixture>,
    );
    setShowArchived(true);

    expect(botNames()).toEqual([...input.live, "Triage", "Validate"]);
  });
});

/** A thread of "host" that came from a linked conversation titled `linked`. */
function linkedThread(
  id: string,
  title: string,
  linked: string,
  renamed: boolean,
) {
  return chatProjection(id, {
    title,
    userId: OWNER,
    hostId: HOST,
    chatKind: "thread",
    threadOf: "host",
    parentId: "host",
    updatedAt: 1,
    createdAt: 1,
    isTitleEditedByUser: renamed,
    external: {
      provider: "slack",
      conversationId: id,
      title: linked,
      url: null,
    },
  });
}

it("shows a retained thread by its own name until the session returns", () => {
  botsListState.starters = { one: OWNER };
  const { view, panelTree } = mountBotsList([
    named("host", "Host"),
    linkedThread("one", "Alpha outage", "Zeta", false),
  ]);
  const row = () => screen.getByTestId("task-panel-thread-row");
  expect(row().textContent).toContain("Zeta");

  view.rerender(panelTree("without-session"));
  expect(row().textContent).toContain("Alpha outage");
  expect(screen.queryByRole("img", { name: "Slack" })).toBeNull();

  view.rerender(panelTree("visible"));
  expect(row().textContent).toContain("Zeta");
  expect(screen.getByRole("img", { name: "Slack" })).toBeTruthy();
});

/** The names the thread rows show, top to bottom. */
function threadNames(testId: string): string[] {
  const names = [
    "Alpha outage",
    "Zulu rollout",
    "Zeta",
    "Beta",
    "Charlie",
    "Delta",
    "Aardvark",
  ];
  return screen
    .getAllByTestId(testId)
    .map(
      (row) =>
        names.find((name) => row.textContent.includes(name)) ?? row.textContent,
    );
}

describe.each([
  {
    threads: "live",
    testId: "task-panel-thread-row",
    place: <T extends { readonly id: string }>(chat: T): T => chat,
  },
  {
    threads: "archived",
    testId: "task-panel-archived-thread-row",
    place: archived,
  },
])("$threads threads sorted by name", ({ testId, place }) => {
  function mountThreads(chats: ChatProjection[]): void {
    botsListState.starters = Object.fromEntries(
      chats.map((chat) => [chat.id, OWNER]),
    );
    mountBotsList([named("host", "Host"), ...chats.map(place)]);
    setShowArchived(true);
  }

  it("go by the linked titles their rows show", () => {
    mountThreads([
      linkedThread("one", "Alpha outage", "Zeta", false),
      linkedThread("two", "Zulu rollout", "Beta", false),
    ]);

    expect(threadNames(testId)).toEqual(["Beta", "Zeta"]);
  });

  // The renamed one sorts and shows by its own title, between the other two.
  it("go by a renamed thread's own title", () => {
    mountThreads([
      linkedThread("renamed", "Charlie", "Zeta", true),
      linkedThread("linked", "Zulu rollout", "Beta", false),
      linkedThread("unlinked", "Delta", "", false),
    ]);

    expect(threadNames(testId)).toEqual(["Beta", "Charlie", "Delta"]);
  });

  it("move when a linked title arrives after the list is drawn", () => {
    mountThreads([
      linkedThread("one", "Alpha outage", "", false),
      linkedThread("two", "Zulu rollout", "", false),
    ]);
    expect(threadNames(testId)).toEqual(["Alpha outage", "Zulu rollout"]);
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            two: {
              ...state.chats.byId.two,
              external: {
                provider: "slack",
                conversationId: "two",
                title: "Aardvark",
                url: null,
              },
            },
          },
        },
      }));
    });

    expect(threadNames(testId)).toEqual(["Aardvark", "Alpha outage"]);
  });
});
