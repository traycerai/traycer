import { describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import {
  createCommGraphPairReader,
  type CommGraphPair,
  type CommGraphPairPage,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import type { CommGraphDrawnArm } from "@/lib/comm-graph/comm-graph-composition";
import type { StretchPlace } from "@/lib/comm-graph/held-stretch";
import {
  attachEnvironmentGraph,
  watchEnvironmentGraph,
} from "@/lib/environment-arm/environment-graph-access";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const PAIR_PAGE = "host.communicationGraph.readPairPage";
const FEED_PAGE = "host.communicationGraph.readPage";
const TEAM_PAIR_PAGE = "environment.communicationGraph.readPairPage";
const TEAM_FEED_PAGE = "environment.communicationGraph.readPage";
const TEAM_TEXTS = "environment.communicationGraph.readDetails";
const TEAM = { epicId: "epic-1", environmentId: "environment-1" };

type PairRequest = RequestOfMethod<HostRpcRegistry, typeof PAIR_PAGE>;
type PairAnswer = ResponseOfMethod<HostRpcRegistry, typeof PAIR_PAGE>;
type FeedRequest = RequestOfMethod<HostRpcRegistry, typeof FEED_PAGE>;
type FeedAnswer = ResponseOfMethod<HostRpcRegistry, typeof FEED_PAGE>;

const SAME_TASK: CommGraphPair = {
  a: "agent-a",
  b: "agent-b",
  farTask: null,
  isFarIdKnownHere: true,
};
const OTHER_TASK: CommGraphPair = { ...SAME_TASK, farTask: "epic-2" };

function message(id: number) {
  return pairEvent({
    id,
    from: "agent-a",
    to: "agent-b",
    messageText: `message ${id}`,
    originRefId: `receipt-${id}`,
  });
}

/** Every message has its number as its version, and the head is at `head`. */
function pairAnswer(ids: ReadonlyArray<number>, head: number): PairAnswer {
  return {
    result: "page",
    events: ids.map(message),
    next: ids.length === 0 ? null : pairPosition(ids[0]),
    newer: null,
    anchor: null,
    resumeCursor: head === 0 ? null : pairCursor(head),
  };
}

function clientOf(
  handlers: MockHandlerMap<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  let sent = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `page-${(sent += 1)}`,
      handlers,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

const relay = (answers: {
  readonly pair: (request: PairRequest) => PairAnswer;
  readonly feed: (request: FeedRequest) => FeedAnswer;
}): HostClient<HostRpcRegistry> =>
  clientOf({ [PAIR_PAGE]: answers.pair, [FEED_PAGE]: answers.feed });

/** Between the two, as a page of a whole feed has it: without its text. */
function pagedMessage(
  id: number,
  from: string,
  to: string,
  peerEnd: "receiver" | "sender" | null,
): FeedAnswer["events"][number] {
  const { eventId, ingestVersion, capturedAt, originHostId } = message(id);
  return {
    eventId,
    ingestVersion,
    originHostId,
    originSequence: id,
    kind: "a2a_message",
    capturedAt,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    noticeReason: null,
    peerEpicId: peerEnd === null ? null : "epic-2",
    peerEnd,
    historicalUpload: false,
  };
}

const refused = (method: string): HostRpcError =>
  new HostRpcError({
    code: "FORBIDDEN",
    message: "The person may not read it",
    requestId: "refused",
    method,
    fatalDetails: null,
  });

const noFeedPage = (): FeedAnswer => {
  throw new Error("The feed was not to be read");
};
const noPairPage = (): PairAnswer => {
  throw new Error("The pair was not to be read");
};

/** Where the live feed and the arms stand, which a case can move on. */
class Feeds {
  appliedThrough = pairCursor(10);
  drawnArms: ReadonlyArray<CommGraphDrawnArm> = [];
  deletedBelow = 0;
  disposed = false;
  readonly isDisposed = (): boolean => this.disposed;
  readonly getPublishedGraph = (): { readonly deletedBelow: number } => ({
    deletedBelow: this.deletedBelow,
  });
}

function readWith(
  client: HostClient<HostRpcRegistry> | null,
  feeds: Feeds,
): (pair: CommGraphPair, before: StretchPlace) => Promise<CommGraphPairPage> {
  const read = createCommGraphPairReader({
    epicId: "epic-1",
    client,
    pool: null,
    graph: feeds,
  });
  return (pair, before) =>
    read(pair, { feed: null, before }, new AbortController().signal);
}

/** Reads the team's feed, which the graph has up to version 10. */
function readTeamWith(
  handlers: MockHandlerMap<HostRpcRegistry>,
  feeds: Feeds,
): (pair: CommGraphPair) => Promise<CommGraphPairPage> {
  feeds.drawnArms = [
    {
      environmentId: TEAM.environmentId,
      lifetime: {},
      readScope: {},
      appliedThrough: pairCursor(10),
    },
  ];
  const read = createCommGraphPairReader({
    epicId: TEAM.epicId,
    client: null,
    pool: clientOf(handlers),
    graph: feeds,
  });
  return (pair) =>
    read(
      pair,
      { feed: TEAM.environmentId, before: pairPosition(20) },
      new AbortController().signal,
    );
}

const idsOf = ({ rows }: CommGraphPairPage): number[] =>
  rows.map((row) => row.id);

describe("a pair panel's reader", () => {
  it("leaves out what the live feed has yet to bring, and what is deleted by then", async () => {
    const feeds = new Feeds();
    const asked: PairRequest[] = [];
    const client = relay({
      pair: (request) => {
        asked.push(request);
        feeds.deletedBelow = 3;
        feeds.appliedThrough = pairCursor(11);
        return pairAnswer([2, 3, 11, 12], 12);
      },
      feed: noFeedPage,
    });

    const page = await readWith(client, feeds)(SAME_TASK, pairPosition(20));

    expect(idsOf(page)).toEqual([3, 11]);
    expect(page.next).toEqual(pairPosition(2));
    expect(page.rows[0]).toMatchObject({ messageText: "message 3" });
    expect(asked).toEqual([
      expect.objectContaining({
        sides: { a: ["agent-a"], b: ["agent-b"] },
        before: pairPosition(20),
        maxRows: 200,
      }),
    ]);
  });

  it("asks once more for a page from before what the live feed has brought", async () => {
    const heads = [9, 10, 9, 9];
    const client = relay({
      pair: () => pairAnswer([5], heads.shift() ?? 0),
      feed: noFeedPage,
    });
    const read = readWith(client, new Feeds());

    expect(idsOf(await read(SAME_TASK, pairPosition(20)))).toEqual([5]);
    await expect(read(SAME_TASK, pairPosition(20))).rejects.toThrow(
      "predates the applied feed",
    );
    expect(heads).toEqual([]);
  });

  it("takes a page without a cursor only while the feed has brought nothing", async () => {
    const feeds = new Feeds();
    const client = relay({ pair: () => pairAnswer([], 0), feed: noFeedPage });
    const read = readWith(client, feeds);
    await expect(read(SAME_TASK, pairPosition(20))).rejects.toThrow();

    feeds.appliedThrough = pairCursor(0);

    expect(await read(SAME_TASK, pairPosition(20))).toEqual({
      rows: [],
      next: null,
    });
  });

  it("reads the feed for a pair with another task, by which end is in it", async () => {
    const client = relay({
      pair: noPairPage,
      feed: () => ({
        taskId: "epic-1",
        events: [
          pagedMessage(3, "agent-a", "agent-b", "receiver"),
          pagedMessage(4, "agent-b", "agent-a", "sender"),
          // This task's own agent of the same id, writing to the other one.
          pagedMessage(5, "agent-b", "agent-a", "receiver"),
          pagedMessage(6, "agent-a", "agent-b", null),
        ],
        next: pairPosition(3),
        resumeCursor: pairCursor(10),
        chats: [],
      }),
    });

    const page = await readWith(client, new Feeds())(
      OTHER_TASK,
      pairPosition(20),
    );

    expect(idsOf(page)).toEqual([3, 4]);
    expect(page.rows[0].detailsMissing).toBe(true);
  });

  it("takes no page of the feed that leads no further back", async () => {
    const feed = (): FeedAnswer => ({
      taskId: "epic-1",
      events: [],
      next: pairPosition(9),
      resumeCursor: pairCursor(10),
      chats: [],
    });
    const read = readWith(relay({ pair: noPairPage, feed }), new Feeds());

    await expect(read(OTHER_TASK, pairPosition(9))).rejects.toThrow(
      "leads no further back",
    );
  });

  it("reads the feed from then on where the cloud has no pages of a pair", async () => {
    let pairPages = 0;
    const client = relay({
      pair: () => {
        pairPages += 1;
        return { result: "unavailable", reason: "index-missing" };
      },
      feed: () => ({
        taskId: "epic-1",
        events: [],
        next: null,
        resumeCursor: pairCursor(10),
        chats: [],
      }),
    });
    const read = readWith(client, new Feeds());

    await read(SAME_TASK, pairPosition(20));
    await read(SAME_TASK, pairPosition(20));

    expect(pairPages).toBe(1);
  });

  it("brings nothing once the feed is another person's, nor what was on its way", async () => {
    const feeds = new Feeds();
    const client = relay({
      pair: () => {
        feeds.disposed = true;
        return pairAnswer([5], 10);
      },
      feed: noFeedPage,
    });

    await expect(
      readWith(client, feeds)(SAME_TASK, pairPosition(20)),
    ).rejects.toThrow("The graph feed changed");
  });
});

describe("a pair panel's reader of a team's feed", () => {
  it("leaves out what the team's arm has yet to bring, and knows no deletion", async () => {
    const feeds = new Feeds();
    feeds.deletedBelow = 1_000;
    const requests: unknown[] = [];
    const read = readTeamWith(
      {
        [TEAM_PAIR_PAGE]: (request) => {
          requests.push(request);
          return pairAnswer([2, 10, 11], 11);
        },
      },
      feeds,
    );

    const page = await read(SAME_TASK);

    expect(idsOf(page)).toEqual([2, 10]);
    expect(page.next).toEqual(pairPosition(2));
    expect(page.rows[0]).toMatchObject({
      environmentId: TEAM.environmentId,
      messageText: "message 2",
    });
    expect(requests).toEqual([
      {
        ...TEAM,
        sides: { a: ["agent-a"], b: ["agent-b"] },
        before: pairPosition(20),
        maxRows: 200,
        maxBytes: 1024 * 1024,
      },
    ]);
  });

  it("asks once more for a page from before what the arm has brought", async () => {
    const heads = [9, 10, 9, 9];
    const read = readTeamWith(
      { [TEAM_PAIR_PAGE]: () => pairAnswer([5], heads.shift() ?? 0) },
      new Feeds(),
    );

    expect(idsOf(await read(SAME_TASK))).toEqual([5]);
    await expect(read(SAME_TASK)).rejects.toThrow("predates the applied feed");
    expect(heads).toEqual([]);
  });

  it("brings nothing of an arm that started again on the way", async () => {
    const feeds = new Feeds();
    const read = readTeamWith(
      {
        [TEAM_PAIR_PAGE]: () => {
          feeds.drawnArms = [{ ...feeds.drawnArms[0], lifetime: {} }];
          return pairAnswer([5], 10);
        },
      },
      feeds,
    );

    await expect(read(SAME_TASK)).rejects.toThrow("The team's feed changed");
  });

  it("reads the team's feed with the texts for a pair with another task", async () => {
    const asked: string[][] = [];
    const read = readTeamWith(
      {
        [TEAM_FEED_PAGE]: () => ({
          taskId: "epic-1",
          events: [
            pagedMessage(3, "agent-a", "agent-b", "receiver"),
            pagedMessage(4, "agent-b", "agent-a", "sender"),
            pagedMessage(5, "agent-a", "agent-b", null),
          ],
          next: pairPosition(3),
          resumeCursor: pairCursor(10),
          chats: [],
        }),
        [TEAM_TEXTS]: ({ eventIds }) => {
          asked.push(eventIds);
          // The other one has been taken back since.
          return {
            entries: [
              {
                eventId: pairCursor(4).eventId,
                messageText: "with its text",
                originKind: null,
                originChatId: null,
                originRefId: null,
              },
            ],
            settledCount: eventIds.length,
          };
        },
      },
      new Feeds(),
    );

    const page = await read(OTHER_TASK);

    expect(asked).toEqual([[pairCursor(3).eventId, pairCursor(4).eventId]]);
    expect(page.rows).toMatchObject([
      { id: 4, messageText: "with its text", detailsMissing: false },
    ]);
    expect(page.next).toEqual(pairPosition(3));
  });

  it("tells all that read the team's feed when it is refused, unless the task was attached since", async () => {
    const onRefused = vi.fn();
    const stop = watchEnvironmentGraph(TEAM, {
      onRefused,
      onAttached: () => undefined,
    });
    const refuse = (method: string) => () => {
      throw refused(method);
    };
    const texts = readTeamWith(
      {
        [TEAM_FEED_PAGE]: () => ({
          taskId: "epic-1",
          events: [pagedMessage(3, "agent-a", "agent-b", "receiver")],
          next: null,
          resumeCursor: pairCursor(10),
          chats: [],
        }),
        [TEAM_TEXTS]: refuse(TEAM_TEXTS),
      },
      new Feeds(),
    );
    const pages = readTeamWith(
      {
        [TEAM_PAIR_PAGE]: refuse(TEAM_PAIR_PAGE),
        [TEAM_FEED_PAGE]: refuse(TEAM_FEED_PAGE),
      },
      new Feeds(),
    );

    await expect(pages(SAME_TASK)).rejects.toThrow();
    expect(onRefused).toHaveBeenCalledTimes(1);
    await expect(pages(OTHER_TASK)).rejects.toThrow();
    expect(onRefused).toHaveBeenCalledTimes(2);
    await expect(texts(OTHER_TASK)).rejects.toThrow();
    expect(onRefused).toHaveBeenCalledTimes(3);

    const late = readTeamWith(
      {
        [TEAM_PAIR_PAGE]: () => {
          attachEnvironmentGraph(TEAM);
          throw refused(TEAM_PAIR_PAGE);
        },
      },
      new Feeds(),
    );
    await expect(late(SAME_TASK)).rejects.toThrow();
    expect(onRefused).toHaveBeenCalledTimes(3);
    stop();
  });
});

it("does not read a pair while the drawn arm has no applied cursor", async () => {
  const page = vi.fn(() => pairAnswer([3], 10));
  const feeds = new Feeds();
  const read = readTeamWith({ [TEAM_PAIR_PAGE]: page }, feeds);
  feeds.drawnArms = feeds.drawnArms.map((arm) => ({
    ...arm,
    appliedThrough: null,
  }));

  await expect(read(SAME_TASK)).rejects.toThrow("The team's feed changed");
  expect(page).not.toHaveBeenCalled();
});

it("drops an outstanding pair page after the arm recovers from a cursor reset", async () => {
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<PairAnswer>();
  const feeds = new Feeds();
  const read = readTeamWith(
    {
      [TEAM_PAIR_PAGE]: () => {
        started.resolve();
        return answer.promise;
      },
    },
    feeds,
  );
  const pending = read(SAME_TASK);
  await started.promise;
  // The graph still draws the same arm, but a new opening page put its cursor back.
  feeds.drawnArms = feeds.drawnArms.map((arm) => ({
    ...arm,
    readScope: {},
    appliedThrough: pairCursor(12),
  }));
  answer.resolve(pairAnswer([3], 12));
  await expect(pending).rejects.toThrow("The team's feed changed");
});
