import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  addThreads,
  CHAT_A,
  CHAT_B,
  chatMessagesFixture,
  configureFeed,
  EMPTY_PAGE,
  emptyPageBefore,
  EPIC_ID,
  expectNotice,
  feedConfiguration,
  joinTeams,
  listTeams,
  NODE,
  onlyPage,
  openTask,
  OTHER_TEAM,
  pageAt,
  pairReadFixture,
  reads,
  readUpFrom,
  rowTop,
  sent,
  setup,
  setupWithThreads,
  tabTile,
  TEAM,
  teamGives,
  teamPosition,
  teamReadFixture,
  teamReads,
  teamSent,
  teamStreamBrings,
  teamStreamReplays,
  teamStreams,
  threadOf,
  UNAVAILABLE_NOTICE,
  type PairReadPageFixture,
} from "./agent-conversation-tab-test-support";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  publishEnvironmentArmScope,
  reopenEnvironmentArms,
} from "@/hooks/environment/use-environment-arms";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  deferred,
  pairCursor,
  pairPosition,
  type PairPosition,
} from "./pair-read-fixtures";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => ({
        ...actual.readProcessHostRpcTierPlan(),
        pool: { hostId: "pool" },
      }),
    };
  },
);

const LOADING_NOTICE = "Loading this task's messages…";

/** The person's messages numbered `from` through `to`, `Row 60` for one. */
function ownRows(
  from: number,
  to: number,
  next: PairPosition | null,
): PairReadPageFixture {
  const events = Array.from({ length: to - from + 1 }, (_, index) =>
    sent(from + index, `Row ${String(from + index)}`),
  );
  return { ...pageAt(events, 99), next };
}

/** The team's messages numbered `ids`, `Team 60` for one. */
function teamRows(
  ids: ReadonlyArray<number>,
  next: PairPosition | null,
): PairReadPageFixture {
  const events = ids.map((id) => teamSent(id, `Team ${String(id)}`));
  return { ...pageAt(events, 90), next };
}

/** Where each read of a team started. */
function teamStarts(): ReadonlyArray<PairPosition | null> {
  return teamReadFixture.requests.map((request) => request.before);
}

/** What each stream of a team was opened with. */
function streamStarts(): ReadonlyArray<unknown> {
  return teamStreams.client.subscribes.map(({ params }) => params);
}

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("a conversation in a task of a team", () => {
  it("follows each team from where its newest page was read, also one with no message yet", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamReadFixture.pages.set(TEAM, [teamRows([40], null)]);
    teamReadFixture.pages.set(OTHER_TEAM, [EMPTY_PAGE]);
    listTeams([TEAM, OTHER_TEAM]);
    setup(true, true);
    await reads(1);
    await teamReads(2);

    expect(streamStarts()).toEqual([
      { epicId: EPIC_ID, environmentId: TEAM, sinceCursor: pairCursor(90) },
      {
        epicId: EPIC_ID,
        environmentId: OTHER_TEAM,
        sinceCursor: {
          ingestVersion: 0,
          eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
        },
      },
    ]);
    await teamStreamBrings(0, [teamSent(95, "Live of one")], 95);
    await teamStreamBrings(1, [teamSent(96, "Live of the other")], 96);

    for (const text of [
      "Page row",
      "Team 40",
      "Live of one",
      "Live of the other",
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expectNotice("");
  });

  it("closes a team's stream while hidden, and goes on from its last message", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null));
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await teamReads(1);
    const live = teamSent(95, "Live");
    await teamStreamBrings(0, [live], 95);

    view.rerender(tabTile(handle, false));
    await settleLegendList();
    expect(teamStreams.client.armSessions[0].closed).toBe(true);

    view.rerender(tabTile(handle, true));
    await settleLegendList();
    expect(streamStarts()[1]).toEqual({
      epicId: EPIC_ID,
      environmentId: TEAM,
      sinceCursor: { ingestVersion: 95, eventId: live.eventId },
    });
    expect(teamReadFixture.requests).toHaveLength(1);

    view.unmount();
    expect(teamStreams.client.armSessions[1].closed).toBe(true);
  });

  it.each([
    { shown: "nothing", events: [] },
    { shown: "a message from before its end", events: [teamSent(22, "Live")] },
  ])(
    "goes on from the end of a page of the replay that shows $shown, and finds another feed by it",
    async ({ events }) => {
      pairReadFixture.pages = [onlyPage("Page row")];
      teamGives(
        { ...pageAt([teamSent(4, "Team 4")], 10), next: null },
        { ...pageAt([teamSent(3, "Team 3")], 23), next: null },
      );
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      await teamReads(1);
      await teamStreamReplays(0, events, 25);

      view.rerender(tabTile(handle, false));
      await settleLegendList();
      view.rerender(tabTile(handle, true));
      await settleLegendList();
      expect(streamStarts()[1]).toMatchObject({ sinceCursor: pairCursor(25) });

      await teamStreamBrings(1, [], 23);
      await teamReads(2);
      expect(screen.queryByText("Team 4")).toBeNull();
      expect(screen.getByText("Team 3")).toBeTruthy();
    },
  );

  it("lands on a team's message that is some pages back", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, "receipt-team-32");
    pairReadFixture.pages = [ownRows(60, 99, null)];
    teamGives(
      teamRows([80, 85], teamPosition(80)),
      emptyPageBefore(50),
      teamRows([30, 32, 34], null),
    );
    setup(true, true);
    await reads(1);
    await teamReads(3);

    expect(screen.getByText("Team 32")).toBeTruthy();
    expect(teamStarts()).toEqual([null, teamPosition(80), pairPosition(50)]);
    expectNotice("");
  });

  it("reads a team that comes late back to where the list starts, before its rows are drawn", async () => {
    pairReadFixture.pages = [
      ownRows(60, 99, pairPosition(60)),
      ownRows(20, 59, null),
    ];
    setup(true, true);
    await reads(1);
    readUpFrom("Row 99", 3000);
    await settleLegendList();
    await reads(2);
    readUpFrom("Row 60", 900);
    await settleLegendList();
    const top = rowTop("Row 50");
    const last = deferred<PairReadPageFixture>();

    teamGives(
      teamRows([85, 90], teamPosition(85)),
      teamRows([45, 47], teamPosition(45)),
      last.promise,
    );
    await teamReads(3);
    expect(teamStarts()).toEqual([null, teamPosition(85), teamPosition(45)]);
    expect(chatMessagesFixture.drawnRows).toBe(80);
    expect(rowTop("Row 50")).toBe(top);
    expectNotice(LOADING_NOTICE);

    await act(async () => {
      last.resolve(teamRows([10, 12], teamPosition(10)));
      await last.promise;
    });
    await settleLegendList();
    expect(rowTop("Row 50")).toBe(top);
    expect(chatMessagesFixture.drawnRows).toBe(86);
    expectNotice("");
    expect(teamReadFixture.requests).toHaveLength(3);
  });

  it("lands on a message of a team that comes late, past pages with nothing to show before it has joined", async () => {
    pairReadFixture.pages = [ownRows(60, 99, null)];
    setup(true, true);
    await reads(1);
    readUpFrom("Row 99", 900);
    await settleLegendList();

    act(() => {
      useAgentConversationFocus.getState().focus(NODE.id, "receipt-team-32");
    });
    teamGives(
      ...[98, 96, 94, 92, 90].map(emptyPageBefore),
      teamRows([50, 52], teamPosition(50)),
      teamRows([30, 32, 34], null),
    );
    await teamReads(7);

    expect(screen.getByText("Team 32")).toBeTruthy();
    expectNotice("");
  });

  it("stops the reads of a team that comes late while the tab is hidden", async () => {
    pairReadFixture.pages = [ownRows(20, 99, null)];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    readUpFrom("Row 99", 900);
    await settleLegendList();
    const newest = deferred<PairReadPageFixture>();
    teamGives(newest.promise, teamRows([10], null));
    await teamReads(1);

    view.rerender(tabTile(handle, false));
    await act(async () => {
      newest.resolve(teamRows([85], teamPosition(85)));
      await newest.promise;
    });
    await settleLegendList();
    expect(teamReadFixture.requests).toHaveLength(1);

    view.rerender(tabTile(handle, true));
    await teamReads(2);
    expect(teamStarts()[1]).toEqual(teamPosition(85));
    expect(chatMessagesFixture.drawnRows).toBe(82);
  });

  it("draws a team that comes late at once for a reader at the newest messages", async () => {
    pairReadFixture.pages = [ownRows(60, 99, null)];
    setup(true, true);
    await reads(1);

    teamGives(teamRows([85, 98], teamPosition(85)));
    await teamReads(1);

    expect(screen.getByText("Team 98")).toBeTruthy();
    // Back to `Team 85`, before which one of the team's could be missing.
    expect(chatMessagesFixture.drawnRows).toBe(16);
  });

  it.each([
    {
      again: "on Try again",
      ask: () => {
        press("Try again");
      },
    },
    {
      again: "once the pool is connected to anew",
      ask: () => {
        act(() => publishEnvironmentArmScope(null, "ready", true));
        listTeams([TEAM]);
      },
    },
  ])(
    "says that a team's messages are missing, and asks again $again",
    async ({ ask }) => {
      pairReadFixture.pages = [onlyPage("Page row")];
      teamGives("fail", teamRows([40], null));
      setup(true, true);
      await reads(1);
      await teamReads(1);
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeTruthy();

      ask();
      await teamReads(2);

      expect(screen.getByText("Team 40")).toBeTruthy();
      expectNotice("");
    },
  );

  it("keeps a team's messages when its stream ends for good, and goes on from the last on Try again", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null));
    setup(true, true);
    await reads(1);
    await teamReads(1);

    act(() => teamStreams.client.armSessions[0].refuse("INCOMPATIBLE"));
    await settleLegendList();
    expect(screen.getByText("Team 40")).toBeTruthy();
    expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeTruthy();

    press("Try again");
    await settleLegendList();

    expect(streamStarts()[1]).toMatchObject({ sinceCursor: pairCursor(90) });
    expect(teamReadFixture.requests).toHaveLength(1);
    expectNotice("");
  });

  it("asks a team that failed again when the tab is shown again", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives("fail", teamRows([40], null));
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await teamReads(1);

    view.rerender(tabTile(handle, false));
    await settleLegendList();
    expect(teamReadFixture.requests).toHaveLength(1);
    view.rerender(tabTile(handle, true));
    await teamReads(2);

    expect(screen.getByText("Team 40")).toBeTruthy();
  });

  it("reads on past a team's pages with nothing to show for as long as the tab is shown", async () => {
    pairReadFixture.pages = [ownRows(60, 99, null)];
    const silent = [98, 97, 96, 95, 94].map(emptyPageBefore);
    const last = deferred<PairReadPageFixture>();
    teamGives(...silent, last.promise, teamRows([40], null));
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await teamReads(6);

    view.rerender(tabTile(handle, false));
    await act(async () => {
      last.resolve(emptyPageBefore(93));
      await last.promise;
    });
    await settleLegendList();
    expect(teamReadFixture.requests).toHaveLength(6);

    view.rerender(tabTile(handle, true));
    await teamReads(7);
    expect(teamStarts().at(-1)).toEqual(pairPosition(93));
    expect(chatMessagesFixture.drawnRows).toBe(41);
    expectNotice("");
  });

  it("leaves out a team that refuses the first page", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives("denied");
    setup(true, true);
    await reads(1);
    await teamReads(1);

    expect(screen.getByText("Page row")).toBeTruthy();
    expectNotice("");
    expect(teamStreams.client.subscribes).toHaveLength(0);
  });

  it.each([
    {
      by: "its stream",
      pages: [teamRows([40], null)],
      refuse: async () => {
        act(() => teamStreams.client.armSessions[0].forbid());
        await settleLegendList();
      },
    },
    {
      by: "an older page",
      pages: [teamRows([40], teamPosition(40)), "denied" as const],
      refuse: () => teamReads(2),
    },
  ])(
    "takes a team's messages away once $by is refused, and reads it anew when the task is attached to it",
    async ({ pages, refuse }) => {
      pairReadFixture.pages = [onlyPage("Page row")];
      teamGives(...pages);
      setup(true, true);
      await reads(1);
      await teamReads(1);

      await refuse();
      expect(screen.queryByText("Team 40")).toBeNull();
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(teamStreams.client.armSessions[0].closed).toBe(true);
      expectNotice("");
      const asked = teamReadFixture.requests.length;

      teamReadFixture.pages.set(TEAM, [
        { ...pageAt([teamSent(50, "Team 50")], 97), next: null },
      ]);
      act(() => reopenEnvironmentArms(TEAM, EPIC_ID));
      await teamReads(asked + 1);

      expect(teamStarts().at(-1)).toBeNull();
      expect(streamStarts().at(-1)).toEqual({
        epicId: EPIC_ID,
        environmentId: TEAM,
        sinceCursor: pairCursor(97),
      });
      expect(screen.getByText("Team 50")).toBeTruthy();
    },
  );

  it("takes a team's messages away when the task is attached to it anew, also where they cannot be read again", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null), "fail");
    setup(true, true);
    await reads(1);
    await teamReads(1);
    expect(screen.getByText("Team 40")).toBeTruthy();

    act(() => reopenEnvironmentArms(TEAM, EPIC_ID));
    await teamReads(2);

    expect(screen.queryByText("Team 40")).toBeNull();
    expect(screen.getByText("Page row")).toBeTruthy();
    expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeTruthy();
  });

  it("reads a team from the start that the task was attached to while the list of teams was out", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null), {
      ...pageAt([teamSent(3, "Team 3")], 3),
      next: null,
    });
    setup(true, true);
    await reads(1);
    await teamReads(1);

    act(() => publishEnvironmentArmScope(null, "ready", true));
    act(() => reopenEnvironmentArms(TEAM, EPIC_ID));
    listTeams([TEAM]);
    await teamReads(2);

    expect(screen.queryByText("Team 40")).toBeNull();
    expect(screen.getByText("Page row")).toBeTruthy();
    expect(teamStarts()).toEqual([null, null]);
    expect(screen.getByText("Team 3")).toBeTruthy();
    expect(streamStarts().at(-1)).toMatchObject({ sinceCursor: pairCursor(3) });
  });

  it("starts a team over when its stream is of another feed", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null), {
      ...pageAt([teamSent(3, "Team 3")], 3),
      next: null,
    });
    setup(true, true);
    await reads(1);
    await teamReads(1);

    await teamStreamBrings(0, [], 3);
    await teamReads(2);

    expect(teamStarts()).toEqual([null, null]);
    expect(screen.queryByText("Team 40")).toBeNull();
    expect(screen.getByText("Team 3")).toBeTruthy();
    expect(streamStarts()[1]).toMatchObject({ sinceCursor: pairCursor(3) });
  });

  it("drops the messages of a team the person has left", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null));
    setup(true, true);
    await reads(1);
    await teamReads(1);

    listTeams([]);
    await settleLegendList();

    expect(screen.queryByText("Team 40")).toBeNull();
    expect(screen.getByText("Page row")).toBeTruthy();
    expect(teamStreams.client.armSessions[0].closed).toBe(true);
  });

  it("keeps a team's messages while the sign-in can't be confirmed, until the team has no environment", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    teamGives(teamRows([40], null));
    setup(true, true);
    await reads(1);
    await teamReads(1);

    act(() => {
      useAuthStore.setState({ status: "unverified", shareableTeams: [] });
      publishEnvironmentArmScope(null, "ready", true);
    });
    await settleLegendList();
    expect(screen.getByText("Team 40")).toBeTruthy();

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
      joinTeams([TEAM]);
      publishEnvironmentArmScope(null, "ready", false);
    });
    await settleLegendList();
    expect(screen.queryByText("Team 40")).toBeNull();
    expect(screen.getByText("Page row")).toBeTruthy();
  });

  describe.each([
    { tab: "shown", isShown: true },
    { tab: "hidden", isShown: false },
  ])("of two teams, one of which the person leaves, $tab", ({ isShown }) => {
    /** The tab with a message of each, then as `isShown` says. */
    async function openOfTwo() {
      pairReadFixture.pages = [onlyPage("Page row")];
      teamReadFixture.pages.set(TEAM, [teamRows([40], null)]);
      teamReadFixture.pages.set(OTHER_TEAM, [
        pageAt([teamSent(50, "Of the other")], 90),
      ]);
      listTeams([TEAM, OTHER_TEAM]);
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      await teamReads(2);
      expect(screen.getByText("Team 40")).toBeTruthy();
      view.rerender(tabTile(handle, isShown));
      await settleLegendList();
      return {
        show: () => view.rerender(tabTile(handle, true)),
        expectOthersOnly: async (): Promise<void> => {
          await settleLegendList();
          expect(screen.queryByText("Team 40")).toBeNull();
          expect(screen.getByText("Of the other")).toBeTruthy();
          expect(screen.getByText("Page row")).toBeTruthy();
          expect(teamReadFixture.requests).toHaveLength(2);
        },
      };
    }

    it("drops its messages before the list for the others is in", async () => {
      const { show, expectOthersOnly } = await openOfTwo();

      act(() => {
        joinTeams([OTHER_TEAM]);
        publishEnvironmentArmScope(null, "ready", true);
      });
      await expectOthersOnly();

      act(() => publishEnvironmentArmScope(null, "ready", "failed"));
      show();
      await expectOthersOnly();

      listTeams([OTHER_TEAM]);
      await expectOthersOnly();
    });

    it("drops its messages while the list there is still names it", async () => {
      const { show, expectOthersOnly } = await openOfTwo();

      act(() => joinTeams([OTHER_TEAM]));
      await expectOthersOnly();
      expect(teamStreams.client.armSessions[0].closed).toBe(true);

      show();
      await expectOthersOnly();
    });
  });

  it("draws a thread's message that a team brings before the person's own are read as far back", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, null);
    pairReadFixture.pages = [
      ownRows(60, 99, null),
      ownRows(80, 99, pairPosition(80)),
      deferred<PairReadPageFixture>().promise,
    ];
    teamGives(teamRows([65], null), {
      ...teamRows([65], null),
      events: [
        teamSent(65, "Team 65"),
        {
          ...teamSent(75, "From the thread"),
          senderAgentId: threadOf(CHAT_A, 0),
        },
      ],
    });
    const { handle } = setup(true, true);
    await reads(1);
    await teamReads(1);
    readUpFrom("Row 99", 900);
    await settleLegendList();

    act(() => {
      addThreads(handle, 1);
      useAgentConversationFocus.getState().focus(NODE.id, "receipt-team-75");
    });
    await teamReads(2);
    await reads(3);

    expect(screen.getByText("From the thread")).toBeTruthy();
    expect(chatMessagesFixture.drawnRows).toBe(42);
    expect(
      useAgentConversationFocus.getState().targets[NODE.id],
    ).toBeUndefined();
  });

  it("draws a team's message of a thread that has gone until the team is read without it, with the person's own refused", async () => {
    pairReadFixture.pages = ["denied"];
    teamGives(
      {
        ...teamRows([65], null),
        events: [
          teamSent(65, "Team 65"),
          {
            ...teamSent(75, "From the thread"),
            senderAgentId: threadOf(CHAT_A, 0),
          },
        ],
      },
      deferred<PairReadPageFixture>().promise,
    );
    const handle = openTask(true);
    const { chats } = handle.store.getState();
    addThreads(handle, 1);
    render(tabTile(handle, true));
    await reads(1);
    await teamReads(1);
    expect(screen.getByText("From the thread")).toBeTruthy();

    act(() => handle.store.setState({ chats }));
    await teamReads(2);

    expect(screen.getByText("Team 65")).toBeTruthy();
    expect(screen.getByText("From the thread")).toBeTruthy();
  });

  describe("a message on the person's older pages, with a team's replay on its way", () => {
    /** Of ten chats a side, the team's read at different moments. */
    async function lookFor(ownOlder: PairReadPageFixture[]): Promise<void> {
      useAgentConversationFocus.getState().focus(NODE.id, "receipt-7");
      chatMessagesFixture.captureCallbacks = true;
      pairReadFixture.pages = [
        ownRows(60, 99, pairPosition(60)),
        pageAt([], 99),
        pageAt([], 99),
        pageAt([], 99),
        ...ownOlder,
      ];
      teamGives(
        pageAt([teamSent(80, "Team 80")], 100),
        pageAt([teamSent(102, "Team 102")], 102),
        pageAt([], 100),
        pageAt([], 100),
      );
      setupWithThreads(9);
      await reads(4);
      await teamReads(4);
      expect(pairReadFixture.requests).toHaveLength(4);
    }

    it.each([
      {
        event: "has ended for good",
        stop: () => {
          teamStreams.client.armSessions[0].refuse("INCOMPATIBLE");
        },
      },
      {
        event: "is interrupted",
        stop: () => {
          teamStreams.client.armSessions[0].emitStatus("reconnecting");
        },
      },
      {
        event: "has nobody to bring it",
        stop: () => publishEnvironmentArmScope(null, "ready", true),
      },
    ])("is looked for once that $event", async ({ stop }) => {
      await lookFor([ownRows(1, 59, null)]);

      act(stop);
      await reads(5);

      expect(pairReadFixture.requests[4]?.before).toEqual(pairPosition(60));
      expect(chatMessagesFixture.drawnRows).toBe(100);
    });

    it("waits again once an interrupted replay goes on", async () => {
      const older = deferred<PairReadPageFixture>();
      await lookFor([]);
      pairReadFixture.pages = [older.promise, ownRows(1, 39, null)];
      act(() => {
        teamStreams.client.armSessions[0].emitStatus("reconnecting");
      });
      await act(() => pairReadFixture.asked(5));
      await teamStreamReplays(0, [], 101);

      await act(async () => {
        older.resolve(emptyPageBefore(40));
        await older.promise;
      });
      await settleLegendList();
      expect(pairReadFixture.requests).toHaveLength(5);

      await teamStreamBrings(0, [], 102);
      await reads(6);
      expect(pairReadFixture.requests[5]?.before).toEqual(pairPosition(40));
    });
  });

  it("says that messages can be missing until it is known which teams there are", async () => {
    publishEnvironmentArmScope(null, "ready", true);
    pairReadFixture.pages = [onlyPage("Page row")];
    setup(true, true);
    await reads(1);
    expect(screen.getByText("Page row")).toBeTruthy();
    expectNotice(LOADING_NOTICE);

    act(() => publishEnvironmentArmScope(null, "ready", "failed"));
    expectNotice(UNAVAILABLE_NOTICE);

    teamGives(teamRows([40], null));
    await teamReads(1);
    expectNotice("");
  });

  it("asks no computer of a team for the person's messages", async () => {
    configureFeed(
      ["host-team", "host-a"],
      ["host-team", "host-a"],
      null,
      false,
    );
    feedConfiguration.teamHostIds = ["host-team"];
    pairReadFixture.pages = ["fail", "fail", onlyPage("Page row")];
    setup(true, true);
    await reads(2);

    expect(new Set(pairReadFixture.askedHosts)).toEqual(
      new Set(["host-a", "pool"]),
    );
  });
});

it("keeps seeking the reader's updated offset while another feed joins", async () => {
  const older = deferred<PairReadPageFixture>();
  const anchor = pairPosition(32);
  const stretch = {
    ...ownRows(30, 50, pairPosition(30)),
    anchor,
    newer: pairPosition(50),
    resumeCursor: pairCursor(100),
  };
  pairReadFixture.pages = [
    ownRows(60, 99, pairPosition(60)),
    stretch,
    older.promise,
  ];
  teamGives(pageAt([], 100), {
    result: "unavailable",
    reason: "server-unsupported",
  });
  listTeams([TEAM]);
  setup(true, true);
  await reads(1);
  await teamReads(1);
  act(() =>
    useAgentConversationFocus.getState().focus(NODE.id, {
      kind: "receipt",
      senderAgentId: CHAT_A,
      receiverAgentId: CHAT_B,
      messageId: "receipt-32",
    }),
  );
  await reads(2);
  await teamReads(2);
  expect(screen.getByText("Row 32")).toBeTruthy();
  const rowId = chatMessagesFixture.firstMessageId;
  const record = (offset: number) => {
    const onSnapshot = chatMessagesFixture.viewport?.onSnapshot;
    if (onSnapshot === undefined)
      throw new Error("The displayed rows cannot record the viewport");
    onSnapshot({
      anchorRowKey: rowId,
      anchorMessageId: rowId,
      anchorIndex: 0,
      offset,
      mode: "free-scrolling",
    });
  };
  act(() => record(34));
  await teamStreamBrings(
    0,
    [{ ...teamSent(45, "Competing row"), ingestVersion: 101 }],
    101,
  );
  await reads(3);
  expect(screen.getByText("Row 32")).toBeTruthy();
  act(() => {
    chatMessagesFixture.readerMoved?.();
    record(71);
  });
  expect(screen.getByText("Row 32")).toBeTruthy();
  await act(async () => {
    older.resolve(ownRows(10, 59, null));
    await older.promise;
  });
  expect(chatMessagesFixture.scrollRequest).toMatchObject({
    kind: "boundary",
    rowId,
    viewOffset: 71,
  });
});
