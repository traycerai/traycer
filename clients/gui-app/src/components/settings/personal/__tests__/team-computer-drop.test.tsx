// A computer chosen inside a team is dropped, and a replacement shown, on one
// input only: the content of a successful answer of the team's own
// `environment.host.list`, given after the page started asking, that does not
// list it. A cached answer, a read in flight from before, an error and an
// authority refusal after an earlier success leave the choice, in the store
// and in the window's saved record, exactly as it was, and the page shows the
// saved computer or holds: it never shows another computer, and never says
// "<name> is no longer here." or offers to forget it.
vi.mock("@/lib/analytics", async () =>
  (await import("./local-pick-computer-away-mocks")).analyticsModule(),
);
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) =>
    (
      await import("./local-pick-computer-away-mocks")
    ).hostsRunningConfigurationModule(
      await importOriginal<
        typeof import("@/components/settings/environment/use-hosts-running-configuration")
      >(),
    ),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./local-pick-computer-away-mocks")).cloudChatQueriesModule(
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >(),
  ),
);
vi.mock(
  "@/hooks/environment/use-registered-host-environment-statuses",
  async (importOriginal) =>
    (await import("./local-pick-computer-away-mocks")).registeredStatusesModule(
      await importOriginal<
        typeof import("@/hooks/environment/use-registered-host-environment-statuses")
      >(),
    ),
);
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) =>
    (await import("./local-pick-computer-away-mocks")).minimumHostVersionModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >(),
    ),
);
vi.mock("@/components/settings/host-scope/use-host-options", async () =>
  (await import("./local-pick-computer-away-mocks")).hostOptionsModule(),
);
vi.mock("@/hooks/host/use-host-client-for", async () =>
  (await import("./local-pick-computer-away-mocks")).hostClientForModule(),
);
vi.mock("@/lib/host", async (importOriginal) =>
  (await import("./local-pick-computer-away-mocks")).libHostModule(
    await importOriginal<typeof import("@/lib/host")>(),
  ),
);

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  answerTeamHostList,
  authnAnswer,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  AWAY_HOST_ID,
  AWAY_HOST_NAME,
  CHOICE,
  OTHER_HOST_ID,
  OTHER_HOST_NAME,
  SAVED_CHOICE,
  SECONDS,
  TEAM_ID,
  TEAM_KEY,
  becomeWindow,
  chosenInside,
  deferred,
  expectTeamPicked,
  listAnswer,
  mountHostPage,
  pickTeamShowing,
  recordNameOf,
  recordRegionManifests,
  resetAwayFixture,
  saveRestorableChoice,
  savedHostOf,
  setAccountComputers,
  shownHostName,
  showsHost,
  teamRead,
  watchPage,
  type Deferred,
  type HostPageBuild,
  type PageFrames,
  type TeamRead,
} from "./local-pick-computer-away-support";

afterEach(resetAwayFixture);

/** What the team's list answers. */
type Answer =
  /** The read is under way and never settles. */
  | "never"
  /** A success naming G and D. */
  | "lists"
  /** Under way until the test lets it end, answering like `lists`. */
  | "listsLater"
  /** A success naming D only: G has left the team. */
  | "omits"
  /** A success naming nobody: the team runs no computer. */
  | "omitsAll"
  | "fails"
  /** The cloud no longer admits this account to the team. */
  | "refuses";

type Way = "ask" | "refetch" | "retry";

interface Step {
  readonly answer: Answer;
  /** `ask` is the page's own read; the others come after the page answered. */
  readonly way: Way;
  readonly outcome: "kept" | "drops";
}

function step(answer: Answer, way: Way, outcome: Step["outcome"]): Step {
  return { answer, way, outcome };
}

interface Row {
  readonly title: string;
  /** A window already on the team, or one a reload restored from its saved record. */
  readonly start: "live" | "reload";
  /** The answer cached before the page asked. */
  readonly before: "none" | "lists" | "omits";
  /** A refetch under way before the page asked, which would answer without G. */
  readonly inflight: boolean;
  /** The clock stands still, so a cached answer and the page's ask share a timestamp. */
  readonly frozenClock: boolean;
  readonly steps: readonly Step[];
  /** A second window has the same computer saved. */
  readonly otherWindow: boolean;
  /**
   * An answer omitting it is written into the team's list entry with
   * `setQueryData` while the page's own read is held, and the held read then
   * ends with `heldEnds`. A cache write is no answer of the list.
   */
  readonly cacheWrite: { readonly heldEnds: "lists" | "omits" } | null;
}

function row(input: Partial<Row> & Pick<Row, "title" | "steps">): Row {
  return {
    start: "live",
    before: "none",
    inflight: false,
    frozenClock: false,
    otherWindow: false,
    cacheWrite: null,
    ...input,
  };
}

const ROWS: readonly Row[] = [
  row({ title: "1. never answered", steps: [step("never", "ask", "kept")] }),
  row({
    title: "2. a cached answer listing it",
    before: "lists",
    steps: [step("never", "ask", "kept")],
  }),
  row({
    title: "3. a cached answer omitting it",
    before: "omits",
    steps: [step("never", "ask", "kept")],
  }),
  row({
    title: "3. a cached answer omitting it, after a reload",
    start: "reload",
    before: "omits",
    steps: [step("never", "ask", "kept")],
  }),
  row({
    title: "4. a read in flight from before, over no answer",
    inflight: true,
    steps: [step("listsLater", "ask", "kept")],
  }),
  row({
    title: "4. a read in flight from before, over a cached answer listing it",
    before: "lists",
    inflight: true,
    steps: [step("listsLater", "ask", "kept")],
  }),
  row({
    title: "4. a read in flight from before, over a cached answer omitting it",
    before: "omits",
    inflight: true,
    steps: [step("listsLater", "ask", "kept")],
  }),
  row({
    title: "5. a fresh success listing it",
    steps: [step("lists", "ask", "kept")],
  }),
  row({
    title:
      "5. a fresh success listing it, after a cached answer omitting it, on a stopped clock",
    before: "omits",
    frozenClock: true,
    steps: [step("lists", "ask", "kept")],
  }),
  row({
    title: "6. a fresh success omitting it: the team's other computer shows",
    steps: [step("omits", "ask", "drops")],
  }),
  row({
    title: "6. a fresh success omitting it: no computer is left to show",
    steps: [step("omitsAll", "ask", "drops")],
  }),
  row({
    title: "6. a fresh success omitting it, after a cached answer listing it",
    before: "lists",
    steps: [step("omits", "ask", "drops")],
  }),
  row({
    title: "6. a fresh success omitting it, after a reload",
    start: "reload",
    steps: [step("omits", "ask", "drops")],
  }),
  row({
    title: "7. a failure before any success",
    steps: [step("fails", "ask", "kept")],
  }),
  row({
    title:
      "7. a failure over a cached answer omitting it, then Retry's answer listing it",
    before: "omits",
    steps: [step("fails", "ask", "kept"), step("lists", "retry", "kept")],
  }),
  row({
    title: "7. a failure before any success, then Retry's answer omitting it",
    steps: [step("fails", "ask", "kept"), step("omits", "retry", "drops")],
  }),
  row({
    title: "8. a failure after a fresh success listing it",
    steps: [step("lists", "ask", "kept"), step("fails", "refetch", "kept")],
  }),
  row({
    title: "9. an authority refusal before any success",
    steps: [step("refuses", "ask", "kept")],
  }),
  row({
    title: "9. an authority refusal after a fresh success listing it",
    steps: [step("lists", "ask", "kept"), step("refuses", "refetch", "kept")],
  }),
  row({
    title:
      "9. an authority refusal after a fresh success listing it, after a reload",
    start: "reload",
    steps: [step("lists", "ask", "kept"), step("refuses", "refetch", "kept")],
  }),
  row({
    title: "10. a refusal, then access regained with an answer listing it",
    steps: [
      step("lists", "ask", "kept"),
      step("refuses", "refetch", "kept"),
      step("lists", "refetch", "kept"),
    ],
  }),
  row({
    title: "10. a refusal, then access regained with an answer omitting it",
    steps: [
      step("lists", "ask", "kept"),
      step("refuses", "refetch", "kept"),
      step("omits", "refetch", "drops"),
    ],
  }),
  row({
    title:
      "10. a refusal, then access regained with an answer listing it, after a reload",
    start: "reload",
    steps: [
      step("lists", "ask", "kept"),
      step("refuses", "refetch", "kept"),
      step("lists", "refetch", "kept"),
    ],
  }),
  row({
    title:
      "10. a refusal, then access regained with an answer omitting it, after a reload",
    start: "reload",
    steps: [
      step("lists", "ask", "kept"),
      step("refuses", "refetch", "kept"),
      step("omits", "refetch", "drops"),
    ],
  }),
  row({
    title:
      "12. a second window with the same computer saved: a fresh omission seen by one drops only its record",
    otherWindow: true,
    before: "lists",
    steps: [step("lists", "ask", "kept"), step("omits", "refetch", "drops")],
  }),
  row({
    title:
      "13. an omission written into the entry while the fresh read is held, then the read listing it",
    cacheWrite: { heldEnds: "lists" },
    steps: [step("listsLater", "ask", "kept")],
  }),
  row({
    title:
      "13. an omission written into the entry while the fresh read is held, then the read omitting it",
    cacheWrite: { heldEnds: "omits" },
    steps: [step("listsLater", "ask", "kept")],
  }),
];

function membersOf(
  answer: "lists" | "listsLater" | "omits" | "omitsAll",
): string[] {
  if (answer === "lists" || answer === "listsLater")
    return [AWAY_HOST_ID, OTHER_HOST_ID];
  return answer === "omits" ? [OTHER_HOST_ID] : [];
}

function readFor(answer: Answer): TeamRead {
  switch (answer) {
    case "never":
      return teamRead([], new Promise<void>(() => undefined));
    case "fails":
      return teamRead(new Error("The cloud did not answer."), null);
    case "refuses":
      // The cloud's own refusal answers it; see `armTeamList`.
      return teamRead([], null);
    case "listsLater":
      throw new Error("a read held until the test ends it is made with a gate");
    case "lists":
    case "omits":
    case "omitsAll":
      return teamRead(membersOf(answer), null);
  }
}

/** The window under test, and the harness its page is mounted in. */
interface PageWindow {
  readonly harness: TeamPageHarness;
  readonly build: (page: HostPageBuild) => ReactNode;
  readonly id: string;
}

const TEAM_HOSTS_PATH = `/environments/${encodeURIComponent(TEAM_ID)}/hosts`;

/** The refetch's own promise ends only when the read does, so it is not awaited. */
function refetchTeamList(win: PageWindow): void {
  act(() => {
    void invalidateEnvironmentReads(win.harness.queryClient, [
      "environment.host.list",
    ]);
  });
}

// authn's refusal of a read of the team's hosts (404 `environment_not_found`,
// 403 `environment_action_forbidden`) is what the page withholds a list for.
// It is the cloud's answer, so the host's own handler never sees it.
function armTeamList(win: PageWindow, answer: Answer): void {
  if (answer === "refuses") {
    answerTeamHostList(
      win.harness,
      TEAM_ID,
      authnAnswer(403, { code: "environment_action_forbidden" }),
    );
  } else {
    win.harness.cloudResponses.delete(`GET /api/v3${TEAM_HOSTS_PATH}`);
  }
}

function teamListRequests(win: PageWindow): number {
  return win.harness.cloudRequests.filter((request) =>
    new URL(request.url).pathname.endsWith(TEAM_HOSTS_PATH),
  ).length;
}

/**
 * As the app runs: an answer read a moment ago is fresh, and a page that
 * mounts reads it from the cache without asking again.
 */
function keepAnswersFresh(win: PageWindow): void {
  win.harness.queryClient.setDefaultOptions({
    queries: {
      ...win.harness.queryClient.getDefaultOptions().queries,
      staleTime: 60 * SECONDS,
      gcTime: 5 * 60 * SECONDS,
    },
  });
}

/** The page's own read: held until the test ends it, or answered as the step says. */
function pageAsk(
  spec: Row,
  first: Step,
): { readonly heldAsk: Deferred | null; readonly firstRead: TeamRead } {
  if (first.answer !== "listsLater") {
    return { heldAsk: null, firstRead: readFor(first.answer) };
  }
  const heldAsk = deferred();
  const members = membersOf(spec.cacheWrite?.heldEnds ?? "lists");
  return { heldAsk, firstRead: teamRead(members, heldAsk.promise) };
}

async function settled(win: PageWindow): Promise<void> {
  await waitFor(() => {
    expect(win.harness.queryClient.isFetching()).toBe(0);
  });
}

async function afterReadEnded(read: TeamRead): Promise<void> {
  await read.finished.promise;
}

/** Waits for the cloud to receive the read `turn` delivers. */
async function reached(
  win: PageWindow,
  turn: Step,
  read: TeamRead,
  requestsBefore: number,
): Promise<void> {
  if (turn.answer === "refuses") {
    await waitFor(() => {
      expect(teamListRequests(win)).toBeGreaterThan(requestsBefore);
    });
  } else await read.started.promise;
}

async function ended(
  win: PageWindow,
  turn: Step,
  read: TeamRead,
): Promise<void> {
  if (turn.answer === "refuses") {
    await settled(win);
  } else await afterReadEnded(read);
}

function expectKept(win: PageWindow): void {
  expectTeamPicked();
  expect(chosenInside()[TEAM_KEY]).toEqual(CHOICE);
  expect(savedHostOf(win.id)).toEqual(SAVED_CHOICE);
  expect([AWAY_HOST_NAME, null]).toContain(shownHostName());
}

async function expectDropped(win: PageWindow, answer: Answer): Promise<void> {
  await waitFor(() => {
    expect(chosenInside()[TEAM_KEY]).toBeUndefined();
    expect(savedHostOf(win.id)).toBeNull();
  });
  expectTeamPicked();
  if (answer === "omits") await showsHost(OTHER_HOST_NAME);
  else expect(shownHostName()).toBeNull();
}

/**
 * Every frame the page rendered until the choice was dropped: the saved
 * computer or none, never another computer's name, never a notice.
 */
function expectNoReplacement(frames: PageFrames): void {
  expect(frames.notices).toEqual([]);
  expect(frames.hostNames.filter((name) => name !== AWAY_HOST_NAME)).toEqual(
    [],
  );
  expect(frames.mentionsOfOther).toEqual([]);
}

/** The omission is written while the page's read is held; then the read ends. */
async function writeThenRelease(
  win: PageWindow,
  heldEnds: "lists" | "omits",
  held: {
    readonly page: { readonly beforeDrop: () => PageFrames };
    readonly heldAsk: Deferred;
    readonly firstRead: TeamRead;
  },
): Promise<void> {
  writeOmissionIntoTeamList(win);
  expectKept(win);
  expectNoReplacement(held.page.beforeDrop());
  held.heldAsk.resolve();
  await afterReadEnded(held.firstRead);
  await settled(win);
  await outcomeAfterCacheWrite(win, heldEnds);
}

async function outcomeAfterCacheWrite(
  win: PageWindow,
  heldEnds: "lists" | "omits",
): Promise<void> {
  if (heldEnds === "omits") {
    await expectDropped(win, "omits");
    return;
  }
  await showsHost(AWAY_HOST_NAME);
  expectKept(win);
}

/** After a drop the team's other computer shows, or none when it ran none. */
function expectFramesAfterDrop(spec: Row, afterDrop: () => PageFrames): void {
  const last = spec.steps[spec.steps.length - 1];
  const omitted =
    spec.cacheWrite?.heldEnds === "omits" || last.answer === "omits";
  if (last.outcome !== "drops" && spec.cacheWrite?.heldEnds !== "omits") return;
  const after = afterDrop();
  expect(after.notices).toEqual([]);
  expect(after.hostNames).toEqual(omitted ? [OTHER_HOST_NAME] : []);
}

/** Writes an answer without G into the team's list entry, under the entry's own key. */
function writeOmissionIntoTeamList(win: PageWindow): void {
  const entries = win.harness.queryClient
    .getQueryCache()
    .findAll()
    .filter((query) => {
      const key = JSON.stringify(query.queryKey);
      return key.includes("environment.host.list") && key.includes(TEAM_ID);
    });
  expect(entries).toHaveLength(1);
  act(() => {
    win.harness.queryClient.setQueryData(entries[0].queryKey, {
      hosts: [
        {
          ...reachableHost,
          hostId: OTHER_HOST_ID,
          hostLabel: OTHER_HOST_ID,
          reachable: true,
        },
      ],
    });
  });
}

/** Delivers `turn` after the page answered its first read, and checks its outcome. */
async function deliver(win: PageWindow, turn: Step): Promise<void> {
  const read = readFor(turn.answer);
  listAnswer.current = read;
  armTeamList(win, turn.answer);
  const requestsBefore = teamListRequests(win);
  if (turn.way === "retry") {
    fireEvent.click(await screen.findByTestId("host-scope-retry-lists"));
  } else {
    refetchTeamList(win);
  }
  await reached(win, turn, read, requestsBefore);
  await outcomeOf(win, turn, read);
}

async function outcomeOf(
  win: PageWindow,
  turn: Step,
  read: TeamRead,
): Promise<void> {
  if (turn.answer !== "never" && turn.answer !== "listsLater") {
    await ended(win, turn, read);
    await settled(win);
  }
  if (turn.outcome === "drops") {
    await expectDropped(win, turn.answer);
    return;
  }
  expectKept(win);
  if (turn.answer === "lists") await showsHost(AWAY_HOST_NAME);
}

/**
 * What is cached and what is under way before the page asks. The refetch
 * under way would answer without G, and ends when the returned function is
 * called; `ended` settles once it has.
 */
async function prepareCache(
  win: PageWindow,
  spec: Row,
  view: RenderResult,
): Promise<{
  readonly endInflight: (() => Promise<void>) | null;
}> {
  const live = spec.start === "live";
  const { before } = spec;
  if (before !== "none") {
    listAnswer.current = readFor(before);
    view.rerender(win.build({ section: null, seed: true, bridge: live }));
    await waitFor(() => {
      expect(screen.getByTestId("team-members-seed").textContent).toBe(
        `ready:${membersOf(before).join()}`,
      );
    });
  }
  if (!spec.inflight) return { endInflight: null };
  const gate = deferred();
  const inflight = teamRead(membersOf("omits"), gate.promise);
  listAnswer.current = inflight;
  if (spec.before === "none") {
    view.rerender(win.build({ section: null, seed: true, bridge: live }));
  } else {
    refetchTeamList(win);
  }
  await inflight.started.promise;
  return {
    endInflight: async () => {
      gate.resolve();
      await afterReadEnded(inflight);
    },
  };
}

/**
 * The other window opens after this one dropped its computer: its record was
 * not this window's to change, its saved computer is restored, the cached
 * omission is not its own answer, and only its own fresh one drops it.
 */
async function otherWindowOpens(
  win: PageWindow,
  other: string,
  recordOther: string | null,
): Promise<void> {
  expect(window.localStorage.getItem(recordNameOf(other))).toBe(recordOther);
  const recordA = window.localStorage.getItem(recordNameOf(win.id));
  cleanup();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
  becomeWindow(other);
  const gate = deferred();
  const ownAnswer = teamRead(membersOf("omits"), gate.promise);
  listAnswer.current = ownAnswer;
  render(win.build({ section: "host", seed: true, bridge: true }));
  await ownAnswer.started.promise;
  expectTeamPicked();
  expect(chosenInside()[TEAM_KEY]).toEqual(CHOICE);
  expect(savedHostOf(other)).toEqual(SAVED_CHOICE);
  expect(window.localStorage.getItem(recordNameOf(win.id))).toBe(recordA);

  gate.resolve();
  await afterReadEnded(ownAnswer);
  await waitFor(() => {
    expect(chosenInside()[TEAM_KEY]).toBeUndefined();
    expect(savedHostOf(other)).toBeNull();
  });
  expect(window.localStorage.getItem(recordNameOf(win.id))).toBe(recordA);
}

describe("A computer chosen inside a team: when the Host page drops it", () => {
  it.each(ROWS.map((spec) => [spec.title, spec] as const))(
    "%s",
    async (_title, spec) => {
      recordRegionManifests();
      if (spec.frozenClock) vi.useFakeTimers({ toFake: ["Date"] });
      setAccountComputers({
        awayListed: true,
        awayConnectivity: "connectable",
      });
      const other = "window-b";
      if (spec.otherWindow) saveRestorableChoice(other);
      const recordOther = window.localStorage.getItem(recordNameOf(other));
      const live = spec.start === "live";
      const seeded = spec.before !== "none" || spec.inflight;
      const { harness, build } = mountHostPage(true);
      await teamPageSignedIn();
      const win: PageWindow = { harness, build, id: browserTabId() };
      if (seeded) keepAnswersFresh(win);
      if (!live) saveRestorableChoice(win.id);
      const view = render(build({ section: null, seed: false, bridge: live }));
      const { endInflight } = await prepareCache(win, spec, view);

      // The page starts asking.
      const [first, ...later] = spec.steps;
      const { heldAsk, firstRead } = pageAsk(spec, first);
      listAnswer.current = firstRead;
      armTeamList(win, first.answer);
      const requestsBefore = teamListRequests(win);
      const page = watchPage();
      if (live) {
        pickTeamShowing(CHOICE);
        expect(savedHostOf(win.id)).toEqual(SAVED_CHOICE);
      }
      view.rerender(build({ section: "host", seed: seeded, bridge: true }));
      await reached(win, first, firstRead, requestsBefore);
      await outcomeOf(win, first, firstRead);
      for (const turn of later) await deliver(win, turn);

      if (endInflight !== null && heldAsk !== null) {
        // The read from before the page asked ends, answering without G. Then
        // the page's own read answers listing G, and the choice stands.
        await endInflight();
        heldAsk.resolve();
        await afterReadEnded(firstRead);
        await settled(win);
        await showsHost(AWAY_HOST_NAME);
        expectKept(win);
      }

      if (spec.cacheWrite !== null && heldAsk !== null) {
        await writeThenRelease(win, spec.cacheWrite.heldEnds, {
          page,
          heldAsk,
          firstRead,
        });
      }

      expectNoReplacement(page.beforeDrop());
      expectFramesAfterDrop(spec, page.afterDrop);
      if (spec.otherWindow) await otherWindowOpens(win, other, recordOther);
    },
  );
});
