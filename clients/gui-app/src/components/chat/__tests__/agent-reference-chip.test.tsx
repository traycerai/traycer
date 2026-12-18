/**
 * An agent reference in markdown, drawn through the real path (`TextSegment`
 * -> the reference plugin -> `AgentReferenceChip`, and `LocatedAgentReferenceChip`
 * for a complete id the list does not hold) over a real open-epic store, with
 * only the host's `agent.resolveReference` answers and the tile opener
 * supplied. What a chip draws follows the G/L boundary of the resolver; what a
 * click does follows the re-check with the host.
 */
import {
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  PUBLIC_A,
  addressOf,
  answerReference,
  answerWithPublicId,
  auxclick,
  chatInstancesOnCanvas,
  chipOfChatA,
  holdChatTile,
  holdReCheck,
  mocks,
  mountTileSurface,
  navigation,
  renderMarkdown,
  servingChatSubscribe,
  setHostReady,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import { mountCopySurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type ChatOpenExpectation,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  askedParams,
  answerListWith,
  listedRefRow,
  openEpicListing,
  referencedAgent,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  installChatOpenExpectation,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { type CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

describe("a listed chat named by its public id", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  it("is a chip drawn with no request, and a click re-checks with the open task and the text as written before it opens", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    const { container } = renderMarkdown(
      listedByPublicId(),
      `Ask ${PUBLIC_A} now.`,
    );

    const chip = await chipOfChatA();
    expect(container.textContent).toBe("Ask Fix the build now.");
    expect(mocks.request).not.toHaveBeenCalled();

    fireEvent.click(chip);

    expect(mocks.openTile).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(askedParams(mocks.request)).toEqual([
      { taskId: OPEN_TASK_ID, text: PUBLIC_A },
    ]);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
      target: { epicId: OPEN_TASK_ID },
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      askedText: PUBLIC_A,
    });
  });

  it("re-checks before focusing a chat whose tile is already open, and files no expectation", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      "tab-open",
      makeOpenableNodeRef({
        id: CHAT_A_ID,
        instanceId: "inst-open",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    mountTileSurface("inst-open", OWNER_KEY, undefined);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(resolveCalls(mocks.request)).toBe(1);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });
});

/** The record of the chat the host is converting from a terminal agent. */
function convertingRecord(): CompatibleChatRecordSummary {
  return {
    chatId: CHAT_A_ID,
    ownerUserId: OWNER_KEY,
    originHostId: HOST_ID,
    title: "Fix the build",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: true,
    ownerEpoch: 0,
  };
}

const BLOCKED_WITH_CLOSE_HINT =
  "A different agent with the same ID is already open in this task. Close it to open this one.";

/** Closes `instanceId` in `tabId` as closing its tab does. */
function closeChatTab(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  act(() => {
    useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
  });
}

describe("a click with the open's tab holding a tile at the chip's address", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  function answerAsTheListedAgent(): void {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
  }

  it("is not checked when the held tile is tagged with another owner than the re-check names: nothing is focused or placed, and no expectation is filed", async () => {
    holdChatTile("owner-key-other");
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
    });
    expect(resolveCalls(mocks.request)).toBe(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("names the other agent's open tile as the reason, and the same chip opens once that tile is closed", async () => {
    holdChatTile("owner-key-other");
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();

    fireEvent.click(chip);
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(toastError.mock.calls[0]?.[0]).toBe(BLOCKED_WITH_CLOSE_HINT);
    expect(mocks.openTile).not.toHaveBeenCalled();

    closeChatTab("tab-open", "inst-held");
    toastError.mockClear();
    fireEvent.click(chip);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).not.toContain("inst-held");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says nothing for an open the canvas turned into nothing placed, discarding the expectation it filed", async () => {
    navigation.mode = "nowhere";
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("stays silent for a chat the task's open session now lists converting: the navigation refuses it before the canvas", async () => {
    navigation.mode = "real";
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    // The registry's own open session of the task lists the chat converting.
    newEmptyEpicSession(OPEN_TASK_ID, HOST_ID)
      .handle.store.getState()
      .applyChatRecords([convertingRecord()], null);
    onTestFinished(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });

    fireEvent.click(chip);

    // The open and any notice of it are one synchronous step, so the click is
    // decided once the open is seen.
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    ["tagged with the owner the re-check names", OWNER_KEY],
    ["untagged", null],
  ])(
    "focuses the held tile as it always did when it is %s: no expectation, no notice",
    async (_name, tag) => {
      holdChatTile(tag);
      answerAsTheListedAgent();
      renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("an open that states no expectation of its own, with an expectation held at the address", () => {
  const OWNER_B = "owner-key-b";
  const PUBLIC_B = "7c6b5a49-3827-4160-9f5e-4d3c2b1a0f9e";
  const PUBLIC_OTHER = "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9";
  const AGENT_A: ChatOpenExpectation = {
    ownerUserId: OWNER_KEY,
    publicId: PUBLIC_A,
  };
  const AGENT_B: ChatOpenExpectation = {
    ownerUserId: OWNER_B,
    publicId: PUBLIC_B,
  };
  /** A held expectation the click's agent (B) contradicts. */
  const CONTRADICTED = [
    { name: "another owner's", held: AGENT_A },
    {
      name: "the same owner's, for another public id",
      held: { ownerUserId: OWNER_B, publicId: PUBLIC_OTHER },
    },
  ] as const;
  /** A held expectation the click's agent (B) agrees with. */
  const AGREED = [
    { name: "the same owner and public id", held: AGENT_B },
    {
      name: "the same owner, with no public id",
      held: { ownerUserId: OWNER_B, publicId: null },
    },
    {
      name: "the same owner and public id in another letter case",
      held: { ownerUserId: OWNER_B, publicId: PUBLIC_B.toUpperCase() },
    },
  ] as const;

  /** The task's list and its record of the chat name only B under the chat's storage id. */
  function listedAsB(): OpenEpicStoreHandle {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: OWNER_B }],
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_B,
        publicId: PUBLIC_B,
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  /** `held` is filed at the chat's address and a peer has checked it. */
  function holdChecked(held: ChatOpenExpectation): ChatOpenExpectationEntry {
    installChatOpenExpectation(
      addressOf(CHAT_A_ID),
      held,
      held.publicId ?? CHAT_A_ID,
    );
    const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (filed === null) throw new Error("the expectation was not filed");
    markChatOpenExpectationChecked(addressOf(CHAT_A_ID), filed.token);
    const checked = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (checked?.checked !== true) throw new Error("the entry is not checked");
    return checked;
  }

  function tileOf(
    chatId: string,
    instanceId: string,
    owner: string | null,
  ): EpicCanvasTileRef {
    const node = makeOpenableNodeRef({
      id: chatId,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId: HOST_ID,
    });
    return owner === null ? node : { ...node, ownerUserId: owner };
  }

  /** The app's own tile navigation, under the default placement settings. */
  function openThroughTheCanvas(): void {
    const previous = useSettingsStore.getState().tilePlacement;
    useSettingsStore.setState({
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    });
    onTestFinished(() => {
      useSettingsStore.setState({ tilePlacement: previous });
    });
    navigation.mode = "real";
  }

  /** The first header tab holds A's tile of the chat; the second, the active one, is empty. */
  function seedTabOneHoldingA(): void {
    openThroughTheCanvas();
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-first", OPEN_TASK_ID, "Task");
    store.openTileInTab("tab-first", tileOf(CHAT_A_ID, "inst-a", null));
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  }

  /**
   * `held` is filed and checked over the tile `instanceId`, whose body shows
   * the owner the entry names and is on screen before the filing, which admits it.
   */
  function holdCheckedOverTile(
    instanceId: string,
    held: ChatOpenExpectation,
  ): ChatOpenExpectationEntry {
    mountTileSurface(instanceId, held.ownerUserId, undefined);
    return holdChecked(held);
  }

  /** The active header tab holds B's tile of the chat, and another chat's tile focused over it. */
  function seedBTileUnderAnotherTile(): void {
    openThroughTheCanvas();
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    store.openTileInTab("tab-open", tileOf(CHAT_A_ID, "inst-b", null));
    store.openTileInTab("tab-open", tileOf(CHAT_B_ID, "inst-other", null));
  }

  interface CanvasSnapshot {
    readonly activeTabId: string | null;
    readonly canvasByTabId: Readonly<
      Record<string, EpicCanvasState | undefined>
    >;
  }

  /** Every tab's canvas and the active tab: nothing placed, closed or focused leaves it equal. */
  function canvasNow(): CanvasSnapshot {
    const state = useEpicCanvasStore.getState();
    return {
      activeTabId: state.activeTabId,
      canvasByTabId: state.canvasByTabId,
    };
  }

  function tilesOf(tabId: string): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
  }

  /** The tile on show in the one pane `tabId` holds. */
  function activeTileOf(tabId: string): string | null {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) return null;
    const panes = collectPanes(canvas.root);
    return panes.length === 1 ? panes[0].activeTabId : null;
  }

  function expectNotChecked(
    before: CanvasSnapshot,
    held: ChatOpenExpectationEntry,
  ): void {
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      "A different agent with the same ID is already open in this task. Close it to open this one.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(canvasNow()).toEqual(before);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
  }

  describe("on the offline legacy path, clicking B's list chip in an empty second header tab", () => {
    async function clickBOffline(held: ChatOpenExpectation) {
      seedTabOneHoldingA();
      renderMarkdown(listedAsB(), `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      // Filed after the chip drew: the click reads what is held then.
      const entry = holdCheckedOverTile("inst-a", held);
      act(() => setHostReady(false));
      const before = canvasNow();
      fireEvent.click(chip);
      return { before, entry };
    }

    it.each(CONTRADICTED)(
      "opens nothing when $name expectation is held and checked: no tile, the entry and its token as they were, and the notice said once",
      async ({ held }) => {
        const { before, entry } = await clickBOffline(held);

        expectNotChecked(before, entry);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-a"]);
        expect(tilesOf("tab-open")).toEqual([]);
        expect(entry.checked).toBe(true);
      },
    );

    it.each(AGREED)(
      "still joins the expectation held at the address when it names $name: the tile is placed in the empty tab and the entry is untouched",
      async ({ held }) => {
        const { entry } = await clickBOffline(held);

        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(2);
        expect(tilesOf("tab-open")).toHaveLength(1);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
        expect(toastError).not.toHaveBeenCalled();
      },
    );
  });

  describe("on the reuse of B's tile already open in the target tab", () => {
    function answerAsB(): void {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_B,
          publicId: PUBLIC_B,
        }),
        {},
      );
    }

    async function clickB(held: ChatOpenExpectation) {
      seedBTileUnderAnotherTile();
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const entry = holdCheckedOverTile("inst-b", held);
      const before = canvasNow();
      fireEvent.click(chip);
      return { before, entry };
    }

    it.each(CONTRADICTED)(
      "does not focus it when $name expectation is held: the active tile is unchanged, the entry is untouched, and the notice is said once",
      async ({ held }) => {
        const { before, entry } = await clickB(held);

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(
            "A different agent with the same ID is already open in this task. Close it to open this one.",
          );
        });
        expectNotChecked(before, entry);
        expect(tilesOf("tab-open")).toEqual(["inst-b", "inst-other"]);
      },
    );

    it.each(AGREED)(
      "still focuses it when the expectation held names $name: nothing is placed, and the entry is untouched",
      async ({ held }) => {
        const { before, entry } = await clickB(held);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        await waitFor(() => {
          expect(activeTileOf("tab-open")).toBe("inst-b");
        });
        expect(canvasNow()).not.toEqual(before);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-b"]);
        expect(tilesOf("tab-open")).toEqual(["inst-b", "inst-other"]);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("names the other agent as the reason when the same owner's check is for another public id, and the same chip opens once that tile is closed", async () => {
      const { entry } = await clickB(CONTRADICTED[1].held);
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(toastError.mock.calls[0]?.[0]).toBe(BLOCKED_WITH_CLOSE_HINT);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
      expect(mocks.openTile).not.toHaveBeenCalled();

      closeChatTab("tab-open", "inst-b");
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      toastError.mockClear();
      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
      expect(chatInstancesOnCanvas(CHAT_A_ID)).not.toContain("inst-b");
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
        expected: AGENT_B,
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    it("refuses B's confirmed answer when the tile at the address is a mounted copy of A: nothing is focused and the tile stays A's", async () => {
      seedBTileUnderAnotherTile();
      mountCopySurface({
        epicId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        hostId: HOST_ID,
        instanceId: "inst-b",
        ownerTag: undefined,
        ref: {
          id: `published-chat:${OPEN_TASK_ID}:${OWNER_KEY}:${CHAT_A_ID}`,
          instanceId: "inst-b",
          type: "published-chat",
          name: "Fix the build",
          hostId: HOST_ID,
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          ownerHostId: HOST_ID,
        },
      });
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const before = canvasNow();

      fireEvent.click(chip);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("focuses a mounted live B when the answer and list name B, with no expectation filed", async () => {
      seedBTileUnderAnotherTile();
      mountTileSurface("inst-b", OWNER_B, undefined);
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      expect(activeTileOf("tab-open")).toBe("inst-other");

      fireEvent.click(chip);

      await waitFor(() => {
        expect(activeTileOf("tab-open")).toBe("inst-b");
      });
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-b"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("does not reuse an ordinary tile when the public id changes during the re-check", async () => {
      seedBTileUnderAnotherTile();
      answerAsB();
      const handle = listedAsB();
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      const pending = holdReCheck();
      const before = canvasNow();
      fireEvent.click(chip);

      act(() =>
        answerListWith(handle, [
          listedRefRow({
            chatId: CHAT_A_ID,
            ownerUserId: OWNER_B,
            publicId: PUBLIC_OTHER,
            title: "Fix the build",
          }),
        ]),
      );
      await pending.releaseAndSettle();

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "No agent you can open matches this reference.",
        ),
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
    });

    it("reads the held expectation when it opens, not when the click began: one filed while the re-check was in flight refuses the focus", async () => {
      seedBTileUnderAnotherTile();
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);
      const reCheck = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
      });
      // Nothing was held when the click began.
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      const entry = holdCheckedOverTile("inst-b", AGENT_A);
      const before = canvasNow();

      await reCheck.releaseAndSettle();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expectNotChecked(before, entry);
    });
  });

  describe("with a tile tagged with another owner open in another header tab of the task", () => {
    /** The active header tab is empty; the task's other tab holds A's tile, tagged with A's owner. */
    function seedForeignTileInAnotherTab(): void {
      openThroughTheCanvas();
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-second", OPEN_TASK_ID, "Task");
      store.openTileInTab("tab-second", tileOf(CHAT_A_ID, "inst-a", OWNER_KEY));
      store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    }

    function expectRefusedBesideA(before: CanvasSnapshot): void {
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-a"]);
      expect(tilesOf("tab-open")).toEqual([]);
    }

    it("opens nothing on the offline legacy path: no tile, no entry filed, nothing focused, and the notice said once", async () => {
      seedForeignTileInAnotherTab();
      renderMarkdown(listedAsB(), `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      act(() => setHostReady(false));
      const before = canvasNow();

      fireEvent.click(chip);

      expectRefusedBesideA(before);
    });

    it("opens nothing for a chip the host answered: no tile, no entry filed, nothing focused, and the notice said once", async () => {
      seedForeignTileInAnotherTab();
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_B,
          publicId: PUBLIC_B,
        }),
        {},
      );
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const before = canvasNow();

      fireEvent.click(chip);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expectRefusedBesideA(before);
    });
  });
});

describe("a click with the task's header closed and an expectation held at the address", () => {
  async function clickHolding(
    publicId: string,
  ): Promise<ChatOpenExpectationEntry> {
    answerWithPublicId();
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
    useEpicCanvasStore.getState().closeTab("tab-open");
    installChatOpenExpectation(
      addressOf(CHAT_A_ID),
      { ownerUserId: OWNER_KEY, publicId },
      publicId,
    );
    const held = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (held === null) throw new Error("the expectation was not filed");
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      "tab-open",
    );
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
    fireEvent.click(await chipOfChatA());
    return held;
  }

  it("leaves the header closed when the held expectation names another public id", async () => {
    const held = await clickHolding("agt-public-2");

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task.",
      );
    });
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      "tab-open",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
  });

  it("reveals the header when the held expectation agrees", async () => {
    await clickHolding(PUBLIC_A);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(useEpicCanvasStore.getState().openTabOrder).toContain("tab-open");
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a listed chat's chip gestures", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  beforeEach(() => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
  });

  it("opens with an explicit gesture once the re-check answers", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    // A chip is a button: there is no double-click on it to promote a preview,
    // so `single` would leave the tile evictable by the next preview.
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      gesture: "explicit",
      dedupe: true,
    });
    expect(mocks.openTile.mock.calls[0]?.[1]).toBe("user");
  });

  it("opens a middle-click in the background after the re-check, which only auxclick carries", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    auxclick(await chipOfChatA(), 1);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      modifiers: { middle: true },
    });
  });

  it("leaves a right-click to the context menu: nothing opens and nothing is asked", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    auxclick(await chipOfChatA(), 2);

    expect(resolveCalls(mocks.request)).toBe(0);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });
});
