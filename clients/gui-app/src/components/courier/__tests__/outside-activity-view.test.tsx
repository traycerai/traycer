import {
  DAY_ONE,
  ENG,
  asListed,
  drawRun,
  outsideDelivery,
  outsideRow,
  priya,
  queuedOutside,
  posted,
  turn,
} from "./courier-outside-folds-support";
import { foldOutsideActivity } from "../courier-outside-folds";
import { activityTabLine } from "../outside-activity-tab";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { windowOf } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { ReactElement, ReactNode } from "react";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActivityLine,
  Conversation,
  OutsidePart,
} from "@/components/courier/outside-activity";
import type {
  OutsideArrival,
  OutsidePost,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import { OutsideActivityView } from "@/components/courier/outside-activity-view";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import type { OutsideActivityFilter } from "@/stores/epics/canvas/types";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  chatProjection,
  coolAllEpics,
  updateWarmEpicChat,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: ({ message }: { readonly message: ChatMessage }) => (
    <div data-testid="expanded-message">{message.content}</div>
  ),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => undefined,
}));

const openTile = vi.fn();
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));

const NODE = makeOutsideActivityTileRef({
  epicId: "activity-epic",
  chatId: "reviewer",
  hostId: "host-a",
  ownerUserId: "viewer-a",
  courier: true,
  lineId: "activity-line",
  day: 0,
  place: null,
  name: "Slack",
  filter: "all",
});

function group(input: {
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly ordinal: number;
  readonly answered: number;
  readonly unanswered: number;
}): Conversation {
  const model: ChatMessage = {
    ...makeMessage(input.ordinal, "user"),
    id: input.id,
    content: input.content,
  };
  const part: OutsidePart = {
    row: {
      kind: "hydrated",
      key: input.id,
      ordinal: input.ordinal,
      model,
      part: null,
    },
    at: input.ordinal,
    arrival: null,
    post: null,
    answers: undefined,
    send: null,
  };
  return {
    id: input.id,
    place: JSON.stringify(["slack", input.name]),
    name: input.name,
    provider: "slack",
    parts: [part],
    at: input.ordinal,
    count: input.answered + input.unanswered,
    answered: input.answered,
    unanswered: input.unanswered,
    resolved: 0,
    active: 0,
    failed: 0,
  };
}

function line(conversations: ReadonlyArray<Conversation>): ActivityLine {
  const answered = conversations.reduce((sum, item) => sum + item.answered, 0);
  const unanswered = conversations.reduce(
    (sum, item) => sum + item.unanswered,
    0,
  );
  const failed = conversations.reduce((sum, item) => sum + item.failed, 0);
  return {
    id: "activity-line",
    day: 0,
    providers: ["slack"],
    name: "#eng",
    counts: [],
    conversations: [...conversations],
    answered,
    unanswered,
    count: conversations.reduce((sum, item) => sum + item.count, 0),
    active: 0,
    failed,
    complete: true,
    replySearchAfter: null,
  };
}

const ANSWERED = group({
  id: "answered-row",
  name: "Alex",
  content: "The release is ready.",
  ordinal: 4,
  answered: 2,
  unanswered: 0,
});
const UNANSWERED = group({
  id: "unanswered-row",
  name: "Priya",
  content: "Please review this change.",
  ordinal: 9,
  answered: 0,
  unanswered: 3,
});

const FILTER: OutsideActivityFilter = "all";

beforeEach(() => {
  installLegendListViewportMetrics();
  installLegendListTestClock();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  restoreLegendListTestClock();
  vi.restoreAllMocks();
});

function TabChoices({ children }: { readonly children: ReactNode }) {
  return (
    <ActivityGroupOpenStoreProvider store={null}>
      {children}
    </ActivityGroupOpenStoreProvider>
  );
}

function renderView(view: ReactElement) {
  return render(view, { wrapper: TabChoices });
}

describe("OutsideActivityView", () => {
  it("shows exact large counts in each live filter label", () => {
    const large = group({
      id: "large-thread",
      name: "Priya",
      content: "The latest conversation update.",
      ordinal: 20_000,
      answered: 12_345,
      unanswered: 7_655,
    });
    renderView(
      <OutsideActivityView
        node={NODE}
        line={line([large])}
        onFilter={vi.fn()}
        onDemand={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "All 20,000" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Answered 12,345" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Not answered 7,655" }),
    ).toBeTruthy();
  });

  it("shows and selects Not sent only when failed posts exist", async () => {
    const noFailures = line([ANSWERED, UNANSWERED]);
    const onFilter = vi.fn<(filter: OutsideActivityFilter) => void>();
    const view = renderView(
      <OutsideActivityView
        node={NODE}
        line={noFailures}
        onFilter={onFilter}
        onDemand={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Not sent/ })).toBeNull();

    const failed = {
      ...ANSWERED,
      id: "failed-row",
      name: "Failed thread",
      count: 1,
      answered: 0,
      unanswered: 0,
      failed: 1,
    };
    const failedLine = line([
      { ...ANSWERED, answered: 9, count: 9 },
      { ...UNANSWERED, unanswered: 33, count: 33 },
      failed,
    ]);
    view.rerender(
      <OutsideActivityView
        node={NODE}
        line={failedLine}
        onFilter={onFilter}
        onDemand={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "All 43" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answered 9" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Not answered 33" }),
    ).toBeTruthy();
    const notSent = screen.getByRole("button", { name: "Not sent 1" });
    expect(notSent.className).toContain("text-destructive");
    fireEvent.click(notSent);
    expect(onFilter).toHaveBeenLastCalledWith("failed");

    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "failed" }}
        line={failedLine}
        onFilter={onFilter}
        onDemand={vi.fn()}
      />,
    );
    await settleLegendList();
    expect(screen.getByRole("button", { name: /Failed thread/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Alex/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Priya/ })).toBeNull();
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "failed" }}
        line={noFailures}
        onFilter={onFilter}
        onDemand={vi.fn()}
      />,
    );
    expect(onFilter).toHaveBeenLastCalledWith("all");
    expect(screen.queryByRole("button", { name: /Not sent/ })).toBeNull();
  });

  it("shows the answering worker only if the task can open that chat", async () => {
    const epicId = "worker-answer";
    warmEpic(epicId, [
      chatProjection("jo", {
        chatKind: "agent",
        title: "Jo",
        hostId: "host-b",
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (!handle) throw new Error("task did not warm");
    const part = ANSWERED.parts[0];
    const arrival: OutsideArrival = {
      kind: "arrival",
      provider: "slack",
      placeId: "C",
      name: "Alex",
      conversation: "thread",
      messageId: "answered-row",
      category: "message",
      count: 1,
      replyable: false,
      activity: "ended",
      at: 4,
      workerAnswer: { chatId: "jo", sendId: "send" },
    };
    const view = (incoming: OutsideArrival) => (
      <EpicSessionContext value={handle}>
        <TabChoices>
          <OutsideActivityView
            node={{ ...NODE, epicId }}
            line={line([
              { ...ANSWERED, parts: [{ ...part, arrival: incoming }] },
            ])}
            onFilter={vi.fn()}
            onDemand={vi.fn()}
          />
        </TabChoices>
      </EpicSessionContext>
    );
    const rendered = render(view(arrival));
    await settleLegendList();
    fireEvent.click(screen.getByRole("button", { name: /Alex/ }));
    await settleLegendList();
    fireEvent.click(screen.getByRole("button", { name: "Jo" }));
    expect(openTile.mock.calls).toMatchObject([
      [{ node: { id: "jo", hostId: "host-b" } }, "user"],
    ]);
    rendered.rerender(
      view({ ...arrival, workerAnswer: { chatId: "hidden", sendId: "send" } }),
    );
    await settleLegendList();
    expect(screen.queryByRole("button", { name: "Jo" })).toBeNull();
    expect(screen.getByText("Answered")).toBeTruthy();
  });

  it("renames a restored activity title from the live Epic bot record", () => {
    const epicId = "restored-activity-title";
    const chat = chatProjection("reviewer", {
      chatKind: "bot",
      hostId: "host-a",
      userId: "viewer-a",
      title: "Support bot",
    });
    const todayLine = { ...line([UNANSWERED]), day: Date.now() };
    const restoredNode = parseTileRef(
      serializeTileRef({ ...NODE, epicId, day: todayLine.day }),
    );
    if (restoredNode?.type !== "outside-activity")
      throw new Error("activity tile did not restore");
    warmEpic(epicId, [chat]);
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error("activity task did not warm");

    render(
      <EpicSessionContext value={handle}>
        <ActivityGroupOpenStoreProvider store={null}>
          <OutsideActivityView
            node={restoredNode}
            line={todayLine}
            onFilter={vi.fn()}
            onDemand={vi.fn()}
          />
        </ActivityGroupOpenStoreProvider>
      </EpicSessionContext>,
    );
    expect(screen.getByText("Support bot · #eng · today")).toBeTruthy();

    updateWarmEpicChat(epicId, { ...chat, title: "Support bot renamed" });

    expect(screen.getByText("Support bot renamed · #eng · today")).toBeTruthy();
    expect(screen.queryByText("Support bot · #eng · today")).toBeNull();
  });

  describe("a steered delivery waiting again", () => {
    const id = "slack-delivery-1";
    const original = {
      ...outsideRow(priya(id, DAY_ONE)),
      message: outsideDelivery(id, id, "slack"),
    };
    const queued = queuedOutside("fresh-message-id", id, "slack", DAY_ONE + 1);
    const run = { events: [], activeTurn: null, waitingPersonSends: [queued] };
    function indexedOnly() {
      const skeleton = buildRowSkeleton(
        {
          messages: [original],
          events: [],
          activeTurnId: null,
          chatId: NODE.chatId,
        },
        transcriptPreviewProjection,
        null,
      );
      const { rendered } = drawRun([], run, [], asListed);
      const rows = transcriptListRows({
        window: windowOf({
          rowCount: skeleton.length,
          skeleton,
          skeletonComplete: true,
          invalidated: false,
          spans: [],
        }),
        rendered,
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      });
      return foldOutsideActivity({
        rows,
        skeleton,
        turnEvents: new Map(),
        focused: true,
        opened: new Set(),
      });
    }

    it("counts the held delivery once in the chat with the first arrival only in the index", () => {
      const projection = indexedOnly();
      expect([...projection.lines.values()]).toMatchObject([
        {
          count: 1,
          held: 1,
          active: 0,
          answered: 0,
          counts: ["1 message", "1 held"],
        },
      ]);
    });

    it.each([
      ["Show all", null],
      ["place", JSON.stringify(["slack", ENG.id])],
    ] as const)(
      "counts the held delivery once in the %s tab with the first arrival only in the index",
      async (_, place) => {
        const node = { ...NODE, place, memberKey: queued.messageId };
        const current = activityTabLine(indexedOnly(), node);
        if (!current) throw new Error("expected the held activity line");
        renderView(
          <OutsideActivityView
            node={node}
            line={current}
            onFilter={vi.fn()}
            onDemand={vi.fn()}
          />,
        );
        await settleLegendList();
        expect(screen.getByRole("button", { name: "All 1" })).toBeTruthy();
        expect(screen.getAllByRole("button", { name: /Priya/ })).toHaveLength(
          1,
        );
      },
    );
    it.each([
      ["Show all", null],
      ["place", JSON.stringify(["slack", ENG.id])],
    ] as const)(
      "keeps the original %s tab through requeue and answer, but not cancellation",
      (_, place) => {
        const initial = drawRun(
          [original],
          { events: [], activeTurn: null },
          [],
          asListed,
        );
        const lineId = initial.targets.get(id)?.line;
        if (!lineId) throw new Error("missing original delivery");
        const tab = { ...NODE, lineId, place, memberKey: id };
        const restored = parseTileRef(serializeTileRef(tab));
        if (restored?.type !== "outside-activity")
          throw new Error("activity tile did not restore");
        const held = indexedOnly();
        const answered = drawRun(
          [
            {
              ...outsideRow(priya(queued.messageId, DAY_ONE + 1)),
              message: { ...original.message, ended: true },
            },
            turn("replied", DAY_ONE + 2, [
              posted("reply", DAY_ONE + 2, queued.messageId),
            ]),
          ],
          { events: [], activeTurn: null },
          [],
          asListed,
        );
        const cancelled = drawRun(
          [],
          {
            ...run,
            waitingPersonSends: [
              queuedOutside("other", "unrelated", "slack", DAY_ONE + 1),
            ],
          },
          [],
          asListed,
        );
        expect(held.targets.get(id)).toBe(held.targets.get(queued.messageId));
        for (const node of [tab, restored]) {
          expect(activityTabLine(held, node)).toMatchObject({
            count: 1,
            held: 1,
          });
          expect(activityTabLine(answered, node)).toMatchObject({
            count: 1,
            answered: 1,
          });
          expect(activityTabLine(cancelled, node)).toBeUndefined();
        }
      },
    );

    it("counts the held delivery once with the original arrival loaded", () => {
      const drawn = drawRun([original], run, [], asListed);
      expect([...drawn.lines.values()]).toMatchObject([
        { count: 1, held: 1, active: 0, answered: 0 },
      ]);
      expect(
        drawn.rendered.filter((row) => row.externalMessage?.deliveryId === id),
      ).toHaveLength(1);
    });
  });
  it("shows counts and conversations only for the place opened from its card", async () => {
    renderView(
      <OutsideActivityView
        node={{ ...NODE, place: UNANSWERED.place }}
        line={line([ANSWERED, UNANSWERED])}
        onFilter={vi.fn()}
        onDemand={vi.fn()}
      />,
    );
    await settleLegendList();
    expect(
      screen
        .getByRole("button", { name: "All 3" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: /Priya/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Alex/ })).toBeNull();
  });
  it("explains when a restored line no longer exists", () => {
    renderView(
      <OutsideActivityView
        node={NODE}
        line={null}
        onFilter={vi.fn()}
        onDemand={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This activity is no longer available.",
    );
  });

  it("previews and loads the first unanswered mention in a thread only in Not answered", async () => {
    const ask = (id: string, offset: number) =>
      outsideRow({
        ...priya(id, DAY_ONE + offset),
        place: { ...ENG, thread: "topic" },
      });
    const { lines } = drawRun(
      [
        ask("original", 0),
        turn("response", DAY_ONE + 1, [
          posted("already sent", DAY_ONE + 1, "original"),
        ]),
        ask("still waiting", 2),
        ask("later question", 3),
      ],
      { events: [], activeTurn: null },
      [],
      (rows) =>
        rows.map((row, ordinal) =>
          row.kind === "hydrated" ? { ...row, ordinal } : row,
        ),
    );
    const [activity] = lines.values();
    const onDemand = vi.fn(() => vi.fn());
    const tab = (filter: OutsideActivityFilter) => (
      <OutsideActivityView
        node={{ ...NODE, filter }}
        line={activity}
        onFilter={vi.fn()}
        onDemand={onDemand}
      />
    );
    const view = renderView(tab("all"));
    await settleLegendList();
    expect(
      screen.getByRole("button", { name: /original.*already sent/ }),
    ).toBeTruthy();
    expect(onDemand).toHaveBeenLastCalledWith([0, 1]);

    view.rerender(tab("unanswered"));
    await settleLegendList();
    expect(onDemand).toHaveBeenLastCalledWith([2]);
    expect(screen.queryByText("already sent")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /still waiting/ }));
    await settleLegendList();
    expect(onDemand).toHaveBeenLastCalledWith([0, 1, 2, 3]);
    expect(screen.getAllByTestId("expanded-message")).toHaveLength(4);
  });

  it("requests the preview and failure first, then the full thread on expansion", async () => {
    const arrival = (messageId: string, at: number): OutsideArrival => ({
      kind: "arrival",
      provider: "slack",
      placeId: "C-eng",
      name: "#eng",
      conversation: "thread-1",
      messageId,
      category: "message",
      count: 1,
      replyable: true,
      activity: "ended",
      at,
    });
    const placeholderPart = (
      ordinal: number,
      incoming: OutsideArrival | null,
      post: OutsidePost | null,
    ): OutsidePart => ({
      row: {
        kind: "placeholder",
        key: `row-${String(ordinal)}`,
        ordinal,
        entry: null,
        provenance: "index",
      },
      at: ordinal,
      arrival: incoming,
      post,
      answers: post?.answers,
      send: null,
    });
    const first = placeholderPart(10, arrival("arrival-1", 10), null);
    const middle = placeholderPart(20, arrival("arrival-2", 20), null);
    const latest = placeholderPart(30, arrival("arrival-3", 30), null);
    const answerPost: OutsidePost = {
      provider: "slack",
      placeId: "C-eng",
      name: "#eng",
      conversation: "thread-1",
      blockId: "answer-3",
      status: "posted",
      answers: "arrival-3",
      at: 40,
    };
    const answer = placeholderPart(40, null, answerPost);
    const failurePost: OutsidePost = {
      provider: "slack",
      placeId: "C-eng",
      name: "#eng",
      conversation: "thread-1",
      blockId: "failed-2",
      status: "failed",
      answers: "arrival-2",
      at: 50,
    };
    const failure = placeholderPart(50, null, failurePost);
    const parts = [first, middle, latest, answer, failure];
    const conversation: Conversation = {
      id: "thread-1",
      place: JSON.stringify(["slack", "C-eng"]),
      name: "Priya",
      provider: "slack",
      parts,
      at: 50,
      count: 3,
      answered: 1,
      unanswered: 2,
      active: 0,
      resolved: 0,
      failed: 1,
    };
    const activity = line([conversation]);
    const release = vi.fn();
    const demands: Array<ReadonlyArray<number>> = [];
    const onDemand = vi.fn((ordinals: readonly number[]) => {
      demands.push([...ordinals]);
      return release;
    });
    const view = renderView(
      <OutsideActivityView
        node={NODE}
        line={activity}
        onFilter={vi.fn()}
        onDemand={onDemand}
      />,
    );

    await settleLegendList();
    // Row 40 answers the third message, not the previewed first one.
    expect(demands).toEqual([[10, 50]]);

    fireEvent.click(screen.getByRole("button", { name: /Priya/ }));
    await settleLegendList();
    expect(demands).toEqual([
      [10, 50],
      [10, 20, 30, 40, 50],
    ]);
    expect(
      screen
        .getAllByTestId("chat-transcript-placeholder-row")
        .map((row) => row.getAttribute("data-ordinal")),
    ).toEqual(["10", "20", "30", "40", "50"]);

    const hydratedMessage: ChatMessage = {
      ...makeMessage(20, "user"),
      id: "row-20",
      content: "The middle thread message is now loaded.",
    };
    const hydratedMiddle: OutsidePart = {
      ...middle,
      row: {
        kind: "hydrated",
        key: "row-20",
        ordinal: 20,
        model: hydratedMessage,
        part: null,
      },
    };
    view.rerender(
      <OutsideActivityView
        node={NODE}
        line={line([
          {
            ...conversation,
            parts: [first, hydratedMiddle, latest, answer, failure],
          },
        ])}
        onFilter={vi.fn()}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(screen.getByTestId("expanded-message").textContent).toBe(
      "The middle thread message is now loaded.",
    );
    expect(
      screen
        .getAllByTestId("chat-transcript-placeholder-row")
        .map((row) => row.getAttribute("data-ordinal")),
    ).toEqual(["10", "30", "40", "50"]);
    view.rerender(
      <OutsideActivityView
        node={NODE}
        line={activity}
        onFilter={vi.fn()}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(
      screen
        .getAllByTestId("chat-transcript-placeholder-row")
        .map((row) => row.getAttribute("data-ordinal")),
    ).toEqual(["10", "20", "30", "40", "50"]);
    expect(screen.queryByTestId("expanded-message")).toBeNull();
    // Only the preview hold was released, when the full thread replaced it.
    expect(release).toHaveBeenCalledTimes(1);
    expect(onDemand).toHaveBeenCalledTimes(2);
  });

  it("keeps a conversation open when activity arrives and its source chat closes", async () => {
    const onFilter = vi.fn<(filter: OutsideActivityFilter) => void>();
    const release = vi.fn();
    const onDemand = vi.fn(() => release);
    const initialLine = line([ANSWERED, UNANSWERED]);
    const view = renderView(
      <OutsideActivityView
        node={{ ...NODE, filter: FILTER }}
        line={initialLine}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );

    await settleLegendList();
    expect(onDemand).toHaveBeenCalledExactlyOnceWith([9, 4]);
    expect(screen.getByRole("button", { name: "All 5" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answered 2" })).toBeTruthy();
    const unansweredFilter = screen.getByRole("button", {
      name: "Not answered 3",
    });

    fireEvent.click(unansweredFilter);
    expect(onFilter).toHaveBeenLastCalledWith("unanswered");
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "unanswered" }}
        line={initialLine}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();

    expect(screen.getByRole("button", { name: /Priya/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Alex/ })).toBeNull();
    const conversation = screen.getByRole("button", { name: /Priya/ });
    fireEvent.click(conversation);
    expect(conversation.getAttribute("aria-expanded")).toBe("true");
    expect((await screen.findByTestId("expanded-message")).textContent).toBe(
      "Please review this change.",
    );
    expect(onDemand).toHaveBeenCalledWith([9]);

    const incoming = group({
      id: "new-unanswered-row",
      name: "Sam",
      content: "Can you check this too?",
      ordinal: 12,
      answered: 0,
      unanswered: 1,
    });
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "unanswered" }}
        key="standalone"
        line={line([ANSWERED, UNANSWERED, incoming])}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(screen.getByRole("button", { name: /Sam/ })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /Priya/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Answered 2" }));
    expect(onFilter).toHaveBeenLastCalledWith("answered");
    view.rerender(
      <OutsideActivityView
        node={{ ...NODE, filter: "answered" }}
        line={line([ANSWERED, UNANSWERED, incoming])}
        onFilter={onFilter}
        onDemand={onDemand}
      />,
    );
    await settleLegendList();
    expect(
      screen
        .getByRole("button", { name: /Alex/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByRole("button", { name: /Sam/ })).toBeNull();

    view.unmount();
    expect(release).toHaveBeenCalled();
  });
});
