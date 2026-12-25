import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ViewReplicaAddress } from "@traycer-clients/shared/view-replica/identity";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { ComputerLocalHomeHistoryRow } from "../test-support/history-wire-fixtures";
import {
  completeLocalHistoryRead,
  computerLocalHomeRow,
  incompleteLocalHistoryRead,
  poolListedTaskAt17,
  settledPoolPageAt16,
} from "../test-support/history-wire-fixtures";
import type { HistoryHostContribution } from "../compose-history-page";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  type SettledHistoryContribution,
  __resetHistoryContributionsForTests,
  applyHistoryContributionToCachedPage,
  noteUnfilteredHistoryContribution,
  startUnfilteredHistoryContributionRead,
  noteUnfilteredHistoryContributionPending,
  readHistoryHostContribution,
  unfilteredHistoryContribution,
  subscribeUnfilteredHistoryContributions,
} from "../history-local-contribution";

const ACCOUNT = "account-1";

const localTask = (id: string, recentAt: number): ComputerLocalHomeHistoryRow =>
  computerLocalHomeRow({
    id,
    title: id,
    recentAt,
    pinned: false,
    userId: ACCOUNT,
    createdAt: 1,
    updatedAt: 1,
  });

/** A real client whose host answers `epic.localHistory.read` from `answers`, in order. */
function clientAnswering(
  answers: readonly (LocalHistoryReadResponse | Error)[],
): {
  client: HostClient<typeof hostRpcRegistry>;
  asked: boolean[];
} {
  const asked: boolean[] = [];
  const queue = [...answers];
  const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    handlers: {
      "epic.localHistory.read": (params) => {
        asked.push(params.awaitComplete);
        const next = queue.shift();
        if (next === undefined) throw new Error("no scripted answer left");
        if (next instanceof Error) throw next;
        return next;
      },
    },
    requestId: () => "request",
  });
  const root = new HostClient({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  root.setRequestContext(
    createRequestContext({
      identity: identityFromAuthenticatedUser(
        createAuthenticatedUserFixture(undefined),
      ),
      bearerToken: "bearer",
      origin: "renderer",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
      cloudAuthorized: true,
    }),
  );
  return {
    client: root.createRequesterForHostId(mockLocalHostEntry.hostId),
    asked,
  };
}

const readFrom = (
  client: HostClient<typeof hostRpcRegistry> | null,
  options: {
    readonly signal: AbortSignal | undefined;
    readonly onIncomplete: (() => void) | null;
  },
) =>
  readHistoryHostContribution({
    client,
    filters: null,
    signal: options.signal,
    onIncomplete: options.onIncomplete,
  });

describe("readHistoryHostContribution", () => {
  it("contributes a complete answer", async () => {
    const complete = completeLocalHistoryRead([], [], ["gone"]);
    const { client, asked } = clientAnswering([complete]);

    const contribution = await readFrom(client, {
      signal: undefined,
      onIncomplete: null,
    });

    expect(contribution).toEqual({ kind: "contributed", read: complete });
    expect(asked).toEqual([false]);
  });

  it("is absent without a client, and on a failed read", async () => {
    expect(
      await readFrom(null, { signal: undefined, onIncomplete: null }),
    ).toEqual({ kind: "absent" });

    const { client } = clientAnswering([new Error("unreachable")]);
    expect(
      await readFrom(client, { signal: undefined, onIncomplete: null }),
    ).toEqual({ kind: "absent" });
  });

  it("rethrows when the caller aborted", async () => {
    const { client } = clientAnswering([new Error("unreachable")]);
    const controller = new AbortController();
    controller.abort(new Error("caller gone"));

    await expect(
      readFrom(client, { signal: controller.signal, onIncomplete: null }),
    ).rejects.toThrow();
  });

  it("re-reads once with awaitComplete after a store that may still open, telling the caller once", async () => {
    const complete = completeLocalHistoryRead([localTask("local", 7)], [], []);
    const { client, asked } = clientAnswering([
      incompleteLocalHistoryRead(true),
      complete,
    ]);
    const onIncomplete = vi.fn();

    const contribution = await readFrom(client, {
      signal: undefined,
      onIncomplete,
    });

    expect(contribution).toEqual({ kind: "contributed", read: complete });
    expect(asked).toEqual([false, true]);
    expect(onIncomplete).toHaveBeenCalledTimes(1);
  });

  it("is absent when the host will not complete", async () => {
    const { client, asked } = clientAnswering([
      incompleteLocalHistoryRead(false),
    ]);

    expect(
      await readFrom(client, { signal: undefined, onIncomplete: null }),
    ).toEqual({ kind: "absent" });
    expect(asked).toEqual([false]);
  });
});

describe("applyHistoryContributionToCachedPage", () => {
  afterEach(() => {
    __resetHistoryContributionsForTests();
  });

  const page: ListTasksResponse = settledPoolPageAt16(
    [
      poolListedTaskAt17({
        id: "a",
        title: "a",
        grant: null,
        pinned: false,
        recentAt: 5,
        updatedAt: 1,
      }),
      poolListedTaskAt17({
        id: "b",
        title: "b",
        grant: null,
        pinned: false,
        recentAt: 9,
        updatedAt: 1,
      }),
    ],
    { hasMore: false, nextCursor: undefined },
    ACCOUNT,
  );

  function address(requestScope: string): ViewReplicaAddress {
    return {
      accountId: ACCOUNT,
      service: "epic.listTasks",
      servingTier: "tier",
      requestScope,
    };
  }

  it("composes the pool's page alone, stating reduced coverage, when no host id is known", () => {
    const composed = applyHistoryContributionToCachedPage(
      page,
      address("{}"),
      null,
    );

    expect(composed?.tasks).toEqual(
      page.tasks.map((task) => ({ ...task, listedByPeerId: "tier" })),
    );
    expect(composed?.completeness).toMatchObject({
      facets: "partial",
      localRows: "truncated",
    });
  });

  it("holds the paint while the contribution is unlearned or pending", () => {
    expect(
      applyHistoryContributionToCachedPage(page, address("{}"), "host-1"),
    ).toBeNull();

    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      { kind: "absent" },
      startUnfilteredHistoryContributionRead(),
    );
    const abandon = noteUnfilteredHistoryContributionPending(ACCOUNT, "host-1");
    expect(
      applyHistoryContributionToCachedPage(page, address("{}"), "host-1"),
    ).toBeNull();
    abandon();
  });

  it("applies a learned contribution with the sort parsed from the request scope", () => {
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      {
        kind: "contributed",
        read: completeLocalHistoryRead([localTask("local", 7)], [], ["a"]),
      },
      startUnfilteredHistoryContributionRead(),
    );

    const composed = applyHistoryContributionToCachedPage(
      page,
      address(JSON.stringify({ sort: "recent" })),
      "host-1",
    );

    expect(composed?.tasks).toMatchObject([
      { epic: { light: { id: "b" } }, listedByPeerId: "tier" },
      { epic: { light: { id: "local" } }, listedByPeerId: "host-1" },
    ]);
    expect(composed?.completeness).toMatchObject({
      sort: "loaded-union",
      localRows: "present",
    });
  });

  it("does not order by recency when the scope's sort is not recent, or is unparseable", () => {
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      {
        kind: "contributed",
        read: completeLocalHistoryRead([localTask("local", 1)], [], []),
      },
      startUnfilteredHistoryContributionRead(),
    );

    const byTitle = applyHistoryContributionToCachedPage(
      page,
      address(JSON.stringify({ sort: "title-asc" })),
      "host-1",
    );
    expect(byTitle?.tasks.map((row) => row.epic?.light?.id)).toEqual([
      "local",
      "a",
      "b",
    ]);

    const garbled = applyHistoryContributionToCachedPage(
      page,
      address("not json"),
      "host-1",
    );
    expect(garbled?.tasks.map((row) => row.epic?.light?.id)).toEqual([
      "b",
      "a",
      "local",
    ]);
  });

  it("tells subscribers when a contribution is noted, until they unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeUnfilteredHistoryContributions(listener);

    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      { kind: "absent" },
      startUnfilteredHistoryContributionRead(),
    );
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      { kind: "absent" },
      startUnfilteredHistoryContributionRead(),
    );
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("noteUnfilteredHistoryContributionPending", () => {
  afterEach(() => {
    __resetHistoryContributionsForTests();
  });

  it("restores the absence it replaced when abandoned, telling subscribers", () => {
    const listener = vi.fn();
    subscribeUnfilteredHistoryContributions(listener);

    const abandon = noteUnfilteredHistoryContributionPending(ACCOUNT, "host-1");
    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toEqual({
      kind: "pending",
    });
    expect(listener).toHaveBeenCalledTimes(1);

    abandon();
    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("restores the previous learned state when abandoned", () => {
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      { kind: "absent" },
      startUnfilteredHistoryContributionRead(),
    );

    const abandon = noteUnfilteredHistoryContributionPending(ACCOUNT, "host-1");
    abandon();

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toEqual({
      kind: "absent",
    });
  });

  it("lets a later note win over a stale abandon", () => {
    const abandon = noteUnfilteredHistoryContributionPending(ACCOUNT, "host-1");
    const learned: HistoryHostContribution = {
      kind: "contributed",
      read: completeLocalHistoryRead([], [], ["gone"]),
    };
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      learned,
      startUnfilteredHistoryContributionRead(),
    );
    const listener = vi.fn();
    subscribeUnfilteredHistoryContributions(listener);

    abandon();

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBe(learned);
    expect(listener).not.toHaveBeenCalled();
  });

  it.each([
    ["A then B", true],
    ["B then A", false],
  ])(
    "releases the paint once both overlapping reads are abandoned, %s",
    (_order, abandonFirstHoldFirst) => {
      const abandonA = noteUnfilteredHistoryContributionPending(
        ACCOUNT,
        "host-1",
      );
      const abandonB = noteUnfilteredHistoryContributionPending(
        ACCOUNT,
        "host-1",
      );
      const [first, second] = abandonFirstHoldFirst
        ? [abandonA, abandonB]
        : [abandonB, abandonA];

      first();
      expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toEqual({
        kind: "pending",
      });
      second();

      expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBeUndefined();
    },
  );

  it("falls back to the earlier settled answer once overlapping reads are abandoned", () => {
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      { kind: "absent" },
      startUnfilteredHistoryContributionRead(),
    );
    const abandonA = noteUnfilteredHistoryContributionPending(
      ACCOUNT,
      "host-1",
    );
    const abandonB = noteUnfilteredHistoryContributionPending(
      ACCOUNT,
      "host-1",
    );

    abandonA();
    abandonB();

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toEqual({
      kind: "absent",
    });
  });

  it("clears every hold when an answer is noted, so later abandons change nothing", () => {
    const abandonA = noteUnfilteredHistoryContributionPending(
      ACCOUNT,
      "host-1",
    );
    const abandonB = noteUnfilteredHistoryContributionPending(
      ACCOUNT,
      "host-1",
    );
    const learned: HistoryHostContribution = {
      kind: "contributed",
      read: completeLocalHistoryRead([], [], ["gone"]),
    };
    noteUnfilteredHistoryContribution(
      ACCOUNT,
      "host-1",
      learned,
      startUnfilteredHistoryContributionRead(),
    );
    const listener = vi.fn();
    subscribeUnfilteredHistoryContributions(listener);

    abandonA();
    abandonB();

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBe(learned);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("noteUnfilteredHistoryContribution read ordering", () => {
  afterEach(() => {
    __resetHistoryContributionsForTests();
  });

  const older: HistoryHostContribution = {
    kind: "contributed",
    read: completeLocalHistoryRead([localTask("older", 1)], [], []),
  };
  const newer: HistoryHostContribution = {
    kind: "contributed",
    read: completeLocalHistoryRead([], [], ["gone"]),
  };

  it("drops an answer whose read started before the settled answer's read, though it resolved later", () => {
    noteUnfilteredHistoryContribution(ACCOUNT, "host-1", newer, 2);
    noteUnfilteredHistoryContribution(ACCOUNT, "host-1", older, 1);

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBe(newer);
  });

  it("replaces the settled answer with one whose read started later", () => {
    noteUnfilteredHistoryContribution(ACCOUNT, "host-1", older, 1);
    noteUnfilteredHistoryContribution(ACCOUNT, "host-1", newer, 2);

    expect(unfilteredHistoryContribution(ACCOUNT, "host-1")).toBe(newer);
  });

  describe("between two windows of one computer", () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: 1_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A window of its own: its own copy of the module. */
    async function openWindow() {
      vi.resetModules();
      const module = await import("../history-local-contribution");
      const handOn = () =>
        module.settledHistoryContribution(ACCOUNT, "host-1", null);
      return {
        /** Reads and learns `contribution` at the present time. */
        read: (contribution: HistoryHostContribution) =>
          module.noteUnfilteredHistoryContribution(
            ACCOUNT,
            "host-1",
            contribution,
            module.startUnfilteredHistoryContributionRead(),
          ),
        hold: () =>
          module.noteUnfilteredHistoryContributionPending(ACCOUNT, "host-1"),
        shown: () => module.unfilteredHistoryContribution(ACCOUNT, "host-1"),
        handOn,
        take: (answer: SettledHistoryContribution | null) => {
          if (answer === null) throw new Error("Expected an answer to take");
          module.noteHistoryContribution(ACCOUNT, "host-1", {
            filters: null,
            ...answer,
          });
        },
      };
    }

    it("keeps a newer answer over one another window read earlier", async () => {
      const here = await openWindow();
      const there = await openWindow();
      there.read(older);
      vi.setSystemTime(1_001);
      here.read(newer);

      vi.setSystemTime(5_000);
      here.take(there.handOn());

      expect(here.shown()).toBe(newer);
    });

    it("takes a newer answer, and releases the paint it answers", async () => {
      const here = await openWindow();
      const there = await openWindow();
      here.read(older);
      here.hold();
      vi.setSystemTime(1_001);
      there.read(newer);

      here.take(there.handOn());

      expect(here.shown()).toBe(newer);
    });

    it("keeps its own read that started after a taken one, though the clock went back", async () => {
      const here = await openWindow();
      const there = await openWindow();
      there.read(older);
      here.take(there.handOn());

      vi.setSystemTime(500);
      here.read(newer);

      expect(here.shown()).toBe(newer);
    });

    it("keeps a newer answer over one from a window that began several reads at once", async () => {
      const here = await openWindow();
      const there = await openWindow();
      for (let read = 0; read < 4; read += 1) there.read(older);
      vi.setSystemTime(1_001);
      there.read(older);
      vi.setSystemTime(1_002);
      here.read(newer);

      here.take(there.handOn());

      expect(here.shown()).toBe(newer);
    });

    it("does not take an answer begun in the same millisecond, whichever read of it", async () => {
      const here = await openWindow();
      const there = await openWindow();
      here.read(newer);
      there.read(older);
      there.read(older);

      here.take(there.handOn());

      expect(here.shown()).toBe(newer);
    });

    it("hands nothing on while the clock, once set back, is behind its answer", async () => {
      vi.setSystemTime(2_000);
      const here = await openWindow();
      const there = await openWindow();
      there.read(older);
      vi.setSystemTime(1_001);
      there.read(older);
      vi.setSystemTime(1_002);
      here.read(newer);

      expect(there.handOn()).toBeNull();
      expect(here.shown()).toBe(newer);

      vi.setSystemTime(2_000);
      expect(there.handOn()).not.toBeNull();
    });

    it("hands nothing on while a read is under way", async () => {
      const here = await openWindow();
      here.read(older);
      here.hold();

      expect(here.handOn()).toBeNull();
    });
  });
});
