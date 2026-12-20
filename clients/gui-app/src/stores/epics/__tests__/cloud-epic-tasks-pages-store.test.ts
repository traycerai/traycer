import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashKey } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useCloudEpicTasksPagesStore,
  endCloudEpicTasksKeptPagesReadsForHost,
  endCloudEpicTasksKeptPagesReadsForScope,
  cloudEpicTasksFirstPageDispatchKeepsPages,
  cloudEpicTasksHasPendingKeptReopen,
  cloudEpicTasksHasPendingResetReopen,
  markCloudEpicTasksNextDispatchResetsPages,
  cloudEpicTasksKeptFetchCommits,
  cloudEpicTasksPendingReopenSeq,
  completeCloudEpicTasksFirstPageFetch,
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  endCloudEpicTasksKeptPagesRead,
  keepCloudEpicTasksRowsLeavingFirstPage,
  markCloudEpicTasksNextDispatchKeepsPages,
  readCloudEpicTasksFirstPageKeepingPages,
  registerCloudEpicTasksPageIdentity,
  resetCloudEpicTasksPageIdentity,
  resetCloudEpicTasksPagesForScope,
  resetLastViewedCloudEpicTasksPagesForScope,
  setCloudEpicTasksPagePinned,
  setCloudEpicTasksPageLocalHome,
  setCloudEpicTasksPageLocalHomeForUser,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { cloudEpicTasksQueryKey } from "@/lib/cloud-epic-tasks-query";

const IDENTITY = "host-a|user-a|{}";
const OTHER_IDENTITY = "host-b|user-b|{}";

function page(marker: string): ListTasksResponse {
  return { tasks: [], hasMore: true, nextCursor: marker };
}

function epicTask(epicId: string, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: `Epic ${epicId}`,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user-a",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned,
  };
}

function taskPage(...ids: readonly string[]): ListTasksResponse {
  return {
    tasks: ids.map((id) => epicTask(id, false)),
    hasMore: true,
    nextCursor: "next",
  };
}

function lastPage(...ids: readonly string[]): ListTasksResponse {
  return { ...taskPage(...ids), hasMore: false };
}

function pagesAsIds(identity: string): ReadonlyArray<ReadonlyArray<string>> {
  return (pagesFor(identity) ?? []).map((retained) =>
    retained.tasks.map((task) => task.epic?.light?.id ?? ""),
  );
}

function appendRetainedTail(...ids: readonly string[]): number {
  registerCloudEpicTasksPageIdentity(IDENTITY);
  const generation = cloudEpicTasksPageGeneration(IDENTITY);
  useCloudEpicTasksPagesStore
    .getState()
    .appendPage(IDENTITY, generation, taskPage(...ids));
  return generation;
}

function pendingRead(): {
  readonly settle: () => void;
  readonly read: () => Promise<void>;
} {
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { settle, read: () => settled };
}

function pagesFor(identity: string): readonly ListTasksResponse[] | undefined {
  return useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity];
}

describe("useCloudEpicTasksPagesStore", () => {
  beforeEach(() => {
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
      identitiesWithDisplacedRowsPage: new Set(),
    });
  });

  afterEach(() => {
    endCloudEpicTasksKeptPagesRead(IDENTITY);
    endCloudEpicTasksKeptPagesRead(OTHER_IDENTITY);
  });

  it("appends a page tagged with the current generation", () => {
    const generation = cloudEpicTasksPageGeneration(IDENTITY);
    const first = page("a");

    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(IDENTITY, generation, first);

    expect(pagesFor(IDENTITY)).toEqual([first]);
  });

  it("drops a late page whose generation was superseded by resetIdentity", () => {
    // A "Show more" fetch starts and captures the generation...
    const staleGeneration = cloudEpicTasksPageGeneration(IDENTITY);
    // ...then a refresh resets the identity while that fetch is in flight...
    useCloudEpicTasksPagesStore.getState().resetIdentity(IDENTITY);
    // ...and the stale fetch finally resolves.
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(IDENTITY, staleGeneration, page("stale"));

    // The reset list must NOT be revived by the late response.
    expect(pagesFor(IDENTITY)).toBeUndefined();
  });

  it("clears pages and bumps the generation on reset, then accepts a fresh fetch", () => {
    const g0 = cloudEpicTasksPageGeneration(IDENTITY);
    useCloudEpicTasksPagesStore.getState().appendPage(IDENTITY, g0, page("a"));

    useCloudEpicTasksPagesStore.getState().resetIdentity(IDENTITY);
    expect(pagesFor(IDENTITY)).toBeUndefined();

    const g1 = cloudEpicTasksPageGeneration(IDENTITY);
    expect(g1).toBe(g0 + 1);

    const fresh = page("fresh");
    useCloudEpicTasksPagesStore.getState().appendPage(IDENTITY, g1, fresh);
    expect(pagesFor(IDENTITY)).toEqual([fresh]);
  });

  it("scopes the generation per identity", () => {
    const otherGeneration = cloudEpicTasksPageGeneration("other-identity");

    useCloudEpicTasksPagesStore.getState().resetIdentity(IDENTITY);

    expect(cloudEpicTasksPageGeneration("other-identity")).toBe(
      otherGeneration,
    );
  });

  it("resets the same retained-tail bucket TanStack uses for reordered request keys", () => {
    const forwardRequest = {
      limit: 20,
      filters: { query: "local" },
      sort: "recent" as const,
      extensionPhaseVersion: "1",
      extensionEpicVersion: "1",
    };
    const reorderedRequest = {
      sort: "recent" as const,
      filters: { query: "local" },
      limit: 20,
      extensionEpicVersion: "1",
      extensionPhaseVersion: "1",
    };
    const forwardIdentity = cloudEpicTasksPageIdentity(
      "host-a",
      "user-a",
      forwardRequest,
    );
    const reorderedIdentity = cloudEpicTasksPageIdentity(
      "host-a",
      "user-a",
      reorderedRequest,
    );

    // This is not just equal objects: TanStack gives these insertion-order
    // variants one actual query cache slot. Their retained tails must use the
    // exact same canonical request identity, or first-page refresh resets a
    // different bucket and leaves the old tail renderable.
    expect(
      hashKey(cloudEpicTasksQueryKey("host-a", "user-a", forwardRequest)),
    ).toBe(
      hashKey(cloudEpicTasksQueryKey("host-a", "user-a", reorderedRequest)),
    );
    expect(forwardIdentity).toBe(
      `host-a|user-a|${hashKey(
        cloudEpicTasksQueryKey("host-a", "user-a", forwardRequest),
      )}`,
    );
    expect(reorderedIdentity).toBe(forwardIdentity);

    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(forwardIdentity, 0, page("old-tail"));
    resetCloudEpicTasksPageIdentity(reorderedIdentity);

    expect(pagesFor(forwardIdentity)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(forwardIdentity)).toBe(1);
  });

  it("rejects a stale first-tail response when a scope reset lands while it is still in flight", () => {
    const hostId = "host-a";
    const userId = "user-a";
    const identity = `${hostId}|${userId}|recent`;

    // `fetchNextPage` starting the FIRST "Show more" request for an identity
    // that has never appended a page or been reset before: it must register
    // the identity before capturing the generation it hands to the request,
    // or a reset landing during this exact window has nothing to advance.
    // This is the precise gap reproduced as
    // `{"captured":0,"afterReset":0,"accepted":1}`.
    registerCloudEpicTasksPageIdentity(identity);
    const capturedGeneration = cloudEpicTasksPageGeneration(identity);
    expect(capturedGeneration).toBe(0);

    // A scope-level reset lands while that first tail request is still in
    // flight.
    resetCloudEpicTasksPagesForScope(hostId, userId);
    expect(cloudEpicTasksPageGeneration(identity)).toBe(1);

    // The stale tail finally resolves after the refreshed first page has
    // already landed.
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(identity, capturedGeneration, page("stale-tail"));

    expect(pagesFor(identity)).toBeUndefined();
  });

  it("resets every pagination identity for one host and user", () => {
    const matchingFirst = "host-a|user-a|recent";
    const matchingSecond = "host-a|user-a|title";
    const otherUser = "host-a|user-b|recent";
    const state = useCloudEpicTasksPagesStore.getState();
    [matchingFirst, matchingSecond, otherUser].forEach((identity) => {
      state.appendPage(
        identity,
        cloudEpicTasksPageGeneration(identity),
        page(identity),
      );
    });

    resetCloudEpicTasksPagesForScope("host-a", "user-a");

    expect(pagesFor(matchingFirst)).toBeUndefined();
    expect(pagesFor(matchingSecond)).toBeUndefined();
    expect(pagesFor(otherUser)).toHaveLength(1);
    expect(cloudEpicTasksPageGeneration(matchingFirst)).toBe(1);
    expect(cloudEpicTasksPageGeneration(matchingSecond)).toBe(1);
    expect(cloudEpicTasksPageGeneration(otherUser)).toBe(0);
  });

  it("resets only last-viewed pagination identities for one host and user", () => {
    const lastViewed =
      'host-a|user-a|{"limit":20,"filters":null,"sort":"last-viewed"}';
    const recent = 'host-a|user-a|{"limit":20,"filters":null,"sort":"recent"}';
    const otherUser =
      'host-a|user-b|{"limit":20,"filters":null,"sort":"last-viewed"}';
    const state = useCloudEpicTasksPagesStore.getState();
    [lastViewed, recent, otherUser].forEach((identity) => {
      state.appendPage(identity, 0, page(identity));
    });

    resetLastViewedCloudEpicTasksPagesForScope("host-a", "user-a");

    expect(pagesFor(lastViewed)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(lastViewed)).toBe(1);
    expect(pagesFor(recent)).toHaveLength(1);
    expect(pagesFor(otherUser)).toHaveLength(1);
  });

  it("keeps a host id containing the separator inside its own scope", () => {
    // `a|b` is a valid host id (`git-rich-slot-ordering.test.ts` uses it).
    // Unencoded, the parsers read host `a` / user `b`: a scope reset for
    // (`a|b`, `user-a`) matched nothing, and a delete tombstone recorded for
    // that scope was looked up under the wrong one.
    const identity = cloudEpicTasksPageIdentity("a|b", "user-a", {
      limit: 20,
      filters: {},
      sort: "recent" as const,
      extensionPhaseVersion: "1",
      extensionEpicVersion: "1",
    });
    const state = useCloudEpicTasksPagesStore.getState();
    state.registerIdentity(identity);
    state.recordDeletedEpicIdsForScope("a|b", "user-a", ["epic-1"]);

    // The tombstone reaches this identity's scope, not host `a` / user `b`.
    state.appendPage(identity, 0, {
      tasks: [epicTask("epic-1", false), epicTask("epic-2", false)],
      hasMore: false,
    });
    expect(
      pagesFor(identity)?.flatMap((p) =>
        p.tasks.map((t) => t.epic?.light?.id ?? null),
      ),
    ).toEqual(["epic-2"]);

    resetCloudEpicTasksPagesForScope("a|b", "user-a");
    expect(pagesFor(identity)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(identity)).toBe(1);
  });

  it("patches one epic's pin bit across a scope's tails without resetting them", () => {
    const scopedIdentity = "host-a|user-a|recent";
    const otherUserIdentity = "host-a|user-b|recent";
    const state = useCloudEpicTasksPagesStore.getState();
    state.appendPage(scopedIdentity, 0, {
      tasks: [epicTask("epic-1", false), epicTask("epic-2", true)],
      hasMore: true,
      nextCursor: "next",
    });
    state.appendPage(otherUserIdentity, 0, {
      tasks: [epicTask("epic-1", false)],
      hasMore: false,
    });
    const untouchedBefore = pagesFor(otherUserIdentity);

    setCloudEpicTasksPagePinned("host-a", "user-a", "epic-1", true);

    const scopedPage = pagesFor(scopedIdentity)?.[0];
    expect(scopedPage?.tasks.map((task) => task.pinned)).toEqual([true, true]);
    // The page's non-task fields and the untouched scope keep their
    // identities, and the patch action itself is generation-neutral -
    // discarding the scope's tails after the pin commits is the mutation's
    // success handler's job (via resetCloudEpicTasksPagesForScope), not
    // this action's.
    expect(scopedPage?.nextCursor).toBe("next");
    expect(pagesFor(otherUserIdentity)).toBe(untouchedBefore);
    expect(cloudEpicTasksPageGeneration(scopedIdentity)).toBe(0);
  });

  it("is an identity-preserving no-op when the epic is absent or already in the requested state", () => {
    const scopedIdentity = "host-a|user-a|recent";
    useCloudEpicTasksPagesStore.getState().appendPage(scopedIdentity, 0, {
      tasks: [epicTask("epic-1", true)],
      hasMore: false,
    });
    const before = pagesFor(scopedIdentity);

    setCloudEpicTasksPagePinned("host-a", "user-a", "epic-1", true);
    setCloudEpicTasksPagePinned("host-a", "user-a", "epic-missing", true);

    expect(pagesFor(scopedIdentity)).toBe(before);
  });

  it("patches one epic's home marker across a scope's tails when promotion completes", () => {
    // The home-marker twin of the pin patch. Promotion completion used to
    // patch only the TanStack first page, so a row loaded through "Show
    // more" kept `home: "local"` here and its cloud-only actions stayed
    // disabled until a reset or refresh.
    const scopedIdentity = "host-a|user-a|recent";
    const state = useCloudEpicTasksPagesStore.getState();
    state.appendPage(scopedIdentity, 0, {
      tasks: [{ ...epicTask("epic-1", false), home: "local" }],
      hasMore: true,
      nextCursor: "next",
    });

    setCloudEpicTasksPageLocalHome("host-a", "user-a", "epic-1", false);

    const scopedPage = pagesFor(scopedIdentity)?.[0];
    // Promoted rows DROP the key rather than carrying `home: "cloud"`,
    // matching what a refetched page would hold.
    expect(scopedPage?.tasks[0]).not.toHaveProperty("home");
    expect(scopedPage?.nextCursor).toBe("next");

    setCloudEpicTasksPageLocalHome("host-a", "user-a", "epic-1", true);
    expect(pagesFor(scopedIdentity)?.[0]?.tasks[0]).toMatchObject({
      home: "local",
    });
  });

  it("patches one epic's home marker across every host's tails for the user, and no other user's", () => {
    // The open epic's session lives on one host; the History list showing
    // the row can be served by another (the app-wide effective host). The
    // fact is the epic's, so the user-scoped patch reaches both - and stops
    // at the user boundary, where the same epic id names another account's
    // view.
    const state = useCloudEpicTasksPagesStore.getState();
    const localRow = { ...epicTask("epic-1", false), home: "local" as const };
    for (const identity of [
      "host-a|user-a|recent",
      "host-b|user-a|recent",
      "host-a|user-b|recent",
    ]) {
      state.appendPage(identity, 0, { tasks: [localRow], hasMore: false });
    }

    setCloudEpicTasksPageLocalHomeForUser("user-a", "epic-1", false);

    expect(pagesFor("host-a|user-a|recent")?.[0]?.tasks[0]).not.toHaveProperty(
      "home",
    );
    expect(pagesFor("host-b|user-a|recent")?.[0]?.tasks[0]).not.toHaveProperty(
      "home",
    );
    expect(pagesFor("host-a|user-b|recent")?.[0]?.tasks[0]).toMatchObject({
      home: "local",
    });
  });

  it("keeps pages until the last overlapping kept-pages read settles", async () => {
    const older = pendingRead();
    const newer = pendingRead();
    const olderRead = readCloudEpicTasksFirstPageKeepingPages(
      IDENTITY,
      older.read,
    );
    const newerRead = readCloudEpicTasksFirstPageKeepingPages(
      IDENTITY,
      newer.read,
    );

    older.settle();
    await olderRead;
    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(true);

    newer.settle();
    await newerRead;
    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
  });

  it("stops keeping pages when a manual refresh ends the reads in flight", async () => {
    const inFlight = pendingRead();
    const read = readCloudEpicTasksFirstPageKeepingPages(
      IDENTITY,
      inFlight.read,
    );
    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(true);

    endCloudEpicTasksKeptPagesRead(IDENTITY);
    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);

    inFlight.settle();
    await read;
  });

  it("refuses a cursor page in flight when a displaced row has no retained page to follow", () => {
    registerCloudEpicTasksPageIdentity(IDENTITY);
    const generation = cloudEpicTasksPageGeneration(IDENTITY);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b"),
      taskPage("new", "a"),
    );
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(IDENTITY, generation, taskPage("c"));

    expect(pagesFor(IDENTITY)).toBeUndefined();
  });

  it("accepts a cursor page in flight when no row left the first page", () => {
    registerCloudEpicTasksPageIdentity(IDENTITY);
    const generation = cloudEpicTasksPageGeneration(IDENTITY);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b"),
      taskPage("a", "b"),
    );
    const cursorPage = taskPage("c");
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(IDENTITY, generation, cursorPage);

    expect(pagesFor(IDENTITY)).toEqual([cursorPage]);
  });

  it.each([
    ["a manual refresh", () => endCloudEpicTasksKeptPagesRead(IDENTITY)],
    [
      "an identity reset",
      () => useCloudEpicTasksPagesStore.getState().resetIdentity(IDENTITY),
    ],
    [
      "a scope clear",
      () => endCloudEpicTasksKeptPagesReadsForScope("host-a", "user-a"),
    ],
    ["a host clear", () => endCloudEpicTasksKeptPagesReadsForHost("host-a")],
    ["an every-host clear", () => endCloudEpicTasksKeptPagesReadsForHost(null)],
  ])("drops a pending reopen mark on %s", (_name, clear) => {
    markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);

    clear();

    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
  });

  it("clears pending reopen marks only inside the named scope and host", () => {
    markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);
    markCloudEpicTasksNextDispatchKeepsPages(OTHER_IDENTITY);

    endCloudEpicTasksKeptPagesReadsForScope("host-a", "user-a");
    endCloudEpicTasksKeptPagesReadsForHost("host-c");

    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
    expect(cloudEpicTasksFirstPageDispatchKeepsPages(OTHER_IDENTITY)).toBe(
      true,
    );
  });

  it("lists a row pushed below page 1 ahead of the retained tail", () => {
    const generation = appendRetainedTail("d");

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("new", "a", "b"),
    );

    expect(pagesAsIds(IDENTITY)).toEqual([["c"], ["d"]]);
    expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation);
  });

  it("keeps no ghost for a row removed from the middle of page 1", () => {
    const generation = appendRetainedTail("e");

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("new", "a", "c"),
    );

    expect(pagesAsIds(IDENTITY)).toEqual([["e"]]);
  });

  it("keeps no ghost when a removal lets a page 2 row rise to the bottom of page 1", () => {
    const generation = appendRetainedTail("d", "e");

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("a", "b", "d"),
    );

    expect(pagesAsIds(IDENTITY)).toEqual([["d", "e"]]);
  });

  it("resets the retained tail and bumps the generation when page 1 is replaced outright", () => {
    const generation = appendRetainedTail("d");

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b"),
      taskPage("x", "y"),
    );

    expect(pagesFor(IDENTITY)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation + 1);
  });

  it("resets the retained tail and bumps the generation when the refreshed page 1 has no more rows", () => {
    const generation = appendRetainedTail("d");

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b"),
      lastPage("a", "b"),
    );

    expect(pagesFor(IDENTITY)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation + 1);
  });

  it.each(["pending", "unavailable"] as const)(
    "leaves the retained tail alone when page 1 is %s",
    (cloudPage) => {
      const generation = appendRetainedTail("d");
      const before = pagesFor(IDENTITY);

      keepCloudEpicTasksRowsLeavingFirstPage(
        IDENTITY,
        generation,
        taskPage("a", "b"),
        {
          ...taskPage("x"),
          completeness: {
            cloudPage,
            facets: "partial",
            localRows: "none",
            sort: "loaded-union",
          },
        },
      );

      expect(pagesFor(IDENTITY)).toBe(before);
      expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation);
    },
  );

  it("drops the displaced page when its row returns to page 1", () => {
    const generation = appendRetainedTail("d");
    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("new", "a", "b"),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["c"], ["d"]]);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("new", "a", "b"),
      taskPage("c", "new", "a", "b"),
    );

    expect(pagesAsIds(IDENTITY)).toEqual([["d"]]);
    expect(
      useCloudEpicTasksPagesStore
        .getState()
        .identitiesWithDisplacedRowsPage.has(IDENTITY),
    ).toBe(false);
  });

  it("drops a displaced row that a tail row rose past to the bottom of page 1", () => {
    const generation = appendRetainedTail("d", "e");
    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("new", "a", "b"),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["c"], ["d", "e"]]);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("new", "a", "b"),
      taskPage("new", "a", "d"),
    );

    expect(pagesAsIds(IDENTITY)).toEqual([["d", "e"]]);
  });

  it("keeps a row below page 1 when a bumped row now ends it, and drops it when a removal does", () => {
    const generation = appendRetainedTail("d", "e");
    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("x", "c", "a"),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["b"], ["d", "e"]]);

    useCloudEpicTasksPagesStore.getState().resetIdentity(IDENTITY);
    const nextGeneration = appendRetainedTail("d", "e");
    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      nextGeneration,
      taskPage("a", "b", "c"),
      taskPage("x", "a", "c"),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["d", "e"]]);
  });

  describe("a reopen mark", () => {
    it("keeps pages across repeated checks until a fetch commits", () => {
      markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);

      expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(true);
      expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(true);
    });

    it("ends and counts a commit once a kept first-page fetch covering it completes", () => {
      const commitsBefore = cloudEpicTasksKeptFetchCommits(IDENTITY);
      markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);

      completeCloudEpicTasksFirstPageFetch(IDENTITY, {
        coveredReopenSeq: cloudEpicTasksPendingReopenSeq(IDENTITY),
        kept: true,
      });

      expect(cloudEpicTasksHasPendingKeptReopen(IDENTITY)).toBe(false);
      expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
      expect(cloudEpicTasksKeptFetchCommits(IDENTITY)).toBe(commitsBefore + 1);
    });

    it("keeps a newer mark when an older dispatch commits", () => {
      markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);
      const dispatchedSeq = cloudEpicTasksPendingReopenSeq(IDENTITY);
      markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);

      completeCloudEpicTasksFirstPageFetch(IDENTITY, {
        coveredReopenSeq: dispatchedSeq,
        kept: true,
      });

      expect(cloudEpicTasksHasPendingKeptReopen(IDENTITY)).toBe(true);
    });

    it("does not downgrade a pending reset to a keep, even inside a kept-pages read", async () => {
      markCloudEpicTasksNextDispatchResetsPages(IDENTITY);
      const resetSeq = cloudEpicTasksPendingReopenSeq(IDENTITY);
      const inFlight = pendingRead();
      const read = readCloudEpicTasksFirstPageKeepingPages(
        IDENTITY,
        inFlight.read,
      );

      markCloudEpicTasksNextDispatchKeepsPages(IDENTITY);

      expect(cloudEpicTasksHasPendingResetReopen(IDENTITY)).toBe(true);
      expect(cloudEpicTasksPendingReopenSeq(IDENTITY)).not.toBe(resetSeq);
      expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
      inFlight.settle();
      await read;
    });
  });

  it("ends a kept-pages read in flight as soon as a scope-wide reset covers it", async () => {
    const inFlight = pendingRead();
    const read = readCloudEpicTasksFirstPageKeepingPages(
      IDENTITY,
      inFlight.read,
    );

    endCloudEpicTasksKeptPagesReadsForScope("host-a", "user-a");

    expect(cloudEpicTasksFirstPageDispatchKeepsPages(IDENTITY)).toBe(false);
    inFlight.settle();
    await read;
  });

  it("resets the tail when a row unknown to every loaded page ends page 1, and keeps it when the row is in the tail", () => {
    const generation = appendRetainedTail("d", "e");
    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("a", "b", "d"),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["d", "e"]]);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      taskPage("a", "b", "c"),
      taskPage("a", "b", "x"),
    );

    expect(pagesFor(IDENTITY)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation + 1);
  });

  it("resets the tail when a tail row moved onto page 1 with new activity, and keeps it when the row is unchanged", () => {
    const ranked = (
      id: string,
      pinned: boolean,
      recentAt: number,
    ): ListTaskLight => ({ ...epicTask(id, pinned), recentAt });
    const previous: ListTasksResponse = {
      tasks: [
        ranked("p1", true, 0),
        ranked("p2", true, 0),
        ranked("c", false, 100),
      ],
      hasMore: true,
      nextCursor: "next",
    };
    const withBottom = (bottom: ListTaskLight): ListTasksResponse => ({
      ...previous,
      tasks: [ranked("p1", true, 0), ranked("p2", true, 0), bottom],
    });
    registerCloudEpicTasksPageIdentity(IDENTITY);
    const generation = cloudEpicTasksPageGeneration(IDENTITY);
    useCloudEpicTasksPagesStore.getState().appendPage(IDENTITY, generation, {
      tasks: [ranked("d", false, 90), ranked("e", false, 80)],
      hasMore: true,
      nextCursor: "next",
    });

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      previous,
      withBottom(ranked("d", false, 90)),
    );
    expect(pagesAsIds(IDENTITY)).toEqual([["d", "e"]]);

    keepCloudEpicTasksRowsLeavingFirstPage(
      IDENTITY,
      generation,
      previous,
      withBottom(ranked("d", false, 200)),
    );
    expect(pagesFor(IDENTITY)).toBeUndefined();
    expect(cloudEpicTasksPageGeneration(IDENTITY)).toBe(generation + 1);
  });

  it("keeps the tail when only activity moved on a Newest created list, and resets it on Recent", () => {
    const row = (id: string, activityAt: number): ListTaskLight => {
      const task = epicTask(id, false);
      return { ...task, recentAt: activityAt };
    };
    const page = (...rows: ListTaskLight[]): ListTasksResponse => ({
      tasks: rows,
      hasMore: true,
      nextCursor: "next",
    });
    const request = (sort: "recent" | "created-desc") => ({
      limit: 20,
      filters: null,
      sort,
      extensionPhaseVersion: "1",
      extensionEpicVersion: "1",
    });
    const bumped = page(row("a", 50), row("b", 99));
    const before = page(row("a", 50), row("b", 40));

    const [createdIdentity, recentIdentity] = (
      ["created-desc", "recent"] as const
    ).map((sort) => {
      const identity = cloudEpicTasksPageIdentity(
        "host-a",
        "user-a",
        request(sort),
      );
      registerCloudEpicTasksPageIdentity(identity);
      useCloudEpicTasksPagesStore
        .getState()
        .appendPage(
          identity,
          cloudEpicTasksPageGeneration(identity),
          page(row("c", 30), row("d", 20)),
        );
      keepCloudEpicTasksRowsLeavingFirstPage(
        identity,
        cloudEpicTasksPageGeneration(identity),
        before,
        bumped,
      );
      return identity;
    });

    expect(pagesAsIds(createdIdentity)).toEqual([["c", "d"]]);
    expect(cloudEpicTasksPageGeneration(createdIdentity)).toBe(0);
    expect(pagesFor(recentIdentity)).toBeUndefined();
  });
});
