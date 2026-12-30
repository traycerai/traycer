/**
 * The rows a task holds beside its list, across the list's polls: how long one
 * stays, and what ends it. Each case is ordered on a poll leaving and being
 * answered, through the real list hook.
 */
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { HostNotificationsCloudFeedRowV114 } from "@traycer/protocol/host/notifications/contracts";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import { requestRow } from "@/components/chat/__tests__/child-request-support";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  useOpenTaskAncestries,
  useTaskNeedsYouCounts,
} from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useHoldTaskChats } from "@/hooks/chats/use-hold-task-chats";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupFailure,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  cloudRow,
  failureRow,
} from "@/lib/chats/__tests__/task-notice-support";
import {
  chatLookupRevision,
  chatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { noteRecordStream } from "@/lib/chats/record-stream-coverage";
import { queryClient } from "@/lib/query-client";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";

/** The computer the app's host runtime answers with, made anew for each case. */
const runtime = vi.hoisted((): { computer: LookupComputer | null } => ({
  computer: null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const binding = () =>
    runtime.computer === null
      ? null
      : {
          hostClient: {
            createRequesterForHostId: () => runtime.computer?.client ?? null,
          },
          hostId: null,
          directory: null,
        };
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostBinding: binding,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => runtime.computer?.client ?? null,
}));
vi.mock("@/hooks/host/use-notifications-serving-host-entry", () => ({
  useNotificationsServingHostId: () => null,
}));
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => ({
  ...(await importActual<
    typeof import("@/lib/notifications/notification-feed-mode")
  >()),
  useNotificationFeedMode: () => "cloud",
  useNotificationFeedModeSettling: () => false,
}));

const STAMP: RecordListStamp = {
  epoch: "epoch-1",
  revision: 3,
  touchRevision: 0,
};
const KEY = chatRecordKey(LOOKUP_VIEWER, LOOKUP_HOST_ID, "w");
const BOT = lookupRow("bot", { chatKind: "bot" });
const WORKER = lookupRow("w", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  starterUserId: LOOKUP_VIEWER,
  head: { headSha256: "a".repeat(64), throughRecordSeq: 1, publishedAt: 5 },
});

function snapshot(chats: ChatRecordSummaryV116[]): LookupReply {
  return {
    kind: "snapshot",
    listStamp: STAMP,
    chats,
    publicationRedirectRevision: null,
  };
}

const UNCHANGED: LookupReply = {
  kind: "unchanged",
  listStamp: STAMP,
  touched: [],
  publicationRedirectRevision: null,
};

/** A poll that has left and is not answered yet. */
interface Poll {
  /** Ends once the session has taken `reply`. */
  readonly answer: (reply: LookupReply) => Promise<void>;
  readonly fail: () => Promise<void>;
}

interface Task {
  readonly session: OpenedStoreForTest;
  readonly computer: LookupComputer;
  readonly poll: () => Promise<Poll>;
  /** The ids of each read by id, in order. */
  readonly reads: () => string[][];
}

interface Sent {
  readonly resolve: (reply: LookupReply) => void;
  readonly reject: (error: Error) => void;
}

function FailedWorkers(): ReactNode {
  const { failed } = useCourierWorkerLists();
  return (
    <output data-testid="failed">
      {failed.map((entry) => entry.id).join()}
    </output>
  );
}

/** Every "Needs you" count the task was drawn with, in order. */
const counts: number[] = [];
const TASKS = [LOOKUP_EPIC_ID];

function NeedsYouCount(): ReactNode {
  const read = useTaskNeedsYouCounts(useOpenTaskAncestries(TASKS));
  counts.push(read.get(LOOKUP_EPIC_ID) ?? 0);
  return null;
}

function Screen(props: { readonly session: OpenedStoreForTest }): ReactNode {
  useEpicSyncChatRecords(LOOKUP_EPIC_ID);
  useHoldTaskChats(props.session);
  return (
    <CourierSkinContext value>
      <NeedsYouCount />
      <CourierWorkersProvider epicId={LOOKUP_EPIC_ID} chatId="bot">
        <FailedWorkers />
      </CourierWorkersProvider>
    </CourierSkinContext>
  );
}

/** `change`, with the renders and the queued sends it causes. */
async function acting(change: () => void): Promise<void> {
  await act(() => {
    change();
    return Promise.resolve();
  });
}

/** The task, open, its first list request answered with `listed`. */
async function openTask(listed: ChatRecordSummaryV116[]): Promise<Task> {
  const sent: Sent[] = [];
  const computer = lookupComputer(LOOKUP_VIEWER);
  computer.list = () =>
    new Promise<LookupReply>((resolve, reject) => {
      sent.push({ resolve, reject });
    });
  computer.answer = (ids) =>
    rowsAnswer({ chats: [BOT, WORKER].filter((r) => ids.includes(r.chatId)) });
  runtime.computer = computer;
  const session = openLookupSession();
  __getOpenEpicRegistryForTests().acquire(LOOKUP_EPIC_ID, () => session);
  handleHostIds.set(session, LOOKUP_HOST_ID);
  const sequence = () =>
    session.store.getState().chatRecordListAnswerSequence.getState();
  const pollAt = async (index: number): Promise<Poll> => {
    await waitFor(() => {
      expect(sent).toHaveLength(index + 1);
    });
    return {
      answer: async (reply) => {
        const before = sequence();
        await act(async () => {
          sent[index].resolve(reply);
          await session.flush();
        });
        await waitFor(() => {
          expect(sequence()).toBeGreaterThan(before);
        });
        await act(() => session.flush());
      },
      // Every attempt of the request fails.
      fail: async () => {
        let attempt = index;
        await acting(() => {
          sent[attempt].reject(lookupFailure("RPC_ERROR"));
        });
        while (attempt < index + 2) {
          attempt += 1;
          await waitFor(() => {
            expect(sent).toHaveLength(attempt + 1);
          });
          await acting(() => {
            sent[attempt].reject(lookupFailure("RPC_ERROR"));
          });
        }
        await waitFor(() => {
          expect(queryClient.isFetching()).toBe(0);
        });
      },
    };
  };
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={session}>
        <EpicSessionHostClientContext.Provider value={computer.client}>
          <Screen session={session} />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  const first = await pollAt(0);
  await first.answer(snapshot(listed));
  return {
    session,
    computer,
    poll: async () => {
      const index = sent.length;
      await acting(() => {
        void queryClient.invalidateQueries();
      });
      return pollAt(index);
    },
    reads: () => computer.asked().filter((ids) => ids.length > 0),
  };
}

/** The activity stream reports exactly `ids` at work. */
async function working(ids: string[]): Promise<void> {
  await acting(() => {
    __setAgentActivityStateForTests(
      { [LOOKUP_EPIC_ID]: { working: ids, turn: [] } },
      "cloud",
      "connected",
    );
  });
}

function held(task: Task): string[] {
  return [...task.session.store.getState().chats.allIds].sort();
}

/** How many list answers the task found incomplete. */
function incompleteLists(task: Task): number {
  return task.session.store.getState().chatSnapshotIncompleteSeq;
}

/** Which of the places a row is kept in have it. */
interface Places {
  readonly row: boolean;
  readonly ref: boolean;
  readonly head: boolean;
  readonly starter: boolean;
}

/** Where `w` is kept. */
function places(task: Task): Places {
  const state = task.session.store.getState();
  return {
    row: Object.hasOwn(state.chats.byId, "w"),
    ref: Object.hasOwn(state.chatRecordRefs.byKey, KEY),
    head: Object.hasOwn(state.chatRecordHeads, KEY),
    starter: Object.hasOwn(state.chatRecordStarters, KEY),
  };
}

const EVERYWHERE = { row: true, ref: true, head: true, starter: true };
const NOWHERE = { row: false, ref: false, head: false, starter: false };

async function untilHeld(task: Task): Promise<void> {
  await waitFor(() => {
    expect(places(task)).toEqual(EVERYWHERE);
  });
}

/** The task with `w` named and read by id. */
async function openWithReadWorker(): Promise<Task> {
  const task = await openTask([BOT]);
  await working(["w"]);
  await untilHeld(task);
  return task;
}

/** Ends once the reader has taken the answer to a read sent by `send`. */
async function readSettled(
  task: Task,
  send: () => Promise<void>,
): Promise<void> {
  const before = chatLookupRevision(task.session);
  await send();
  await waitFor(() => {
    expect(chatLookupRevision(task.session)).not.toBe(before);
  });
  await act(() => task.session.flush());
}

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  useCloudNotificationsStore.getState().setConnectionState("connected");
});

/** What a case that changes the shared client's defaults is restored to. */
const QUERY_DEFAULTS = queryClient.getDefaultOptions();

afterEach(() => {
  cleanup();
  noteRecordStream(LOOKUP_HOST_ID, false);
  __getOpenEpicRegistryForTests().disposeAll();
  queryClient.clear();
  queryClient.setDefaultOptions(QUERY_DEFAULTS);
  useCloudNotificationsStore.getState().reset();
  __resetAgentActivityStoreForTests();
  resetNegotiatedManifests();
  act(() => useAuthStore.getState().setSignedOut());
  counts.length = 0;
  runtime.computer = null;
});

/** `w` as another computer holds it, under the same id. */
const COPY = { ...WORKER, originHostId: "host-b" };

/** The computers `w` is held for. */
function copies(task: Task): string[] {
  return Object.values(task.session.store.getState().chatRecordRefs.byKey)
    .filter((ref) => ref.chatId === "w")
    .map((ref) => ref.hostId)
    .sort();
}

/** The record stream's upsert of `record`, on both of the store's sides. */
async function upsertFromStream(
  session: OpenedStoreForTest,
  record: ChatRecordSummaryV116,
): Promise<void> {
  const delta = {
    kind: "upsert",
    epicId: LOOKUP_EPIC_ID,
    chatId: record.chatId,
    record: { ...record, ownerEpoch: 0 },
  } as const;
  await act(async () => {
    const state = session.store.getState();
    state.applyChatRecordDeltas([delta]);
    state.applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
    await session.flush();
  });
}

describe("two copies of one id", () => {
  async function openWithCopy(): Promise<Task> {
    const task = await openTask([BOT]);
    task.computer.answer = () => rowsAnswer({ chats: [COPY] });
    await working(["w"]);
    await waitFor(() => {
      expect(copies(task)).toEqual(["host-b"]);
    });
    return task;
  }

  it("keeps the one a stream frame named, whatever the other's refresh says", async () => {
    const task = await openWithCopy();
    let release: (reply: LookupReply) => void = () => undefined;
    task.computer.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release = resolve;
      });
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(task.reads()).toHaveLength(2);
    });
    await upsertFromStream(task.session, { ...WORKER, revision: 2 });

    await acting(() => release(rowsAnswer({ chats: [WORKER] })));
    await waitFor(() => {
      expect(copies(task)).toEqual([LOOKUP_HOST_ID]);
    });
    await working([]);
    await (await task.poll()).answer(UNCHANGED);
    await (await task.poll()).answer(UNCHANGED);

    expect(copies(task)).toEqual([LOOKUP_HOST_ID]);
  });
});

/** Holds each read by id until the case ends it. */
function holdReads(task: Task) {
  const out: Sent[] = [];
  task.computer.answer = () =>
    new Promise<LookupReply>((resolve, reject) => {
      out.push({ resolve, reject });
    });
  return out;
}

const BOTH = [LOOKUP_HOST_ID, "host-b"].sort();

describe("a copy a read brought, beside a list that names another", () => {
  it.each([
    {
      outcome: "answers the list's copy",
      end: (read: Sent) => read.resolve(rowsAnswer({ chats: [WORKER] })),
      left: [LOOKUP_HOST_ID],
    },
    {
      outcome: "answers its own",
      end: (read: Sent) => read.resolve(rowsAnswer({ chats: [COPY] })),
      left: BOTH,
    },
    {
      outcome: "fails",
      end: (read: Sent) => read.reject(lookupFailure("FORBIDDEN")),
      left: BOTH,
    },
  ])(
    "stays, whenever that list was asked, until a read $outcome",
    async ({ end, left }) => {
      const task = await openTask([BOT]);
      task.computer.answer = () => rowsAnswer({ chats: [COPY] });
      const askedBefore = await task.poll();
      await working(["w"]);
      await waitFor(() => {
        expect(copies(task)).toEqual(["host-b"]);
      });
      const out = holdReads(task);

      await askedBefore.answer(snapshot([BOT, WORKER]));
      expect(copies(task)).toEqual(BOTH);
      await waitFor(() => {
        expect(out).toHaveLength(1);
      });
      await (await task.poll()).answer(snapshot([BOT, WORKER]));
      expect(copies(task)).toEqual(BOTH);

      await readSettled(task, () => acting(() => end(out[0])));

      expect(copies(task)).toEqual(left);
    },
  );

  it("goes with the first list asked once nothing wants the chat", async () => {
    const task = await openTask([BOT]);
    task.computer.answer = () => rowsAnswer({ chats: [COPY] });
    await working(["w"]);
    await waitFor(() => {
      expect(copies(task)).toEqual(["host-b"]);
    });
    await working([]);

    await (await task.poll()).answer(snapshot([BOT, WORKER]));

    expect(copies(task)).toEqual([LOOKUP_HOST_ID]);
  });
});

describe("a refresh below the copy a list named meanwhile", () => {
  it.each([
    { epoch: 3, taken: "not taken", left: BOTH },
    { epoch: 4, taken: "taken", left: [LOOKUP_HOST_ID] },
  ])(
    "is $taken at watermark $epoch, beside a list copy at 4",
    async ({ epoch, left }) => {
      const task = await openTask([BOT]);
      task.computer.answer = () => rowsAnswer({ chats: [COPY] });
      await working(["w"]);
      await waitFor(() => {
        expect(copies(task)).toEqual(["host-b"]);
      });
      const out = holdReads(task);
      await (await task.poll()).answer(UNCHANGED);
      await waitFor(() => {
        expect(out).toHaveLength(1);
      });
      // A list without a stamp says nothing of what the refresh missed.
      await (
        await task.poll()
      ).answer({
        kind: "snapshot",
        listStamp: null,
        chats: [BOT, { ...WORKER, ownerEpoch: 4 }],
        publicationRedirectRevision: null,
      });
      expect(copies(task)).toEqual(BOTH);

      await readSettled(task, () =>
        acting(() =>
          out[0].resolve(
            rowsAnswer({ chats: [{ ...WORKER, ownerEpoch: epoch }] }),
          ),
        ),
      );

      expect(copies(task)).toEqual(left);
      expect(
        task.session.store.getState().chatRecordRefs.byKey[KEY].ownerEpoch,
      ).toBe(4);
    },
  );
});

describe("a copy an earlier list held, beside a list that names another", () => {
  it("goes at once", async () => {
    const task = await openTask([BOT, COPY]);
    await working(["w"]);

    await (await task.poll()).answer(snapshot([BOT, WORKER]));

    expect(copies(task)).toEqual([LOOKUP_HOST_ID]);
    expect(task.reads()).toEqual([]);
  });

  it.each([
    { read: "is still out", brought: false, left: [LOOKUP_HOST_ID] },
    { read: "has brought it", brought: true, left: BOTH },
  ])(
    "is judged by whether the read of it, once a list left it out, $read",
    async ({ brought, left }) => {
      const task = await openTask([BOT, COPY]);
      const out = holdReads(task);
      await working(["w"]);
      await (await task.poll()).answer(snapshot([BOT]));
      expect(copies(task)).toEqual(["host-b"]);
      await waitFor(() => {
        expect(out).toHaveLength(1);
      });
      if (brought) {
        await readSettled(task, () =>
          acting(() => out[0].resolve(rowsAnswer({ chats: [COPY] }))),
        );
      }

      await (await task.poll()).answer(snapshot([BOT, WORKER]));

      expect(copies(task)).toEqual(left);
    },
  );
});

describe("an archived worker", () => {
  it("is held for as long as something names it", async () => {
    const task = await openTask([BOT]);
    await notified(failureRow("w", LOOKUP_EPIC_ID));
    await untilHeld(task);
    task.computer.answer = () =>
      rowsAnswer({
        chats: [{ ...WORKER, archived: true, archivedAt: 5, revision: 2 }],
      });
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(
        task.session.store.getState().chats.byId["w"].archivedAt,
      ).not.toBeNull();
    });

    const seen: Places[] = [];
    const stop = task.session.store.subscribe(() => {
      seen.push(places(task));
    });
    await (await task.poll()).answer(snapshot([BOT]));
    await (await task.poll()).answer(UNCHANGED);
    stop();

    expect(seen).toEqual(seen.map(() => EVERYWHERE));
    expect(places(task)).toEqual(EVERYWHERE);
  });
});

describe("letting a row go", () => {
  it.each([
    { kind: "snapshot", reply: snapshot([BOT]) },
    { kind: "unchanged", reply: UNCHANGED },
  ])(
    "keeps it for the $kind that was asked while it was named",
    async ({ reply }) => {
      const task = await openWithReadWorker();
      const out = await task.poll();
      await working([]);

      await out.answer(reply);
      expect(places(task)).toEqual(EVERYWHERE);

      await (await task.poll()).answer(reply);
      await waitFor(() => {
        expect(places(task)).toEqual(NOWHERE);
      });
    },
  );

  it("keeps it when the poll fails", async () => {
    queryClient.setDefaultOptions({
      ...QUERY_DEFAULTS,
      queries: { ...QUERY_DEFAULTS.queries, retryDelay: 0 },
    });
    const task = await openWithReadWorker();
    await working([]);

    await (await task.poll()).fail();

    expect(places(task)).toEqual(EVERYWHERE);
  });

  it("keeps it when it is named again before the answer", async () => {
    const task = await openWithReadWorker();
    const out = await task.poll();
    await working([]);
    await working(["w"]);

    await out.answer(snapshot([BOT]));
    await (await task.poll()).answer(UNCHANGED);

    expect(places(task)).toEqual(EVERYWHERE);
  });

  it("reads it once more, and marks it, for a failure told after it went", async () => {
    const task = await openWithReadWorker();
    await working([]);
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(held(task)).toEqual(["bot"]);
    });
    const before = task.reads().length;

    await acting(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [failureRow("w", LOOKUP_EPIC_ID)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 1,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("failed").textContent).toBe("w");
    });
    expect(task.reads().slice(before)).toEqual([["w"]]);
  });

  it("does not bring it back by a read that answers after it went", async () => {
    const task = await openWithReadWorker();
    const out = holdReads(task);
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(out).toHaveLength(1);
    });
    await working([]);
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(places(task)).toEqual(NOWHERE);
    });

    await readSettled(task, () =>
      acting(() => out[0].resolve(rowsAnswer({ chats: [WORKER] }))),
    );

    expect(places(task)).toEqual(NOWHERE);
  });

  it("updates a row still held by a read that answers once nothing wants it", async () => {
    const task = await openWithReadWorker();
    const out = holdReads(task);
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(out).toHaveLength(1);
    });
    await working([]);
    const renamed = { ...WORKER, title: "Renamed", revision: 4 };
    const title = () => task.session.store.getState().chats.byId.w.title;

    await readSettled(task, () =>
      acting(() => out[0].resolve(rowsAnswer({ chats: [renamed] }))),
    );
    expect(title()).toBe("Renamed");

    await working(["w"]);
    await (await task.poll()).answer(UNCHANGED);

    expect(title()).toBe("Renamed");
  });

  it("holds nothing of a first read that answers once nothing wants the chat", async () => {
    const task = await openTask([BOT]);
    const out = holdReads(task);
    await working(["w"]);
    await waitFor(() => {
      expect(out).toHaveLength(1);
    });
    await working([]);

    await readSettled(task, () =>
      acting(() => out[0].resolve(rowsAnswer({ chats: [WORKER] }))),
    );

    expect(places(task)).toEqual(NOWHERE);
  });

  it("never lets go a row the list has come to hold", async () => {
    const task = await openWithReadWorker();
    await (await task.poll()).answer(snapshot([BOT, WORKER]));
    await working([]);

    await (await task.poll()).answer(UNCHANGED);
    await (await task.poll()).answer(UNCHANGED);

    expect(places(task)).toEqual(EVERYWHERE);
  });
});

describe("holding a row the list leaves out", () => {
  it("never takes it away for a snapshot without it", async () => {
    const task = await openWithReadWorker();
    const seen: Places[] = [];
    const stop = task.session.store.subscribe(() => {
      seen.push(places(task));
    });

    await (await task.poll()).answer(snapshot([BOT]));
    stop();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen).toEqual(seen.map(() => EVERYWHERE));
  });

  it("reads once a row the list held and now leaves out, until it is absent", async () => {
    const task = await openTask([BOT, WORKER]);
    await working(["w"]);
    let release: (reply: LookupReply) => void = () => undefined;
    task.computer.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release = resolve;
      });

    await (await task.poll()).answer(snapshot([BOT]));
    await waitFor(() => {
      expect(task.reads()).toEqual([["w"]]);
    });
    expect(places(task)).toEqual(EVERYWHERE);

    await acting(() => release(rowsAnswer({ absent: ["w"] })));

    await waitFor(() => {
      expect(places(task)).toEqual(NOWHERE);
    });
    expect(task.reads()).toEqual([["w"]]);
    expect(task.session.store.getState().chatRetractions).toEqual({});
  });

  it("drops it at once, unread, for a computer that cannot read by id", async () => {
    negotiateChatList(16);
    const task = await openTask([BOT, WORKER]);
    await working(["w"]);

    await (await task.poll()).answer(snapshot([BOT]));

    await waitFor(() => {
      expect(held(task)).toEqual(["bot"]);
    });
    expect(task.reads()).toEqual([]);
  });

  it("leaves it as it is for an undecided read and for a failed one", async () => {
    // Each opening of the record stream has the row read again.
    const task = await openWithReadWorker();
    const streamOpens = async () => {
      await acting(() => {
        noteRecordStream(LOOKUP_HOST_ID, true);
      });
    };
    task.computer.answer = (ids) => rowsAnswer({ undecided: [...ids] });
    await readSettled(task, streamOpens);
    expect(places(task)).toEqual(EVERYWHERE);

    task.computer.answer = () => Promise.reject(lookupFailure("FORBIDDEN"));
    await readSettled(task, streamOpens);
    expect(places(task)).toEqual(EVERYWHERE);

    // With the stream open only what a read owes is asked with a poll.
    const before = task.reads().length;
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(task.reads().slice(before)).toEqual([["w"]]);
    });
  });

  it("leaves a row the stream has named to the list", async () => {
    const task = await openWithReadWorker();
    const delta = {
      kind: "upsert",
      epicId: LOOKUP_EPIC_ID,
      chatId: "w",
      record: { ...WORKER, ownerEpoch: 0, revision: 2 },
    } as const;
    await act(async () => {
      const state = task.session.store.getState();
      state.applyChatRecordDeltas([delta]);
      state.applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
      await task.session.flush();
    });
    await working([]);

    await (await task.poll()).answer(UNCHANGED);
    await (await task.poll()).answer(UNCHANGED);

    expect(places(task)).toEqual(EVERYWHERE);
  });

  it.each([
    ["its own", 0],
    ["an earlier", -1],
  ])(
    "keeps a row the stream names again at %s revision while a list without it is out",
    async (_name, step) => {
      const task = await openWithReadWorker();
      // The first frame can still fill what the read left out.
      await upsertFromStream(task.session, WORKER);
      const poll = await task.poll();
      await upsertFromStream(task.session, {
        ...WORKER,
        revision: WORKER.revision + step,
      });
      const before = incompleteLists(task);

      await poll.answer(snapshot([BOT]));

      expect(places(task)).toEqual(EVERYWHERE);
      expect(incompleteLists(task)).toBe(before + 1);

      // Once nothing names it, a list asked after the frame takes it away.
      await working([]);
      await (await task.poll()).answer(snapshot([BOT]));

      expect(held(task)).toEqual(["bot"]);
      expect(copies(task)).toEqual([]);
    },
  );

  it("drops a row the stream named before the list was asked, however late the worker is", async () => {
    const task = await openTask([BOT, WORKER]);
    await upsertFromStream(task.session, WORKER);
    const before = incompleteLists(task);
    const release = task.session.holdMainFramesFrom(() => true);
    await upsertFromStream(task.session, WORKER);
    const poll = await task.poll();
    release();

    await poll.answer(snapshot([BOT]));

    expect(held(task)).toEqual(["bot"]);
    expect(copies(task)).toEqual([]);
    expect(incompleteLists(task)).toBe(before);
  });

  it("ends it for an absent read, without asking again", async () => {
    const task = await openWithReadWorker();
    let release: (reply: LookupReply) => void = () => undefined;
    task.computer.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release = resolve;
      });
    const before = task.reads().length;
    await (await task.poll()).answer(UNCHANGED);
    await waitFor(() => {
      expect(task.reads().slice(before)).toEqual([["w"]]);
    });
    const publish = task.session.holdMainFramesFrom((message) =>
      JSON.stringify(message).includes("apply-unlisted-chat-rows"),
    );

    const revision = chatLookupRevision(task.session);
    await acting(() => release(rowsAnswer({ absent: ["w"] })));
    await waitFor(() => {
      expect(chatLookupRevision(task.session)).not.toBe(revision);
    });

    // The worker has not published the removal yet.
    expect(places(task).ref).toBe(false);
    expect(task.reads().slice(before)).toEqual([["w"]]);

    await act(async () => {
      publish();
      await task.session.flush();
    });
    await waitFor(() => {
      expect(places(task)).toEqual(NOWHERE);
    });
    expect(chatLookupVerdict(task.session, "w", LOOKUP_HOST_ID)).toBe("absent");
    await (await task.poll()).answer(UNCHANGED);
    expect(task.reads().slice(before)).toEqual([["w"]]);
  });
});

/** The notification feed now holds `row` alone. */
async function notified(row: HostNotificationsCloudFeedRowV114): Promise<void> {
  await acting(() => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [row],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
  });
}

describe("what a feed names before its row is held", () => {
  const asks = cloudRow(
    "asks-w",
    requestRow({
      chatId: "w",
      requestKind: "permission",
      epicId: LOOKUP_EPIC_ID,
      resolvedAt: null,
    }),
  );

  it.each([
    { answer: "no such chat", reply: rowsAnswer({ absent: ["w"] }), then: 0 },
    { answer: "undecided", reply: rowsAnswer({ undecided: ["w"] }), then: 1 },
    { answer: "the row", reply: rowsAnswer({ chats: [WORKER] }), then: 1 },
  ])(
    "counts a request at once, and $then after a read answers $answer",
    async ({ reply, then }) => {
      const task = await openTask([BOT]);
      let release: (answer: LookupReply) => void = () => undefined;
      task.computer.answer = () =>
        new Promise<LookupReply>((resolve) => {
          release = resolve;
        });

      await notified(asks);
      await waitFor(() => {
        expect(task.reads()).toEqual([["w"]]);
      });
      expect(counts.at(-1)).toBe(1);
      const from = counts.length - 1;

      await readSettled(task, () => acting(() => release(reply)));

      const seen = counts.slice(from);
      expect(seen.at(-1)).toBe(then);
      expect(seen).toEqual(seen.map((count) => (count === 0 ? then : 1)));
    },
  );

  it("counts a request while its row is on its way in", async () => {
    const task = await openTask([BOT]);
    let release: (answer: LookupReply) => void = () => undefined;
    task.computer.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release = resolve;
      });
    await notified(asks);
    await waitFor(() => {
      expect(task.reads()).toEqual([["w"]]);
    });
    const publish = task.session.holdMainFramesFrom((message) =>
      JSON.stringify(message).includes("apply-unlisted-chat-rows"),
    );
    const revision = chatLookupRevision(task.session);
    const from = counts.length - 1;

    await acting(() => release(rowsAnswer({ chats: [WORKER] })));
    await waitFor(() => {
      expect(chatLookupRevision(task.session)).not.toBe(revision);
    });

    // The worker has not published the row yet.
    expect(held(task)).toEqual(["bot"]);
    expect(counts.slice(from)).toEqual(counts.slice(from).map(() => 1));

    await act(async () => {
      publish();
      await task.session.flush();
    });
    await untilHeld(task);
    expect(counts.slice(from)).toEqual(counts.slice(from).map(() => 1));
  });

  it("counts a request no more once a frame brings a teammate's row", async () => {
    const task = await openTask([BOT]);
    task.computer.answer = () => new Promise<LookupReply>(() => undefined);
    await notified(asks);
    await waitFor(() => {
      expect(task.reads()).toEqual([["w"]]);
    });
    expect(counts.at(-1)).toBe(1);

    await upsertFromStream(task.session, {
      ...WORKER,
      ownerUserId: "user-b",
      origin: "foreign",
      visibility: "task",
    });

    expect(held(task)).toEqual(["bot"]);
    expect(counts.at(-1)).toBe(0);
  });

  it("counts a request no more for a teammate's row, before anything wants the chat", async () => {
    const session = openLookupSession();
    session.store.getState().markChatRecordListAuthoritative();
    __getOpenEpicRegistryForTests().acquire(LOOKUP_EPIC_ID, () => session);
    render(<NeedsYouCount />);
    await notified(asks);
    expect(counts.at(-1)).toBe(1);

    await upsertFromStream(session, {
      ...WORKER,
      ownerUserId: "user-b",
      origin: "foreign",
      visibility: "task",
    });

    expect(counts.at(-1)).toBe(0);
  });

  it("reads the chat of an unread notice it cannot read the payload of", async () => {
    const task = await openTask([BOT]);
    const row = failureRow("w", LOOKUP_EPIC_ID);

    // A payload of a kind this build's schema does not know.
    const payload = {
      kind: "future_shape",
      epicId: LOOKUP_EPIC_ID,
      chatId: "w",
      taskTitle: "Task",
      outcome: "errored",
    } as const;
    await notified({ ...row, entry: { ...row.entry, payload } });

    await untilHeld(task);
  });
});
