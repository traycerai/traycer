/**
 * A click on an agent reference chip whose chat the open task does not hold,
 * while the task lists only its unarchived chats: the chat may be archived, so
 * the click reads it by id beside its re-check and decides once, through the
 * real chip, the real reader of chats by id and the real tile navigation.
 */
import {
  AT_THE_LINE,
  CHAT_A_ID,
  PUBLIC_A,
  addressOf,
  answerReference,
  chatInstancesOnCanvas,
  chipOfChatA,
  getQueryClient,
  holdChatTile,
  holdReCheck,
  mocks,
  navigation,
  renderMarkdown,
  servingChatSubscribe,
  toastError,
} from "./agent-reference-chip-harness";
import { act, fireEvent, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OTHER_TASK_ID,
  referencedAgent,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  AGENT_MATCH_UNAVAILABLE_NOTICE,
  AGENT_NOT_LISTED_NOTICE,
} from "@/lib/chats/address-open-notices";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { EMPTY_CHAT_RECORD_REFS } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;
let invalidations: MockInstance<QueryClient["invalidateQueries"]>;

/** The row a read of the chip's chat answers: archived, of the viewer's, at the host the chip names. */
function archivedRow(overrides: Parameters<typeof lookupRow>[1]) {
  return lookupRow(CHAT_A_ID, {
    ownerUserId: LOOKUP_VIEWER,
    originHostId: HOST_ID,
    publicId: PUBLIC_A,
    title: "Fix the build",
    archived: true,
    archivedAt: 5,
    ...overrides,
  });
}

/** A retraction of the copy of the chip's chat id that another computer served. */
const ANOTHER_COPY_RETRACTED = {
  [CHAT_A_ID]: { "another-host": { [LOOKUP_VIEWER]: "deleted" } },
} as const;

/** A read of the chat has written its row into the task's references, and the worker has not yet published the chat. */
function seedPointReadAheadOfProjection(): void {
  const held = session.store.getState().chatRecordRefs;
  session.store.setState({
    chatRecordRefs: {
      ...held,
      byKey: {
        ...held.byKey,
        [chatRecordKey(LOOKUP_VIEWER, HOST_ID, CHAT_A_ID)]: {
          chatId: CHAT_A_ID,
          ownerUserId: LOOKUP_VIEWER,
          hostId: HOST_ID,
          title: "Fix the build",
          publicId: PUBLIC_A,
          pendingMove: false,
          ownerEpoch: 0,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: held.seq + 1,
          readById: "projected",
        },
      },
      seq: held.seq + 1,
    },
  });
}

/** The worker's publication of the chat, as the task then holds it. */
function publishChat(): void {
  session.store.getState().applyChatRecords([archivedRow({})], null);
}

function serve(reply: LookupReply): void {
  host.answer = () => reply;
}

function serveRow(overrides: Parameters<typeof lookupRow>[1]): void {
  serve({
    kind: "rows",
    chats: [archivedRow(overrides)],
    absent: [],
    notChat: [],
  });
}

/** Draws the chip the host's answer names, and clicks it. */
async function clickChip(): Promise<{ readonly unmount: () => void }> {
  answerReference(
    referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      ownerUserId: LOOKUP_VIEWER,
      publicId: PUBLIC_A,
    }),
    {},
  );
  const view = renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
  fireEvent.click(await chipOfChatA());
  return view;
}

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSessionFor(OPEN_TASK_ID);
  session.store.setState({
    hostTransportStatus: "open",
    chatRecordListAuthoritative: true,
  });
  handleHostIds.set(session, HOST_ID);
  host = createLookupHost(17, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(OPEN_TASK_ID, () => session);
  });
  invalidations = vi.spyOn(getQueryClient(), "invalidateQueries");
});

afterEach(() => {
  vi.useRealTimers();
  invalidations.mockRestore();
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
});

describe("a click on a chip of a chat the task does not hold, while it lists only unarchived chats", () => {
  it("opens an archived chat on one click, reading it by id and asking for no chat list", async () => {
    serveRow({});

    await clickChip();

    await waitFor(() => {
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    });
    expect(host.requests).toEqual([[CHAT_A_ID]]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { publicId: PUBLIC_A },
    });
    expect(invalidations).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["under another owner", { ownerUserId: "someone-else" }],
    ["on another host", { originHostId: "host-elsewhere" }],
  ] as const)(
    "opens nothing and says no agent matches when the read row is %s",
    async (_name, overrides) => {
      serveRow(overrides);

      await clickChip();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          AGENT_MATCH_UNAVAILABLE_NOTICE,
        );
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
    [
      "an id that names no chat",
      (): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [CHAT_A_ID],
      }),
    ],
  ] as const)(
    "opens nothing and says the match is unavailable, not that the chat is not listed, after %s",
    async (_name, answer) => {
      host.answer = answer;

      await clickChip();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          AGENT_MATCH_UNAVAILABLE_NOTICE,
        );
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(invalidations).not.toHaveBeenCalled();
    },
  );

  it("says the chat is not listed, asking for no chat list, once the host answers it has no chat of the id", async () => {
    host.answer = allAbsent;
    servingChatSubscribe(AT_THE_LINE - 1, HOST_ID);

    await clickChip();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_NOT_LISTED_NOTICE,
      );
    });
    expect(invalidations).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
  });

  it("reads nothing and says the match is unavailable, never that the chat is not listed, when the stream has only retracted another computer's copy of the id", async () => {
    session.store.setState({ chatRetractions: ANOTHER_COPY_RETRACTED });
    serveRow({});

    await clickChip();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
      );
    });
    expect(host.requests).toEqual([]);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("places nothing, and says the match is unavailable, when a retraction of another copy arrives while the read and the re-check are out, whatever the re-check and the read then answer", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const drawn = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 1);
    });
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID]]);
    });

    session.store.setState({ chatRetractions: ANOTHER_COPY_RETRACTED });
    await held.releaseAndSettle();
    gate.resolve({
      kind: "rows",
      chats: [archivedRow({})],
      absent: [],
      notChat: [],
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
      );
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("ends the click at once with the unavailable notice when a retraction of another copy arrives while the read and the re-check are out, though the re-check is still held, and takes the next press", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const drawn = resolveCalls(mocks.request);
    // The re-check is held as the host's client holds it: its wait leaves
    // when the click's signal aborts.
    const heldReCheck = Promise.withResolvers<void>();
    const answered = mocks.requestWithSignal.getMockImplementation();
    mocks.requestWithSignal.mockImplementation(
      async (method, params, signal) => {
        const answer = mocks.request(method, params);
        if (method !== "agent.resolveReference") return answer;
        await new Promise<void>((resolve, reject) => {
          void heldReCheck.promise.then(resolve);
          signal?.addEventListener("abort", () => {
            reject(
              new DOMException("This operation was aborted", "AbortError"),
            );
          });
        });
        return answer;
      },
    );
    onTestFinished(() => {
      mocks.requestWithSignal.mockReset();
      if (answered !== undefined) {
        mocks.requestWithSignal.mockImplementation(answered);
      }
    });
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 1);
    });
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID]]);
    });

    session.store.setState({ chatRetractions: ANOTHER_COPY_RETRACTED });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
      );
    });
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 2);
    });
    gate.resolve({
      kind: "rows",
      chats: [archivedRow({})],
      absent: [],
      notChat: [],
    });
    await act(async () => {
      heldReCheck.resolve();
      await heldReCheck.promise;
    });

    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("says the chat is not listed, reading nothing, when this app's confirmed delete of the chat's owner and host was made", async () => {
    session.store.setState({
      confirmedChatDeletions: [
        {
          chatId: CHAT_A_ID,
          ownerUserId: LOOKUP_VIEWER,
          originHostId: HOST_ID,
        },
      ],
    });
    serveRow({});
    servingChatSubscribe(AT_THE_LINE - 1, HOST_ID);

    await clickChip();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_NOT_LISTED_NOTICE,
      );
    });
    expect(host.requests).toEqual([]);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
  });

  it("opens an agent whose row names another public id as the answer states it, so the host checks it", async () => {
    serveRow({ publicId: "agt-another" });

    await clickChip();

    await waitFor(() => {
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: LOOKUP_VIEWER, publicId: PUBLIC_A },
    });
    expect(host.requests).toEqual([[CHAT_A_ID]]);
    expect(invalidations).not.toHaveBeenCalled();
  });

  it("places nothing, and keeps no expectation, when the chat leaves the task's rows between the decision and the placement", async () => {
    serveRow({});
    navigation.beforeOpen = () => {
      session.store.setState({
        chats: { allIds: [], byId: {} },
        chatRecordRefs: EMPTY_CHAT_RECORD_REFS,
      });
    };

    await clickChip();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("places nothing, and keeps no expectation, when the task's access is lost between the decision and the placement", async () => {
    serveRow({});
    navigation.beforeOpen = () => {
      session.store.setState({ accessLost: true });
    };

    await clickChip();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing when the chip is gone before the read answers", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    const view = await clickChip();
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID]]);
    });

    view.unmount();
    gate.resolve({
      kind: "rows",
      chats: [archivedRow({})],
      absent: [],
      notChat: [],
    });
    await waitFor(() => {
      expect(chatLookupVerdict(session.store, CHAT_A_ID)).toBe("held");
    });

    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("places nothing from a row that lands on a task handle another has replaced", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    await clickChip();
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID]]);
    });
    const replacement = openLookupSessionFor(OPEN_TASK_ID);
    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
      __getOpenEpicRegistryForTests().acquire(OPEN_TASK_ID, () => replacement);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
      );
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    gate.resolve({
      kind: "rows",
      chats: [archivedRow({})],
      absent: [],
      notChat: [],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    vi.useRealTimers();

    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    replacement.dispose();
  });

  it("asks for the chat list and says it is not listed when the task lists every chat", async () => {
    session.store.setState({
      chatListCoverage: "whole",
      chatRecordListAuthoritative: true,
    });
    servingChatSubscribe(AT_THE_LINE - 1, HOST_ID);

    await clickChip();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_NOT_LISTED_NOTICE,
      );
    });
    expect(invalidations).toHaveBeenCalled();
    expect(host.requests).toEqual([]);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
  });

  it("reuses no tile open at its address when the row the read answers states another public id", async () => {
    holdChatTile(LOOKUP_VIEWER);
    serveRow({ publicId: "agt-another" });

    await clickChip();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
      );
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(host.requests).toEqual([[CHAT_A_ID]]);
  });

  it("ends the click with the unavailable notice when no read answers within the wait, and takes the next click", async () => {
    host.answer = () => new Promise<LookupReply>(() => undefined);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(chip);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    });
    expect(toastError).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
    );

    fireEvent.click(chip);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });

    expect(toastError).toHaveBeenCalledTimes(2);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
  });

  it("opens on the click, its chip not redrawn, when the chip's text is the chat's storage id and the read lands before the re-check does", async () => {
    serveRow({});
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, CHAT_A_ID),
      ).toBe(true);
    });

    await held.releaseAndSettle();

    await waitFor(() => {
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    });
    expect(host.requests).toEqual([[CHAT_A_ID]]);
  });

  it("ends the whole click with the unavailable notice at the wait, places nothing from a row and a re-check that come after, and takes the next press", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const drawn = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 1);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
    );

    gate.resolve({
      kind: "rows",
      chats: [archivedRow({})],
      absent: [],
      notChat: [],
    });
    await held.releaseAndSettle();

    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 2);
    });
  });

  it("places nothing while the worker has not published a chat a read has listed, and opens on the same click once it has", async () => {
    seedPointReadAheadOfProjection();
    host.answer = () => new Promise<LookupReply>(() => undefined);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const drawn = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 1);
    });

    held.release();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1_000);
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    publishChat();

    await waitFor(() => {
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says the match is unavailable, and places nothing, when the worker never publishes a chat a read has listed", async () => {
    seedPointReadAheadOfProjection();
    host.answer = () => new Promise<LookupReply>(() => undefined);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const drawn = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(drawn + 1);
    });

    held.release();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
    );
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an id that names no chat",
      (): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [CHAT_A_ID],
      }),
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ] as const)(
    "ends the click at once, with the re-check out, after %s, so a chat published and a re-check answered later place nothing, and the next press is taken",
    async (_name, answer) => {
      host.answer = answer;
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: LOOKUP_VIEWER,
          publicId: PUBLIC_A,
        }),
        {},
      );
      renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const held = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          AGENT_MATCH_UNAVAILABLE_NOTICE,
        );
      });

      publishChat();
      await held.releaseAndSettle();

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledTimes(1);
      const before = resolveCalls(mocks.request);
      fireEvent.click(await chipOfChatA());
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(before + 1);
      });
    },
  );

  it("keeps a chip drawn from a list row mounted, and places on the same click, when a read answers the identical row while its re-check is out", async () => {
    session.store.getState().applyChatRecordRefs(
      [
        {
          chatId: CHAT_A_ID,
          ownerUserId: "teammate",
          originHostId: HOST_ID,
          title: "Fix the build",
          publicId: PUBLIC_A,
          pendingMove: false,
          ownerEpoch: 0,
          runSettingsSummary: null,
        },
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );
    host.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.includes(CHAT_A_ID)
        ? [
            lookupRow(CHAT_A_ID, {
              ownerUserId: "teammate",
              origin: "foreign",
              originHostId: HOST_ID,
              publicId: PUBLIC_A,
              title: "Fix the build",
            }),
          ]
        : [],
      absent: ids.filter((id) => id !== CHAT_A_ID),
      notChat: [],
    });
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: "teammate",
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const before = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(before + 1);
    });

    ensureChatsHeld(session.store, [CHAT_A_ID]);
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID]]);
    });
    // The reader sends one read at a time, so a second one that has left means
    // the first answer has been applied.
    ensureChatsHeld(session.store, ["control"]);
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_A_ID], ["control"]]);
    });

    expect(chip.isConnected).toBe(true);
    expect(toastError).not.toHaveBeenCalled();
    await held.releaseAndSettle();
    await waitFor(() => {
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("navigates to another task with the public id as typed, on one click, and reads no chat by id in either task", async () => {
    answerReference(
      referencedAgent({
        taskId: OTHER_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: LOOKUP_VIEWER,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(session, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();

    fireEvent.click(chip);

    await waitFor(() => {
      expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    });
    const [, intent] = mocks.navigateToTabIntent.mock.calls[0] ?? [];
    expect(intent).toMatchObject({
      epicId: OTHER_TASK_ID,
      focus: { focusAgentPublicId: PUBLIC_A, focusArtifactId: undefined },
    });
    expect(host.requests).toEqual([]);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });
});
