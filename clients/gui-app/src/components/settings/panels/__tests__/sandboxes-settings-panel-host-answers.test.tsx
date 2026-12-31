/** What the Settings › Sandboxes page shows from its hosts' answers, between them too. */
import {
  PAGE_ROWS,
  POLL_MS,
  installLongListPage,
  hostOf,
  ONE_TERMINAL,
  longListWorld,
  advanceUntil,
  mountPanel,
  goToPage,
  queryRow,
  readsOf,
  stateOf,
  listRowAs,
  listRowWith,
  readList,
  hostRange,
  hostsAsked,
  readCounts,
  offFirstPage,
  holdAnswers,
  passTime,
  nothingRunningCount,
} from "./sandboxes-long-list-fixture";
import { describe, expect, it } from "vitest";
import {
  HOST_ANSWER_LIMIT_MS,
  HOSTS_READ_AT_ONCE,
} from "@/lib/sandboxes/host-read-turns";

describe("Settings › Sandboxes showing its hosts' answers", () => {
  installLongListPage();

  it("counts the idle hosts after one round, and then asks only the drawn rows' hosts again", async () => {
    const w = longListWorld(80, 0);
    const idle = w.state.hostStatus;
    const busy = hostRange(0, 80).filter((_, index) => index % 3 === 0);
    w.state.hostStatus = (hostId) =>
      busy.includes(hostId) ? ONE_TERMINAL : idle(hostId);
    await mountPanel(w);

    await advanceUntil(() => nothingRunningCount() === 80 - busy.length);
    expect(hostsAsked(w)).toEqual(hostRange(0, 80));
    const before = readCounts(w, hostRange(0, 80));

    await passTime(60_000);

    const again = readCounts(w, hostRange(0, 80)).flatMap((count, index) =>
      count > before[index] ? [hostOf(index)] : [],
    );
    expect(again).toEqual(hostRange(0, PAGE_ROWS));
    expect(nothingRunningCount()).toBe(80 - busy.length);
  });

  it.each([
    {
      wake: "the list sees under way",
      states: ["resuming", "awake"] as const,
      awayMs: 4 * POLL_MS,
    },
    {
      wake: "seconds later",
      states: ["awake"] as const,
      awayMs: 1_000,
    },
  ])(
    "counts a row off the page by its last answer until its sandbox is suspended, and after a wake $wake only once its host answers",
    async ({ states, awayMs }) => {
      const w = longListWorld(12, 0);
      const idle = w.state.hostStatus;
      await mountPanel(w);
      await advanceUntil(() => nothingRunningCount() === 12);

      goToPage(2);
      await passTime(awayMs);
      expect(queryRow(0)).toBeNull();
      expect(nothingRunningCount()).toBe(12);

      listRowAs(w, 0, "suspended");
      await readList(w);
      await advanceUntil(() => nothingRunningCount() === 11);

      const answer = holdAnswers(w, (hostId) => hostId === hostOf(0));
      const reads = readsOf(w, "host.status", hostOf(0));
      for (const [step, state] of states.entries()) {
        listRowWith(w, 0, { state, lastTransitionAt: Date.now() + step });
        await readList(w);
      }
      await passTime(1_000);
      expect(nothingRunningCount()).toBe(11);
      await passTime(POLL_MS);
      expect(readsOf(w, "host.status", hostOf(0))).toBeGreaterThan(reads);
      expect(nothingRunningCount()).toBe(11);

      await answer(hostOf(0), idle(hostOf(0)));
      await advanceUntil(() => nothingRunningCount() === 12);
    },
  );

  it("shows a row's last answer on coming back to its page until its host answers again", async () => {
    const w = longListWorld(12, 0);
    const idle = w.state.hostStatus;
    w.state.hostStatus = (hostId) =>
      hostId === hostOf(0) ? ONE_TERMINAL : idle(hostId);
    await mountPanel(w);
    await advanceUntil(() => stateOf(0) !== stateOf(1));
    await advanceUntil(() => stateOf(1) === "Nothing running");
    const last = stateOf(0);

    goToPage(2);
    await passTime(60_000);
    const answer = holdAnswers(w, (hostId) => hostId === hostOf(0));
    const reads = readsOf(w, "host.status", hostOf(0));
    goToPage(1);
    await advanceUntil(() => readsOf(w, "host.status", hostOf(0)) > reads);

    expect(stateOf(0)).toContain(last);

    await answer(hostOf(0), idle(hostOf(0)));
    await advanceUntil(() => stateOf(0) === "Nothing running");
  });

  it("counts the idle hosts behind four that never answer once their time is up", async () => {
    const w = longListWorld(18, 0);
    const idle = w.state.hostStatus;
    const silent = hostRange(PAGE_ROWS, PAGE_ROWS + HOSTS_READ_AT_ONCE);
    w.state.hostStatus = (hostId) => {
      if (silent.includes(hostId)) return new Promise(() => undefined);
      return offFirstPage(hostId) ? idle(hostId) : ONE_TERMINAL;
    };
    await mountPanel(w);
    await advanceUntil(
      () => hostsAsked(w).length === PAGE_ROWS + HOSTS_READ_AT_ONCE,
    );

    await passTime(HOST_ANSWER_LIMIT_MS - 2_000);
    expect(nothingRunningCount()).toBe(0);

    await passTime(3_000);
    expect(nothingRunningCount()).toBe(18 - PAGE_ROWS - HOSTS_READ_AT_ONCE);
  });
});
