import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  bodySeam,
  BOT,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  HOST,
  locks,
  mountDraftTileRig,
  noSendRuns,
  openedStreams,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { untilClockless } from "@/__tests__/until-clockless";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { holdsSendRight } from "@/lib/bots-in-tasks/draft-send-right";
import { FakePrestartClient } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/** What the person and the device had of a send when its request left. */
interface AtRequest {
  readonly request: CreateChatRequestV18;
  readonly boxes: ReadonlyArray<string | null>;
  readonly saved: ChatDraft["submission"];
}

const SENT = "build it";

let drafts: FaultyIndexedDb | null = null;

function boxes(): ReadonlyArray<string | null> {
  return screen.getAllByTestId("draft-box").map((box) => box.textContent);
}

function boxHolds(content: JsonContent): string {
  return JSON.stringify(content);
}

function send(): void {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

function type(content: JsonContent): void {
  act(() => {
    bodySeam.latestProps?.onDocumentChange(content, { from: 1, to: 1 });
  });
}

function stored(id: string): ChatDraft | undefined {
  return useChatDrafts.getState().get(id);
}

/** A New bot tab holding `SENT`, ready to send, on a computer that answers when told. */
async function mountNewBot(
  prepare: (created: ChatDraft) => Promise<unknown>,
  thread: ChatDraft["thread"],
) {
  const left: AtRequest[] = [];
  const own = { id: "" };
  const answers = [
    Promise.withResolvers<CreateChatResponseV18>(),
    Promise.withResolvers<CreateChatResponseV18>(),
  ];
  const rig = await mountDraftTileRig({
    thread,
    remoteHosts: [],
    rows: [
      chatProjection(BOT, {
        hostId: HOST,
        userId: USER,
        ownedByViewer: true,
        chatKind: "bot",
        title: "Builder",
      }),
    ],
    prepareDraft: async (created) => {
      own.id = created.id;
      await editChatDraft(created, { content: doc(SENT) });
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(HOST, CLAUDE_SETTINGS, 1);
      await prepare(created);
    },
    handlers: {
      ...claudeCatalog([CLAUDE_SETTINGS.model], []),
      "epic.createChat": (request) => {
        left.push({
          request,
          boxes: boxes(),
          saved: stored(own.id)?.submission ?? null,
        });
        return answers[left.length - 1].promise;
      },
    },
  });
  await act(() =>
    untilClockless(() => bodySeam.latestProps?.canSubmit === true),
  );
  return { ...rig, left, answers };
}

/** The tab the draft was in, which its chat takes over. */
function tabShows(tabId: string) {
  const tiles =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {};
  return Object.values(tiles).map((tile) => [tile?.type, tile?.id]);
}

/** The draft's tab turns into its chat in a step of its own, after the send. */
async function becomesChat(tabId: string, chatId: string): Promise<void> {
  await act(() =>
    untilClockless(() => tabShows(tabId).every(([type]) => type === "chat")),
  );
  expect(tabShows(tabId)).toEqual([["chat", chatId]]);
}

const nothingMore = (): Promise<void> => Promise.resolve();

/** Another window that has the right to send `created`, until it is let go. */
async function heldElsewhere(
  created: ChatDraft,
  released: Promise<void>,
): Promise<void> {
  const taken = Promise.withResolvers<void>();
  void navigator.locks.request(`${created.id}:send-right`, () => {
    taken.resolve();
    return released;
  });
  await taken.promise;
}

/** The right to send, as one more window of the app sees it. */
function anotherWindow(): Promise<
  typeof import("@/lib/bots-in-tasks/draft-send-right")
> {
  vi.resetModules();
  return import("@/lib/bots-in-tasks/draft-send-right");
}

/** Picked by the task's rule alone, so it is saved before anything is asked. */
function followsRule(created: ChatDraft) {
  return changeChatDraft(created, (current) => ({
    ...current,
    hostChosenBy: "rule",
  }));
}

/** A request without the ids, which are each draft's own. */
function withoutIds(request: CreateChatRequestV18) {
  return {
    ...request,
    chatId: null,
    initialMessage: {
      ...request.initialMessage,
      messageId: null,
      clientActionId: null,
    },
  };
}

/** `mountNewBot` once its window may send at once. */
async function mountReady() {
  const rig = await mountNewBot(nothingMore, null);
  await untilClockless(() => holdsSendRight(rig.draft.id));
  return rig;
}

async function answer(
  waiting: PromiseWithResolvers<CreateChatResponseV18>,
  response: CreateChatResponseV18,
): Promise<void> {
  await act(async () => {
    waiting.resolve(response);
    await untilClockless(noSendRuns);
  });
}

function storeClosed(chatId: string): CreateChatResponseV18 {
  return {
    chatId,
    refusal: {
      kind: "local-store-unavailable",
      message: "The store is closed.",
      remedy: "Reopen it.",
    },
  };
}

beforeEach(() => {
  startDraftTileCase();
  // The draft store keeps the connection its first case opened.
  drafts ??= installFaultyIndexedDb("drafts");
});
afterEach(() => {
  drafts?.arm(() => false);
  endDraftTileCase();
  clearPrestartHosts();
});
afterAll(() => drafts?.restore());

describe("Send in a New bot tab with only text", () => {
  it("asks the computer for the chat before the message is shown or anything is saved", async () => {
    const { draft, left } = await mountReady();

    send();
    await untilClockless(() => left.length === 1);

    expect(left[0].boxes).toEqual([boxHolds(doc(SENT))]);
    expect(left[0].saved).toBeNull();
    await act(() =>
      untilClockless(() => (stored(draft.id)?.submission ?? null) !== null),
    );
    expect(stored(draft.id)?.submission?.request).toEqual(left[0].request);
    expect(screen.getByText(SENT)).toBeDefined();
    expect(boxes()).not.toContain(boxHolds(doc(SENT)));
  });

  it("does so for an agent the computer doesn't start early", async () => {
    const computer = new FakePrestartClient("client-own");
    installPrestartHost(HOST, computer, { held: 0 });
    const { draft, left } = await mountReady();
    act(() => bodySeam.latestProps?.onAuthoredDocumentChange?.());
    await act(() => untilClockless(() => computer.live.length === 1));
    act(() => computer.live[0].emitState("unsupported", "harness"));

    send();
    await untilClockless(() => left.length === 1);

    expect(left[0].request.chatId).toBe(draft.chatId);
    expect(left[0].boxes).toEqual([boxHolds(doc(SENT))]);
    expect(left[0].saved).toBeNull();
  });

  it("sends and shows the message while the device still saves something else", async () => {
    const { draft, tabId, left, answers } = await mountReady();
    const save = drafts?.holdNextWrite();
    const earlier = changeChatDraft(draft, (current) => ({
      ...current,
      revision: current.revision + 1,
    }));
    await save?.whenParked;

    send();
    await act(() => untilClockless(() => boxes()[0] !== boxHolds(doc(SENT))));

    expect(left).toHaveLength(1);
    expect(screen.getByText(SENT)).toBeDefined();
    save?.release();
    await earlier;
    await answer(answers[0], { chatId: draft.chatId, resolution: "created" });
    await becomesChat(tabId, draft.chatId);
  });

  it("listens to the chat once the computer has it, while the device still saves the draft", async () => {
    const { draft, left, answers } = await mountReady();
    const save = drafts?.holdNextWrite();

    send();
    await untilClockless(() => left.length === 1);
    await save?.whenParked;
    expect(openedStreams).toEqual([]);
    answers[0].resolve({ chatId: draft.chatId, resolution: "created" });
    await act(() => untilClockless(() => openedStreams.length > 0));

    expect(openedStreams).toEqual([draft.chatId]);
    save?.release();
    await act(() => untilClockless(noSendRuns));
  });

  it("opens the chat when the device can save nothing", async () => {
    const { draft, tabId, left, answers } = await mountReady();
    drafts?.arm(() => true);

    send();
    await untilClockless(() => left.length === 1);
    await answer(answers[0], { chatId: draft.chatId, resolution: "created" });

    await becomesChat(tabId, draft.chatId);
  });

  it("gives a refused message back when the device can save nothing, and asks for the same chat once it can", async () => {
    const { draft, left, answers } = await mountReady();
    drafts?.arm(() => true);

    send();
    await untilClockless(() => left.length === 1);
    await answer(answers[0], storeClosed(draft.chatId));

    expect(boxes()).toEqual([boxHolds(doc(SENT))]);
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't save this draft on this device.",
    );

    drafts?.arm(() => false);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "Repair the chat storage on the selected computer, then retry.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => left.length === 2);
    expect(left[1].request).toEqual(left[0].request);
  });

  it("sends once however often Send is pressed before the next frame", async () => {
    const { draft, left, answers } = await mountReady();

    act(() => {
      const button = screen.getByRole("button", { name: "Send" });
      button.click();
      button.click();
      // As a key does, this shows the message that has left before it is heard.
      window.dispatchEvent(new Event("keydown"));
      button.click();
    });
    await untilClockless(() => left.length === 1);
    await answer(answers[0], { chatId: draft.chatId, resolution: "created" });

    expect(left).toHaveLength(1);
  });

  it("puts a key pressed straight after Send in the next message", async () => {
    const { draft, left, answers } = await mountReady();

    act(() => {
      screen.getByRole("button", { name: "Send" }).click();
      window.dispatchEvent(new Event("keydown"));
    });
    expect(boxes()).not.toContain(boxHolds(doc(SENT)));
    type(doc("next"));
    await untilClockless(() => left.length === 1);

    expect(left[0].request.initialMessage?.content).toEqual(doc(SENT));
    expect(boxes()).toEqual([boxHolds(doc("next"))]);
    await answer(answers[0], storeClosed(draft.chatId));
    expect((await readChatDraft(USER, draft.id))?.content).toEqual({
      type: "doc",
      content: [...(doc(SENT).content ?? []), ...(doc("next").content ?? [])],
    });
  });
});

describe("Send that has to save or ask first", () => {
  it.each([
    ["a computer that only the task's rule chose", followsRule, null],
    [
      "a thread",
      nothingMore,
      { botChatId: BOT, anchorMessageId: null, anchorAt: null },
    ],
  ])(
    "saves the draft of %s before it asks for the chat",
    async (_name, prepare, thread) => {
      const { draft, left } = await mountNewBot(prepare, thread);

      send();
      await untilClockless(() => left.length === 1);

      expect(left[0].saved?.request).toEqual(left[0].request);
      expect(left[0].request.chatId).toBe(draft.chatId);
    },
  );

  it("asks for the same as a press that sends at once", async () => {
    const atOnce = await mountReady();
    send();
    await untilClockless(() => atOnce.left.length === 1);
    expect(atOnce.left[0].saved).toBeNull();
    await answer(atOnce.answers[0], {
      chatId: atOnce.draft.chatId,
      resolution: "created",
    });
    endDraftTileCase();
    startDraftTileCase();
    const released = Promise.withResolvers<void>();
    const afterSave = await mountNewBot(
      (created) => heldElsewhere(created, released.promise),
      null,
    );

    send();
    released.resolve();
    await untilClockless(() => afterSave.left.length === 1);

    expect(afterSave.left[0].saved).not.toBeNull();
    expect(withoutIds(afterSave.left[0].request)).toEqual(
      withoutIds(atOnce.left[0].request),
    );
  });

  it("asks for nothing while another window that sent the draft has not saved it", async () => {
    const other = Promise.withResolvers<void>();
    const { draft, left } = await mountNewBot(
      (created) => heldElsewhere(created, other.promise),
      null,
    );

    send();
    await act(() => untilClockless(() => boxes()[0] !== boxHolds(doc(SENT))));
    await act(() =>
      untilClockless(() => locks?.heldNames().includes(draft.id) === true),
    );
    expect(left).toEqual([]);
    // The other window sent it under a chat id of its own.
    await changeChatDraft(draft, (current) => ({
      ...current,
      chatId: "chat-of-the-other-window",
    }));
    expect(left).toEqual([]);

    other.resolve();
    await untilClockless(() => left.length === 1);
    expect(left[0].request.chatId).toBe("chat-of-the-other-window");
  });
});

describe("another window that wants to send the draft", () => {
  it.each([
    ["a message that left inside the press", nothingMore],
    ["a message that is saved first", followsRule],
  ])("may not before %s is in the saved draft", async (_name, prepare) => {
    const { draft, left, answers } = await mountNewBot(prepare, null);
    await untilClockless(() => holdsSendRight(draft.id));
    const other = await anotherWindow();
    const save = drafts?.holdNextWrite();
    const order: string[] = [];

    send();
    await save?.whenParked;
    const asked = other.takeSendRight(draft.id).then(() => {
      order.push("the other window may send");
    });
    await untilClockless(() => !holdsSendRight(draft.id));
    order.push("saved");
    save?.release();
    await untilClockless(() => left.length === 1);
    await answer(answers[0], { chatId: draft.chatId, resolution: "created" });
    await asked;

    expect(order).toEqual(["saved", "the other window may send"]);
  });
});
