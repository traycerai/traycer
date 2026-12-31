import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  emitOpeningTurn,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { UNTITLED_EPIC_TITLE } from "@/lib/display-title";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  selectInitialChatHandoff,
  stopOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  PendingTask,
  clearTaskReservations,
  holdPendingTaskSelection,
  holdPendingTaskText,
  pendingTaskSelection,
  pendingTaskText,
  pendingTasks,
  subscribeTaskReservations,
  taskReservationsSnapshot,
  type TaskLaunchIds,
} from "@/stores/home/pending-task";
import {
  SENDING_HOST_ID as HOST_ID,
  CREATE_REQUEST,
  SENDING_USER_ID,
  sendingAttempt,
  sendingBeginInput as beginInput,
  textDocument as text,
} from "./sending-draft-fixture";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

let draftId = "";
let restored: JsonContent[][] = [];
let pending: PendingTask;

function reservedIds(): TaskLaunchIds {
  const reservation = taskReservationsSnapshot().get(draftId);
  if (reservation === undefined) throw new Error("expected a reservation");
  return reservation;
}

beforeEach(() => {
  useInitialChatHandoffStore.getState().resetForTests();
  draftId = `pending-task-draft-${crypto.randomUUID()}`;
  restored = [];
  pending = new PendingTask(draftId, (paragraphs) => {
    restored.push(paragraphs);
  });
});

afterEach(() => {
  clearTaskReservations();
  pendingTasks.setState(new Map(), true);
});

describe("PendingTask's reserved task", () => {
  it("gives its attempt the ids fixed at the press, and a new message new ones", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const first = reservedIds();
    const draftAttempt = sendingAttempt(draftId, content);
    pending.attach(draftAttempt, HOST_ID);

    const launch = pending.launch(draftAttempt, () => {
      throw new Error("the attempt must take the press's ids");
    });
    expect(launch).toMatchObject({
      epicId: first.epicId,
      chatId: first.chatId,
      tabId: first.tabId,
      messageId: first.messageId,
      clientActionId: first.clientActionId,
    });

    pending.edit();
    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    expect(pending.begin(beginInput(text("another")))).toBe(true);
    expect(reservedIds()).not.toMatchObject({ epicId: first.epicId });
    expect(reservedIds().tabId).not.toBe(first.tabId);
  });

  it("releases the reservation and the canvas record when the send fails, handing back what this window typed in the task", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const ids = reservedIds();
    expect(useEpicCanvasStore.getState().tabsById[ids.tabId]).toBeDefined();
    useEpicCanvasStore.getState().markArtifactPendingCreate(ids.chatId);
    const scope = {
      hostId: HOST_ID,
      userId: SENDING_USER_ID,
      epicId: ids.epicId,
    };
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(scope, ids.chatId, ids.messageId, [
        { text: "queued", messageId: "f-1", clientActionId: "fc-1" },
      ]);
    holdPendingTaskText(ids.epicId, text("unfinished"));
    const draftAttempt = sendingAttempt(draftId, content);
    pending.attach(draftAttempt, HOST_ID);

    pending.finish(draftAttempt);

    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    const canvas = useEpicCanvasStore.getState();
    expect(canvas.tabsById[ids.tabId]).toBeUndefined();
    expect(canvas.canvasByTabId[ids.tabId]).toBeUndefined();
    expect(canvas.pendingCreateArtifactIds.has(ids.chatId)).toBe(false);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope),
    ).toBeNull();
    expect(pendingTaskText(ids.epicId)).toBeNull();
    expect(restored).toEqual([
      [
        { type: "paragraph", content: [{ type: "text", text: "queued" }] },
        { type: "paragraph", content: [{ type: "text", text: "unfinished" }] },
      ],
    ]);
    expect(pending.view.getState()?.failed).toBe(true);
  });

  it.each(["unchanged", "edited", "changed launch"] as const)(
    "keeps Stop on the unanswered create only for an exact Retry when preparation fails (%s)",
    async (variant) => {
      const content = docOfDeviceFiles([await deviceFile("original.csv")]);
      const input = beginInput(content);
      expect(pending.begin(input)).toBe(true);
      const ids = reservedIds();
      const sent = { ...sendingAttempt(draftId, content), createStarted: true };
      pending.attach(sent, HOST_ID);
      pending.request(sent, CREATE_REQUEST, input.launch, () =>
        Promise.resolve("unknown"),
      );
      pending.finish(sent);
      expect(pending.begin(beginInput(content))).toBe(true);
      expect(reservedIds().chatId).toBe(ids.chatId);
      const retry = sendingAttempt(
        draftId,
        variant === "edited"
          ? docOfDeviceFiles([await deviceFile("other.csv")])
          : content,
      );
      pending.attach(retry, HOST_ID);
      const stop = stopOpening({
        ...ids,
        hostId: HOST_ID,
        userId: SENDING_USER_ID,
      });
      expect(stop.reserved).toBe(true);
      if (variant === "changed launch") {
        await expect(
          pending.reconcile(retry, {
            ...input.launch,
            settings: { ...input.launch.settings, model: "another-model" },
          }),
        ).resolves.toBe(false);
      } else pending.filesStopped(retry, "Missing file");
      pending.finish(retry);
      const entries = useInitialChatHandoffStore.getState().openingStops;
      if (variant !== "unchanged") {
        expect(entries).toHaveLength(0);
        return;
      }
      expect(entries.map((entry) => entry.stop.id)).toEqual([stop.id]);
      const address = {
        ...ids,
        hostId: HOST_ID,
        snapshotHostId: HOST_ID,
        userId: SENDING_USER_ID,
      };
      const chat = createLegacyChatSessionHarness(address);
      onTestFinished(() => chat.handle.dispose());
      entries[0].stop.follow(chat.handle.store.getState(), false);
      emitLegacySnapshot(chat.callbacks(), address, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
      emitOpeningTurn(
        chat.callbacks(),
        address,
        ids.messageId,
        "original-turn",
      );
      expect(chat.sent).toMatchObject([
        { kind: "stop", turnId: "original-turn" },
      ]);
    },
  );

  it.each(["fresh IDs", "failed save", "unknown"] as const)(
    "retires the issued Stop only on confirmed absence during edited Retry (%s)",
    async (scenario) => {
      const original = text("original");
      const first = beginInput(original);
      expect(pending.begin(first)).toBe(true);
      const ids = reservedIds();
      const sent = {
        ...sendingAttempt(draftId, original),
        createStarted: true,
      };
      pending.attach(sent, HOST_ID);
      pending.request(sent, CREATE_REQUEST, first.launch, () =>
        Promise.resolve(scenario === "unknown" ? "unknown" : "absent"),
      );
      const old = stopOpening({
        ...ids,
        hostId: HOST_ID,
        userId: SENDING_USER_ID,
      });
      pending.finish(sent);
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.map((entry) => entry.stop),
      ).toEqual([old]);
      const fresh = scenario === "fresh IDs";
      const content = fresh ? text("edited") : original;
      const input = beginInput(content);
      expect(
        pending.begin({
          ...input,
          saveHandoff: (target) => {
            if (scenario === "failed save" && target.chatId !== ids.chatId)
              return false;
            return input.saveHandoff(target);
          },
        }),
      ).toBe(true);
      const nextIds = reservedIds();
      expect(nextIds.chatId === ids.chatId).toBe(!fresh);
      const retry = sendingAttempt(draftId, content);
      pending.attach(retry, HOST_ID);
      const next = fresh
        ? stopOpening({ ...nextIds, hostId: HOST_ID, userId: SENDING_USER_ID })
        : null;
      await expect(
        pending.reconcile(retry, {
          ...input.launch,
          settings: { ...input.launch.settings, model: "another-model" },
        }),
      ).resolves.toBe(fresh);
      const held = useInitialChatHandoffStore
        .getState()
        .openingStops.map((entry) => entry.stop.id);
      if (scenario === "unknown") expect(held).toEqual([old.id]);
      else expect(held).toEqual(next ? [next.id] : []);
    },
  );

  it("reuses its ids for an unchanged Retry after an upload failure, which made no create", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const first = reservedIds();
    const draftAttempt = sendingAttempt(draftId, content);
    pending.attach(draftAttempt, HOST_ID);
    pending.missingImages(draftAttempt, ["hash-1"]);

    pending.finish(draftAttempt);

    expect(pending.view.getState()?.failed).toBe(true);
    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
        hostId: HOST_ID,
        userId: SENDING_USER_ID,
        epicId: first.epicId,
      }),
    ).toBeNull();

    expect(pending.begin(beginInput(content))).toBe(true);
    expect(reservedIds()).toEqual(first);
  });

  describe("cancelling a Send's task", () => {
    function recordOf(epicId: string) {
      return selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
        hostId: HOST_ID,
        userId: SENDING_USER_ID,
        epicId,
      });
    }

    it("keeps the record of a lost create when a Retry under its ids is cancelled", () => {
      const content = text("hello");
      const input = beginInput(content);
      expect(pending.begin(input)).toBe(true);
      const first = reservedIds();
      const lost = { ...sendingAttempt(draftId, content), createStarted: true };
      pending.attach(lost, HOST_ID);
      pending.request(lost, CREATE_REQUEST, input.launch, () =>
        Promise.resolve("unknown"),
      );
      pending.finish(lost);
      expect(recordOf(first.epicId)).not.toBeNull();

      expect(pending.begin(beginInput(content))).toBe(true);
      expect(reservedIds()).toEqual(first);
      pending.edit();

      expect(taskReservationsSnapshot().has(draftId)).toBe(false);
      expect(recordOf(first.epicId)).not.toBeNull();
    });

    it("keeps the record of a lost create when a Retry under its ids fails before its own create", () => {
      const content = text("hello");
      const input = beginInput(content);
      expect(pending.begin(input)).toBe(true);
      const first = reservedIds();
      const lost = { ...sendingAttempt(draftId, content), createStarted: true };
      pending.attach(lost, HOST_ID);
      pending.request(lost, CREATE_REQUEST, input.launch, () =>
        Promise.resolve("unknown"),
      );
      pending.finish(lost);

      expect(pending.begin(beginInput(content))).toBe(true);
      expect(reservedIds()).toEqual(first);
      const retry = sendingAttempt(draftId, content);
      pending.attach(retry, HOST_ID);
      pending.finish(retry);

      expect(recordOf(first.epicId)).not.toBeNull();
    });

    it("withdraws the record of a first Send that made no create", () => {
      expect(pending.begin(beginInput(text("hello")))).toBe(true);
      const first = reservedIds();
      expect(recordOf(first.epicId)).not.toBeNull();

      pending.edit();

      expect(recordOf(first.epicId)).toBeNull();
    });
  });

  it("names a sending draft's header tab as the untitled task", async () => {
    const ready = Promise.withResolvers<void>();
    installTabSyncCoordinator({ readyPromise: ready.promise });
    onTestFinished(__resetTabSyncCoordinatorForTesting);
    // The coordinator's own continuation on this promise was registered at
    // install, so it has run by the time this one does.
    ready.resolve();
    await ready.promise;
    const id = useLandingDraftStore.getState().createDraft(null);
    draftId = id;
    pending = new PendingTask(id, () => undefined);
    const nameOf = (): string | undefined =>
      getHeaderTabs().find((tab) => tab.kind === "draft" && tab.id === id)
        ?.name;
    const before = nameOf();
    expect(before).not.toBe(UNTITLED_EPIC_TITLE);

    pending.begin(beginInput(text("hello")));

    expect(nameOf()).toBe(UNTITLED_EPIC_TITLE);
  });

  it("keeps what the task's box holds only while its create is pending", () => {
    expect(pending.begin(beginInput(text("hello")))).toBe(true);
    const { epicId } = reservedIds();

    holdPendingTaskText(epicId, text("typed"));
    expect(pendingTaskText(epicId)).toEqual(text("typed"));

    pending.edit();
    expect(pendingTaskText(epicId)).toBeNull();
    holdPendingTaskText(epicId, text("late"));
    expect(pendingTaskText(epicId)).toBeNull();
  });

  it("returns the held text to the draft when the Send ends without the task", () => {
    expect(pending.begin(beginInput(text("hello")))).toBe(true);
    holdPendingTaskText(reservedIds().epicId, text("typed in the box"));

    pending.edit();

    expect(restored).toEqual([
      [
        {
          type: "paragraph",
          content: [{ type: "text", text: "typed in the box" }],
        },
      ],
    ]);
  });

  it("makes the held text the chat's draft before the reservation turns adopted, for a listener that reads it then", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const ids = reservedIds();
    holdPendingTaskText(ids.epicId, text("typed in the box"));
    const draftAttempt = sendingAttempt(draftId, content);
    pending.attach(draftAttempt, HOST_ID);
    const readAtAdoption: JsonContent[] = [];
    const stop = subscribeTaskReservations(() => {
      if (taskReservationsSnapshot().get(draftId)?.state === "adopted")
        readAtAdoption.push(
          readComposerDraftSnapshot({
            epicId: ids.epicId,
            chatId: ids.chatId,
          }).content,
        );
    });
    onTestFinished(stop);
    const landed = pending.landed(draftAttempt);
    if (landed === null) throw new Error("expected the reserved tab");
    useEpicCanvasStore.getState().adoptReservedEpicTab(landed.tab);

    pending.settleLanded();

    expect(readAtAdoption).toEqual([text("typed in the box")]);
    expect(pendingTaskText(ids.epicId)).toBeNull();
  });

  describe("a stored chat draft, as another window left it", () => {
    function storeRow(epicId: string, chatId: string, value: string): void {
      useComposerDraftStore
        .getState()
        .replaceDraft({ epicId, chatId }, text(value), null);
    }

    function failedSend(): { epicId: string; chatId: string } {
      const content = text("hello");
      expect(pending.begin(beginInput(content))).toBe(true);
      return reservedIds();
    }

    it("is left as it was, and none of it reaches the landing draft, when a Send fails with nothing held", () => {
      const ids = failedSend();
      storeRow(ids.epicId, ids.chatId, "other window");
      const draftAttempt = sendingAttempt(draftId, text("hello"));
      pending.attach(draftAttempt, HOST_ID);

      pending.finish(draftAttempt);

      expect(restored).toEqual([]);
      expect(
        readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
          .content,
      ).toEqual(text("other window"));
    });

    it("is left as it was when a failed Send hands back the held text, and only the held text returns", () => {
      const ids = failedSend();
      storeRow(ids.epicId, ids.chatId, "other window");
      holdPendingTaskText(ids.epicId, text("held here"));
      const draftAttempt = sendingAttempt(draftId, text("hello"));
      pending.attach(draftAttempt, HOST_ID);

      pending.finish(draftAttempt);

      expect(restored).toEqual([[...(text("held here").content ?? [])]]);
      expect(
        readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
          .content,
      ).toEqual(text("other window"));
    });

    it("keeps its blocks above the held text, which the answer appends", () => {
      const content = text("hello");
      expect(pending.begin(beginInput(content))).toBe(true);
      const ids = reservedIds();
      storeRow(ids.epicId, ids.chatId, "B");
      holdPendingTaskText(ids.epicId, text("A"));
      const draftAttempt = sendingAttempt(draftId, content);
      pending.attach(draftAttempt, HOST_ID);
      const landed = pending.landed(draftAttempt);
      if (landed === null) throw new Error("expected the reserved tab");
      useEpicCanvasStore.getState().adoptReservedEpicTab(landed.tab);

      pending.settleLanded();

      expect(
        readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
          .content,
      ).toEqual({
        type: "doc",
        content: [...(text("B").content ?? []), ...(text("A").content ?? [])],
      });
    });
  });

  describe("input that holds no sendable text", () => {
    const blank: { what: string; doc: JsonContent }[] = [
      { what: "whitespace", doc: text("   ") },
      {
        what: "two empty paragraphs",
        doc: {
          type: "doc",
          content: [{ type: "paragraph" }, { type: "paragraph" }],
        },
      },
      {
        what: "a hard break",
        doc: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "hardBreak" }] }],
        },
      },
    ];

    it.each(blank)(
      "goes back to the landing draft when the Send fails: $what",
      ({ doc }) => {
        expect(pending.begin(beginInput(text("hello")))).toBe(true);
        holdPendingTaskText(reservedIds().epicId, doc);

        pending.edit();

        expect(restored).toEqual([doc.content]);
      },
    );

    it.each(blank)(
      "is appended to the chat's draft at the answer: $what",
      ({ doc }) => {
        const content = text("hello");
        expect(pending.begin(beginInput(content))).toBe(true);
        const ids = reservedIds();
        holdPendingTaskText(ids.epicId, doc);
        const draftAttempt = sendingAttempt(draftId, content);
        pending.attach(draftAttempt, HOST_ID);
        const landed = pending.landed(draftAttempt);
        if (landed === null) throw new Error("expected the reserved tab");
        useEpicCanvasStore.getState().adoptReservedEpicTab(landed.tab);

        pending.settleLanded();

        expect(
          readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
            .content.content,
        ).toEqual(doc.content);
      },
    );

    const emptyBox: JsonContent = {
      type: "doc",
      content: [{ type: "paragraph" }],
    };

    it("adds nothing for an empty box when the Send fails", () => {
      expect(pending.begin(beginInput(text("hello")))).toBe(true);
      holdPendingTaskText(reservedIds().epicId, emptyBox);

      pending.edit();

      expect(restored).toEqual([]);
    });

    it("adds nothing for an empty box at the answer", () => {
      const content = text("hello");
      expect(pending.begin(beginInput(content))).toBe(true);
      const ids = reservedIds();
      holdPendingTaskText(ids.epicId, emptyBox);
      const draftAttempt = sendingAttempt(draftId, content);
      pending.attach(draftAttempt, HOST_ID);
      const landed = pending.landed(draftAttempt);
      if (landed === null) throw new Error("expected the reserved tab");
      useEpicCanvasStore.getState().adoptReservedEpicTab(landed.tab);

      pending.settleLanded();

      expect(
        readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
          .content,
      ).toEqual(
        readComposerDraftSnapshot({ epicId: "never-typed", chatId: "none" })
          .content,
      );
    });
  });

  describe("where the caret is in the held text", () => {
    const CARET = { from: 3, to: 5 };

    it("is kept only while the task's create is pending", () => {
      expect(pending.begin(beginInput(text("hello")))).toBe(true);
      const { epicId } = reservedIds();

      holdPendingTaskSelection(epicId, CARET);
      expect(pendingTaskSelection(epicId)).toEqual(CARET);

      pending.edit();
      expect(pendingTaskSelection(epicId)).toBeNull();
      holdPendingTaskSelection(epicId, CARET);
      expect(pendingTaskSelection(epicId)).toBeNull();
    });

    it("is emptied when the reservations are cleared", () => {
      expect(pending.begin(beginInput(text("hello")))).toBe(true);
      const { epicId } = reservedIds();
      holdPendingTaskSelection(epicId, CARET);

      clearTaskReservations();

      expect(pendingTaskSelection(epicId)).toBeNull();
    });

    it("goes with the text to the new task when a lost create made nothing and the draft was edited", async () => {
      const content = text("hello");
      const input = beginInput(content);
      expect(pending.begin(input)).toBe(true);
      const first = reservedIds();
      holdPendingTaskText(first.epicId, text("typed meanwhile"));
      holdPendingTaskSelection(first.epicId, CARET);
      const sent = sendingAttempt(draftId, content);
      pending.attach(sent, HOST_ID);
      pending.request(sent, CREATE_REQUEST, input.launch, () =>
        Promise.resolve("absent"),
      );

      const edited = {
        ...input.launch,
        settings: { ...input.launch.settings, model: "another-model" },
      };
      await expect(pending.reconcile(sent, edited)).resolves.toBe(true);

      const moved = reservedIds();
      expect(moved.epicId).not.toBe(first.epicId);
      expect(pendingTaskText(moved.epicId)).toEqual(text("typed meanwhile"));
      expect(pendingTaskSelection(moved.epicId)).toEqual(CARET);
      expect(pendingTaskSelection(first.epicId)).toBeNull();
    });
  });

  it("empties the held text when the reservations are cleared", () => {
    expect(pending.begin(beginInput(text("hello")))).toBe(true);
    const { epicId } = reservedIds();
    holdPendingTaskText(epicId, text("typed"));

    clearTaskReservations();

    expect(pendingTaskText(epicId)).toBeNull();
  });

  it.each([
    { lookup: "found no task", madeNothing: true, kept: false },
    { lookup: "was not answered", madeNothing: false, kept: true },
  ])(
    "after a create went out and its lookup $lookup, a failed Send keeps the record: $kept",
    ({ madeNothing, kept }) => {
      const content = text("hello");
      expect(pending.begin(beginInput(content))).toBe(true);
      const { epicId } = reservedIds();
      const sent = sendingAttempt(draftId, content);
      sent.createStarted = true;
      pending.attach(sent, HOST_ID);
      if (madeNothing) pending.madeNothing(sent);

      pending.finish(sent);

      const record = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        { hostId: HOST_ID, userId: SENDING_USER_ID, epicId },
      );
      expect(record !== null).toBe(kept);
    },
  );
});
