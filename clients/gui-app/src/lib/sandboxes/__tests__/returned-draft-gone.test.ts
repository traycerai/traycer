/**
 * A new task's first message whose start ended with no chat, on desktop: the
 * window's real opening record and its driver, over main's real drafts, which
 * the message comes back through.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  DRAFT,
  EPIC,
  FIRST,
  SEND,
  USER,
  cleanUp,
  during,
  giveBack,
  onCleanUp,
  openWindow,
  paragraphs,
  recordedSend,
  startMain,
  until,
  type Main,
  type Window,
} from "./take-returned-draft.fixture";

const CHAT_ID = pendingSandboxSendChatId(SEND);
const INSTANCE_ID = "opening-tile";
const TYPED = "and then the tests";
const TYPED_DRAFT = pendingSandboxRecoveryDraftId(`${SEND}:typed`);
const ROUND_MS = 10_000;

/** The held send of a confirmed task, as a Start Send left it in its window. */
function heldSend(overrides: Partial<PendingSandboxSend>): PendingSandboxSend {
  return {
    ...recordedSend(composerDoc(FIRST)),
    epicConfirmed: true,
    landingSource: {
      draftId: "source-draft",
      windowId: "w1",
      ownershipEpoch: null,
      clearRevision: 0,
    },
    ...overrides,
  };
}

/**
 * One window whose opening tile draws a held send, with `typed` in its box for
 * the next message.
 */
async function opened(
  overrides: Partial<PendingSandboxSend>,
  typed: JsonContent | null,
) {
  const m = await startMain(nodeDesktopStateFs);
  const w = await openWindow(m, "w1");
  const openings = await import("@/stores/sandboxes/opening-send-store");
  const delivery = await import("@/lib/sandboxes/opening-send-delivery");
  const ending = await import("@/lib/sandboxes/opening-send-ending");
  const landing = await import("@/stores/home/landing-draft-store");
  const sends = await import("@/lib/persist/landing-sends-port");
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { pane, SPEC_A } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  const tile = {
    type: "chat-opening" as const,
    id: CHAT_ID,
    instanceId: INSTANCE_ID,
    name: "New chat",
    hostId: "host-1",
  };
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC, { tabId: "tab-1", name: "Sandbox task" }, []);
  const showTiles = (tiles: ReadonlyArray<typeof tile | typeof SPEC_A>) => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        "tab-1": {
          root: pane(
            "pane-1",
            tiles.map(({ instanceId }) => instanceId),
          ),
          activePaneId: "pane-1",
          tilesByInstanceId: Object.fromEntries(
            tiles.map((each) => [each.instanceId, each]),
          ),
          sizesByGroupId: {},
        },
      },
    });
  };
  showTiles([SPEC_A, tile]);
  const send = heldSend(overrides);
  w.pending.usePendingSandboxSendStore.getState().add(send);
  const recordOpening = (): void => {
    openings.recordOpeningSend({
      sendId: SEND,
      epicId: EPIC,
      instanceId: INSTANCE_ID,
      content: composerDoc(FIRST),
      settings: PICKED_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });
    if (typed !== null) openings.holdOpeningText(CHAT_ID, typed);
  };
  recordOpening();
  onCleanUp(delivery.followOpeningSends());
  await m.main.flush();
  // Every state the New bot draft passes through.
  const newBotStates: string[] = [];
  onCleanUp(
    modal.useNewConversationModalStore.subscribe(() => {
      newBotStates.push(JSON.stringify(w.newBot()?.content ?? null));
    }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return {
    m,
    w,
    openings,
    ending,
    landing,
    send,
    recordOpening,
    newBotEverHeld: (text: string) =>
      newBotStates.some((state) => state.includes(text)),
    closeTile: () => showTiles([SPEC_A]),
    /**
     * Main can no longer read its ledger, and tells the window so. The call
     * it returns reads it again, which main announces too.
     */
    loseLedger: (): (() => void) => {
      const unreadable = vi
        .spyOn(m.ledger.fs, "readFile")
        .mockImplementation(() => {
          throw new Error("EIO");
        });
      m.ledger.store.load();
      return () => {
        unreadable.mockRestore();
        m.ledger.store.load();
      };
    },
    /**
     * Counts the installs of the typed text's own draft. A caller that tries
     * without pause never yields, so it is stopped after a few.
     */
    countTypedInstalls: (): { count: number } => {
      const tries = { count: 0 };
      const { installLandingDraft } = landing.useLandingDraftStore.getState();
      landing.useLandingDraftStore.setState({
        installLandingDraft: (input) => {
          if (input.id === TYPED_DRAFT) tries.count += 1;
          if (tries.count > 20) throw new Error("tried over and over");
          return installLandingDraft(input);
        },
      });
      return tries;
    },
    /**
     * The start ends with no chat. Main ends a marked send's record, and the
     * window's next read of the records is without it.
     */
    endSend: () => {
      w.pending.usePendingSandboxSendStore.setState({ sends: {} });
    },
    record: () => openings.readOpeningSend(CHAT_ID),
    /** The tile draws the New bot box, or the record went with its tile. */
    over: () => {
      const record = openings.readOpeningSend(CHAT_ID);
      return record === null || typeof record.ended === "object";
    },
    startPageDraft: (id: string) =>
      w.startPageDrafts().find((draft) => draft.id === id),
    /** The Start page's Send of the returned draft reached its task. */
    deliverSent: () => {
      expect(
        sends.recordDesktopDraftDelivery({
          draftId: DRAFT,
          target: { hostId: "host-1", accountId: USER },
        }),
      ).toBe(true);
    },
    /** The same, heard by main alone: this window's notice is still on its way. */
    deliverSentUnheard: () => {
      m.ledger.hold(w.windowId);
      expect(
        m.ledger.openWindow("w2").landingSends.call({
          kind: "retire-draft",
          draftId: DRAFT,
          clearRevision: 0,
          deleteTarget: { hostId: "host-1", accountId: USER },
          hostDeleted: false,
          hostDelivered: true,
        }).kind,
      ).toBe("draft-retired");
    },
    /** The Start page's Send takes its draft out of this window. */
    consumeSent: () => {
      const store = landing.useLandingDraftStore.getState();
      const row = store.drafts.find((draft) => draft.id === DRAFT);
      if (row === undefined) throw new Error("no draft to send");
      expect(
        store.consumeDraftForHandoff(
          row,
          () => true,
          { draftId: DRAFT, current: () => true, consume: () => true },
          { consumed: false },
        ),
      ).toBe("consumed");
    },
  };
}

/** Lets `ms` pass for the window and main. */
async function pass(m: Main, ms: number): Promise<void> {
  let steps = ms / 10;
  await until(m, () => steps-- <= 0);
}

/** `reached` holds before `ms` are over. */
async function within(
  m: Main,
  ms: number,
  reached: () => boolean,
): Promise<void> {
  let steps = ms / 10;
  await until(m, () => reached() || steps-- <= 0);
  expect(reached()).toBe(true);
}

/** Main puts the message into the window's Start page. */
async function giveMessageBack(m: Main, w: Window): Promise<void> {
  await expect(
    during(m, giveBack(m, w.windowId, composerDoc(FIRST))),
  ).resolves.toBe(true);
}

/** Deletes the returned draft, as its row in Drafts does. */
async function deleteReturned(o: {
  readonly m: Main;
  readonly landing: typeof import("@/stores/home/landing-draft-store");
}): Promise<void> {
  o.landing.useLandingDraftStore.getState().deleteDraft(DRAFT);
  await during(o.m, o.landing.flushLandingDraftProjection());
  await o.m.ledger.disk.flush();
}

describe("a returned message that is late to the Start page", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([{ tile: "stays open" }, { tile: "is closed during the wait" }])(
    "comes back into the New bot draft above the typed text when the chat tile $tile",
    async ({ tile }) => {
      const o = await opened({}, composerDoc(TYPED));
      o.endSend();
      await pass(o.m, ROUND_MS + 1_000);
      expect(o.record()?.ended).toBe("returning");
      if (tile === "is closed during the wait") o.closeTile();

      await giveMessageBack(o.m, o.w);
      await within(o.m, ROUND_MS, o.over);

      expect(o.w.newBot()?.content).toEqual(paragraphs(FIRST, TYPED));
      expect(o.w.startPageIds()).toEqual([]);
    },
  );
});

describe("a returned message the person takes elsewhere first", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each(["main retires it", "it leaves the window"] as const)(
    "gives the New bot box the typed text alone when it is sent from the Start page and %s first",
    async (first) => {
      const o = await opened({}, composerDoc(TYPED));
      await giveMessageBack(o.m, o.w);
      o.w.beginWorkInStartPage();
      o.endSend();
      await pass(o.m, ROUND_MS + 1_000);
      expect(o.record()?.ended).toBe("returning");

      if (first === "main retires it") {
        o.deliverSentUnheard();
        await pass(o.m, ROUND_MS + 1_000);
        expect(o.record()?.ended).toBe("returning");
        expect(o.w.startPageIds()).toEqual([DRAFT]);
        o.m.ledger.deliver(o.w.windowId);
        await within(o.m, ROUND_MS, o.over);
      } else {
        o.consumeSent();
        await within(o.m, ROUND_MS, o.over);
        o.deliverSent();
        await pass(o.m, ROUND_MS + 1_000);
      }

      expect(o.newBotEverHeld(FIRST)).toBe(false);
      expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
      expect(o.w.startPageIds()).toEqual([]);
    },
  );

  it.each([
    { typed: composerDoc(TYPED), box: "the typed text alone" },
    { typed: null, box: "an empty box" },
  ])(
    "leaves the New bot box $box when the Start-page draft is deleted",
    async ({ typed }) => {
      const o = await opened({}, typed);
      await giveMessageBack(o.m, o.w);
      await deleteReturned(o);

      o.endSend();
      await within(o.m, ROUND_MS, o.over);

      expect(o.record()?.ended).toMatchObject({ mount: 1 });
      expect(o.newBotEverHeld(FIRST)).toBe(false);
      expect(o.w.newBot()?.content ?? null).toEqual(typed);
      expect(o.w.startPageIds()).toEqual([]);
    },
  );

  it("gives the New bot box the typed text alone when the draft is moved to another window", async () => {
    const o = await opened({}, composerDoc(TYPED));
    await giveMessageBack(o.m, o.w);
    o.m.ledger.openWindow("w2");
    const move = o.m.ledger.windows.moveLandingDraft("w1", "w2", DRAFT);
    await during(o.m, Promise.resolve(move?.accepted));
    await o.m.ledger.disk.flush();
    expect(o.w.startPageIds()).toEqual([]);

    o.endSend();
    await within(o.m, ROUND_MS, o.over);

    expect(o.newBotEverHeld(FIRST)).toBe(false);
    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.m.ledger.disk.getWindowSnapshots().w2.landingDrafts).toMatchObject(
      [{ id: DRAFT, content: composerDoc(FIRST) }],
    );
  });

  it("stops waiting for a draft main retired before this window saw it", async () => {
    const o = await opened({}, composerDoc(TYPED));
    o.m.ledger.hold(o.w.windowId);
    await giveMessageBack(o.m, o.w);
    o.deliverSent();

    o.endSend();
    await within(o.m, ROUND_MS + 10, o.over);

    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.w.startPageIds()).toEqual([]);
  });

  describe.each([
    "its task was never confirmed",
    "its task was deleted",
  ] as const)("when the message goes to the Start page because %s", (why) => {
    it.each([
      { typed: composerDoc(TYPED), left: [TYPED_DRAFT] },
      { typed: null, left: [] },
    ])(
      "keeps the typed text in one Start-page draft of its own once the message's draft is deleted: $left",
      async ({ typed, left }) => {
        const o = await opened(
          { epicConfirmed: why !== "its task was never confirmed" },
          typed,
        );
        const noteLoss = (): void => {
          if (why === "its task was deleted")
            o.openings.noteOpeningLeavesTask(SEND, "task-deleted");
        };
        noteLoss();
        await giveMessageBack(o.m, o.w);
        await deleteReturned(o);

        o.endSend();
        await within(o.m, ROUND_MS, () => o.record() === null);
        // The same ending a second time.
        o.recordOpening();
        noteLoss();
        o.ending.endOpeningSend(CHAT_ID, o.send);
        await within(o.m, ROUND_MS, () => o.record() === null);

        expect(o.w.startPageIds()).toEqual(left);
        if (typed !== null)
          expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
            content: typed,
            closed: true,
          });
        expect(o.w.newBot()).toBeUndefined();
      },
    );
  });
});

describe("a returned message that came back in another window", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  /**
   * The task has no tab left in this window, and main gave the message to
   * the Start page of another one.
   */
  async function sentBackElsewhere(overrides: Partial<PendingSandboxSend>) {
    const o = await opened(overrides, composerDoc(TYPED));
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    await openWindow(o.m, "w2");
    await expect(
      during(o.m, giveBack(o.m, "w2", composerDoc(FIRST))),
    ).resolves.toBe(true);
    expect(
      useEpicCanvasStore.getState().discardTabState("tab-1"),
    ).not.toBeNull();
    o.endSend();
    return o;
  }

  it("puts the typed text in the task's New bot draft within one round of looking", async () => {
    const o = await sentBackElsewhere({});

    await within(o.m, ROUND_MS, () => o.record() === null);

    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.w.startPageIds()).toEqual([]);
  });

  it("puts the typed text in a Start-page draft of its own within one round of looking when its task was never confirmed", async () => {
    const o = await sentBackElsewhere({ epicConfirmed: false });

    await within(o.m, ROUND_MS, () => o.record() === null);

    expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
    expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
      content: composerDoc(TYPED),
      closed: true,
    });
    expect(o.w.newBot()).toBeUndefined();
  });
});

describe("a wait for a returned message that its account ends", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each(["before", "after"] as const)(
    "writes nothing for local app state cleared %s the held send is gone",
    async (order) => {
      const o = await opened({}, composerDoc(TYPED));
      if (order === "after") {
        o.endSend();
        await pass(o.m, 1_000);
        expect(o.record()?.ended).toBe("returning");
      }

      await during(o.m, o.m.main.service.clear({ requestId: "clear" }));
      // At once, not at the end of a wait or of the send.
      expect(o.record()).toBeNull();
      if (order === "before") o.endSend();
      // Main binds the window's Start page anew for the cleared state.
      const preferences = await import("@/lib/persist/preference-storage");
      await during(
        o.m,
        vi.waitFor(() =>
          expect(preferences.desktopWriteAdmission()).not.toBeNull(),
        ),
      );
      const admission = preferences.desktopWriteAdmission();
      if (admission === null) throw new Error("no write admission");
      await expect(
        during(
          o.m,
          o.m.ledger.windows.bindLandingAccount(
            o.w.windowId,
            USER,
            admission.admissionId,
          ),
        ),
      ).resolves.toBe(true);
      await giveMessageBack(o.m, o.w);
      await pass(o.m, 2 * ROUND_MS);

      expect(o.w.newBot()).toBeUndefined();
      expect(o.w.startPageDrafts()).toMatchObject([
        { id: DRAFT, content: composerDoc(FIRST) },
      ]);
      expect(o.w.startPageIds()).toEqual([DRAFT]);
    },
  );

  /**
   * Counts how often the next window asks to take the returned draft. A caller
   * that asks without pause never yields, so it is stopped after a few.
   */
  function countTakes(): { count: number } {
    const takes = { count: 0 };
    vi.doMock("@/lib/sandboxes/take-returned-draft", async (importOriginal) => {
      const actual =
        await importOriginal<
          typeof import("@/lib/sandboxes/take-returned-draft")
        >();
      return {
        ...actual,
        takeReturnedDraft: (
          message: Parameters<typeof actual.takeReturnedDraft>[0],
        ) => {
          takes.count += 1;
          if (takes.count > 20) throw new Error("asked over and over");
          return actual.takeReturnedDraft(message);
        },
      };
    });
    onCleanUp(() => {
      vi.doUnmock("@/lib/sandboxes/take-returned-draft");
    });
    return takes;
  }

  it("stops asking for the draft once another account is signed in", async () => {
    const takes = countTakes();
    const o = await opened({}, composerDoc(TYPED));
    o.endSend();
    await pass(o.m, 1_000);

    o.w.signInAs("user-b");
    await pass(o.m, 3 * ROUND_MS);

    expect(takes.count).toBe(1);
    expect(o.record()).toBeNull();
    expect(o.w.newBot()).toBeUndefined();
    expect(o.w.startPageIds()).toEqual([]);
  });
});

describe("typed text whose own Start-page draft main refuses", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  /** The start ended, and main refused the typed text's draft once. */
  async function refusedInstall(
    overrides: Partial<PendingSandboxSend>,
    newBot: JsonContent | null,
  ) {
    const o = await opened(overrides, composerDoc(TYPED));
    if (newBot !== null) o.w.typeInNewBot(newBot);
    await giveMessageBack(o.m, o.w);
    await deleteReturned(o);
    const tries = o.countTypedInstalls();
    const readLedger = o.loseLedger();
    o.endSend();
    await pass(o.m, 3 * ROUND_MS);

    expect(o.record()).toMatchObject({
      ended: "returning",
      typed: composerDoc(TYPED),
    });
    // Nothing was announced, so nothing was tried again.
    expect(tries.count).toBe(1);
    expect(o.w.startPageIds()).toEqual([]);
    return { o, tries, readLedger };
  }

  it.each([
    {
      why: "its task was never confirmed",
      overrides: { epicConfirmed: false },
      newBot: null,
      ended: null,
    },
    {
      why: "the New bot box holds other text",
      overrides: {},
      newBot: composerDoc("mine"),
      ended: { ended: { mount: 1 } },
    },
  ])(
    "keeps it until main reads its ledger again: $why",
    async ({ overrides, newBot, ended }) => {
      const { o, tries, readLedger } = await refusedInstall(overrides, newBot);

      readLedger();
      await within(o.m, ROUND_MS, o.over);

      if (ended === null) expect(o.record()).toBeNull();
      else expect(o.record()).toMatchObject(ended);
      expect(tries.count).toBe(2);
      expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
      expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
        content: composerDoc(TYPED),
        closed: true,
      });
      expect(o.w.newBot()?.content ?? null).toEqual(newBot);
    },
  );

  it.each(["another account signs in", "the openings are cleared"] as const)(
    "writes nothing once %s during the wait",
    async (end) => {
      const { o, tries, readLedger } = await refusedInstall(
        { epicConfirmed: false },
        null,
      );

      if (end === "another account signs in") o.w.signInAs("user-b");
      else o.openings.clearOpeningSends();
      expect(o.record()).toBeNull();
      readLedger();
      await pass(o.m, 2 * ROUND_MS);

      expect(tries.count).toBe(1);
      expect(o.w.startPageIds()).toEqual([]);
    },
  );
});
