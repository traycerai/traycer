/** Which sandbox hosts the Settings › Sandboxes list asks, and when. */
import {
  PAGE_ROWS,
  POLL_MS,
  installLongListPage,
  hostOf,
  type World,
  longListWorld,
  advanceUntil,
  mountPanel,
  goToPage,
  queryRow,
  readsOf,
  openMenu,
  statusReaders,
  click,
  listRowAs,
  hostRange,
  hostsAsked,
  readCounts,
  offFirstPage,
  holdAnswers,
  passTime,
  nothingRunningCount,
} from "./sandboxes-long-list-fixture";
import { REMOTE_SESSION_LINGER_MS } from "@traycer/protocol/host-transport/remote/config";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import {
  HOST_ANSWER_LIMIT_MS,
  HOST_REREAD_AFTER_MS,
  HOSTS_READ_AT_ONCE,
} from "@/lib/sandboxes/host-read-turns";

const AWAY_FROM_THE_LIST = [
  {
    away: "the window is hidden",
    leave: () => act(() => __setBrowserDocumentHiddenForTests(true)),
    comeBack: () => act(() => __setBrowserDocumentHiddenForTests(false)),
  },
  {
    away: "the page shows its Setup tab",
    leave: () => selectTab(/^Setup/),
    comeBack: () => selectTab(/sandboxes/),
  },
];

/** How many requests the hosts have had, whoever sent them. */
function requestCounts(w: World) {
  const sent = (method: string): number =>
    w.harness.messenger.calls.filter((call) => call.method === method).length;
  return {
    hostStatus: sent("host.status"),
    environmentStatus: sent("environment.status"),
  };
}

function selectTab(name: RegExp): void {
  act(() => {
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
  });
}

describe("Settings › Sandboxes reading its hosts", () => {
  installLongListPage();

  it("asks the drawn rows' hosts and four others, and one more for each of those that answers", async () => {
    const w = longListWorld(80, 0);
    const idle = w.state.hostStatus;
    const answer = holdAnswers(w, offFirstPage);
    await mountPanel(w);
    const first = hostRange(0, PAGE_ROWS + HOSTS_READ_AT_ONCE);
    await advanceUntil(() => hostsAsked(w).length >= first.length);
    const drawnReads = readCounts(w, hostRange(0, PAGE_ROWS));

    await passTime(POLL_MS);

    expect(
      readCounts(w, hostRange(0, PAGE_ROWS)).every(
        (count, index) => count > drawnReads[index],
      ),
    ).toBe(true);
    expect(hostsAsked(w)).toEqual(first);

    await answer(hostOf(PAGE_ROWS), idle(hostOf(PAGE_ROWS)));
    await passTime(1_000);

    expect(hostsAsked(w)).toEqual(hostRange(0, first.length + 1));
  });

  it("asks all ten hosts of a page whose rows have had no turn", async () => {
    const w = longListWorld(30, 0);
    holdAnswers(w, () => true);
    await mountPanel(w);
    await advanceUntil(
      () => hostsAsked(w).length === PAGE_ROWS + HOSTS_READ_AT_ONCE,
    );

    goToPage(3);
    await passTime(100);

    expect(hostsAsked(w)).toEqual([
      ...hostRange(0, PAGE_ROWS + HOSTS_READ_AT_ONCE),
      ...hostRange(2 * PAGE_ROWS, 3 * PAGE_ROWS),
    ]);
  });

  it("keeps polling the host of a row on another page while its Suspend is unanswered", async () => {
    const w = longListWorld(12, 0);
    const { runSandboxVerb } = w.binding.auth;
    runSandboxVerb.mockImplementation(() => new Promise(() => undefined));
    await mountPanel(w);
    await advanceUntil(() => nothingRunningCount() === 12);
    click(within(openMenu(0)).getByRole("menuitem", { name: "Suspend" }));
    click(screen.getByTestId("sandbox-confirm-suspend-action"));
    await advanceUntil(
      () =>
        runSandboxVerb.mock.calls.length === 1 &&
        screen.queryByTestId("sandbox-confirm-suspend-action") === null,
    );

    goToPage(2);
    expect(queryRow(0)).toBeNull();

    for (let poll = 0; poll < 3; poll += 1) {
      const reads = readsOf(w, "host.status", hostOf(0));
      await passTime(POLL_MS);
      expect(readsOf(w, "host.status", hostOf(0))).toBeGreaterThan(reads);
    }
  });

  it("asks for the settings of the drawn rows' hosts alone, after every host has had a turn", async () => {
    const w = longListWorld(14, 0);
    await mountPanel(w);
    await advanceUntil(() => nothingRunningCount() === 14);

    await passTime(POLL_MS);

    expect([...statusReaders(w, "environment.status")].sort()).toEqual(
      hostRange(0, PAGE_ROWS),
    );
  });

  it("never asks the host of a suspended sandbox, through a second round of turns", async () => {
    const w = longListWorld(14, 0);
    const awake = hostRange(0, PAGE_ROWS + 2);
    listRowAs(w, 12, "suspended");
    listRowAs(w, 13, "suspended");
    await mountPanel(w);
    await advanceUntil(() => nothingRunningCount() === awake.length);
    // No row is drawn, so every awake host is down to its turns.
    act(() => {
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "no such sandbox" },
      });
    });
    const before = readCounts(w, awake);

    // Until the next round is over, with its waits for a connection to close.
    await passTime(HOST_REREAD_AFTER_MS + 3 * REMOTE_SESSION_LINGER_MS);

    expect(
      readCounts(w, awake).every((count, index) => count > before[index]),
    ).toBe(true);
    expect(hostsAsked(w)).toEqual(awake);
  });

  it.each(AWAY_FROM_THE_LIST)(
    "asks no host anything while $away, and goes on once the list is back",
    async ({ leave, comeBack }) => {
      const w = longListWorld(16, 0);
      holdAnswers(w, offFirstPage);
      await mountPanel(w);
      const first = hostRange(0, PAGE_ROWS + HOSTS_READ_AT_ONCE);
      await advanceUntil(() => hostsAsked(w).length === first.length);
      // The drawn rows have polled, and four other hosts have yet to answer.
      await passTime(POLL_MS);
      const sent = requestCounts(w);
      const drawnReads = readCounts(w, hostRange(0, PAGE_ROWS));

      leave();
      await passTime(3 * HOST_ANSWER_LIMIT_MS);
      expect(requestCounts(w)).toEqual(sent);
      expect(hostsAsked(w)).toEqual(first);

      comeBack();
      await advanceUntil(() => hostsAsked(w).length > first.length);
      await passTime(POLL_MS);
      expect(
        readCounts(w, hostRange(0, PAGE_ROWS)).every(
          (count, index) => count > drawnReads[index],
        ),
      ).toBe(true);
    },
  );
});
