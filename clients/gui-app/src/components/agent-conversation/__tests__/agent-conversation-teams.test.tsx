import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  chatMessagesFixture,
  configureFeed,
  EMPTY_PAGE,
  emptyPageBefore,
  EPIC_ID,
  expectNotice,
  feedConfiguration,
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
  tabTile,
  TEAM,
  teamGives,
  teamPosition,
  teamReadFixture,
  teamReads,
  teamSent,
  teamStreamBrings,
  teamStreams,
  UNAVAILABLE_NOTICE,
  type PairReadPageFixture,
} from "./agent-conversation-tab-test-support";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  publishEnvironmentArmScope,
  reopenEnvironmentArms,
} from "@/hooks/environment/use-environment-arms";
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

  it("stops at a team whose pages have nothing to show, and goes on when told to", async () => {
    pairReadFixture.pages = [ownRows(60, 99, null)];
    teamGives(
      ...[98, 96, 94, 92, 90].map(emptyPageBefore),
      // With no message of the person's on the way there either.
      { ...EMPTY_PAGE, next: teamPosition(89) },
      teamRows([40], null),
    );
    setup(true, true);
    await reads(1);
    await teamReads(5);
    expect(teamReadFixture.requests).toHaveLength(5);
    expect(chatMessagesFixture.drawnRows).toBe(10);
    expect(screen.getByText("There may be more messages.")).toBeTruthy();

    // The reader is at the newest message, not where the list starts.
    press("Keep looking");
    await teamReads(7);

    expect(teamStarts().slice(5)).toEqual([pairPosition(90), teamPosition(89)]);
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
