import { describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import { live } from "@/lib/comm-graph/__tests__/held-stretch-fixture";
import {
  createCommGraphPairReader,
  type CommGraphPair,
  type CommGraphPairPage,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const PAIR_PAGE = "host.communicationGraph.readPairPage";
const FEED_PAGE = "host.communicationGraph.readPage";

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
    resumeCursor: head === 0 ? null : pairCursor(head),
  };
}

function relay(answers: {
  readonly pair: (request: PairRequest) => PairAnswer;
  readonly feed: (request: FeedRequest) => FeedAnswer;
}): HostClient<HostRpcRegistry> {
  let sent = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `page-${(sent += 1)}`,
      handlers: { [PAIR_PAGE]: answers.pair, [FEED_PAGE]: answers.feed },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

const noFeedPage = (): FeedAnswer => {
  throw new Error("The feed was not to be read");
};
const noPairPage = (): PairAnswer => {
  throw new Error("The pair was not to be read");
};

/** Where the live feed and the arms stand, which a case can move on. */
class Feeds {
  appliedThrough = pairCursor(10);
  teamRows: ReadonlyArray<ReadonlyArray<StretchRow>> = [];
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
  const read = createCommGraphPairReader({ epicId: "epic-1", client, feeds });
  return (pair, before) => read(pair, before, new AbortController().signal);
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
    const between = (
      id: number,
      from: string,
      to: string,
      peerEnd: "receiver" | "sender" | null,
    ): FeedAnswer["events"][number] => {
      const { eventId, ingestVersion, ...rest } = message(id);
      return {
        eventId,
        ingestVersion,
        originHostId: rest.originHostId,
        originSequence: id,
        kind: "a2a_message",
        capturedAt: rest.capturedAt,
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
    };
    const client = relay({
      pair: noPairPage,
      feed: () => ({
        taskId: "epic-1",
        events: [
          between(3, "agent-a", "agent-b", "receiver"),
          between(4, "agent-b", "agent-a", "sender"),
          // This task's own agent of the same id, writing to the other one.
          between(5, "agent-b", "agent-a", "receiver"),
          between(6, "agent-a", "agent-b", null),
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

  it("goes through a team's messages once over all pages, and no further back than the person's page", async () => {
    let visits = 0;
    const arm = Array.from({ length: 5_000 }, (_, index): StretchRow => {
      const id = index + 1;
      const isOfPair = id === 1_500 || id === 4_000;
      return {
        ...live(pairCursor(100_000 + id).eventId, id * 1_000, id),
        senderAgentId: isOfPair ? "agent-b" : "agent-c",
        receiverAgentId: "agent-a",
        get kind() {
          visits += 1;
          return "a2a_message" as const;
        },
      };
    });
    const feeds = new Feeds();
    feeds.appliedThrough = pairCursor(6_000);
    feeds.teamRows = [arm];
    const answers = [pairAnswer([3_000], 6_000), pairAnswer([], 6_000)];
    const client = relay({
      pair: () => answers.shift() ?? noPairPage(),
      feed: noFeedPage,
    });
    const read = readWith(client, feeds);

    const newest = await read(SAME_TASK, pairPosition(5_001));
    expect(idsOf(newest)).toEqual([3_000, 4_000]);
    if (newest.next === null) throw new Error("expected an older page");
    const oldest = await read(SAME_TASK, newest.next);

    expect(idsOf(oldest)).toEqual([1_500]);
    expect(oldest.next).toBeNull();
    expect(visits).toBe(arm.length);

    // A team's messages alone need no computer.
    expect(
      idsOf(await readWith(null, feeds)(SAME_TASK, pairPosition(5_001))),
    ).toEqual([1_500, 4_000]);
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
