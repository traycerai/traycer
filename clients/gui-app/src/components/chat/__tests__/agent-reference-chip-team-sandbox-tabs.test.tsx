/**
 * Team sandbox agent reference chip clicks involving populated panes,
 * forfeited tiles, and chats open in another header tab.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  PUBLIC_A,
  addressOf,
  answerWithPublicId,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  clickWithAndHold,
  holdReCheck,
  listedReady,
  mocks,
  mountTileSurface,
  navigation,
  reCheckSignal,
  renderMarkdown,
  serveChat,
  servingChatSubscribe,
  hostIs,
  toastError,
} from "./agent-reference-chip-harness";
import { type MountedLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { type ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  openEpicListing,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  installChatOpenExpectation,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  /**
   * The task's tab, active, with one other chat's tile in its pane, under the
   * default placement settings and the app's own tile navigation. With
   * `chatOpenInAnotherTab` the task has a second header tab, opened first and
   * so not the active one, that holds the chat the chip names, opened there
   * with no expectation.
   */
  let otherTabSurface: MountedLiveSurface | null = null;

  /** `held` is filed at the address over the other tab's tile, which shows the owner it names. */
  function fileOverOtherTab(
    held: ChatOpenExpectation,
    askedText: string,
  ): ChatOpenExpectationEntry {
    otherTabSurface?.unmount();
    otherTabSurface = mountTileSurface(
      "instance-in-the-other-tab",
      held.ownerUserId,
      undefined,
    );
    installChatOpenExpectation(addressOf(CHAT_A_ID), held, askedText);
    const entry = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (entry === null) throw new Error("the expectation was not filed");
    return entry;
  }

  function seedPopulatedPane(chatOpenInAnotherTab: boolean): void {
    const previous = useSettingsStore.getState().tilePlacement;
    useSettingsStore.setState({
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    });
    onTestFinished(() => {
      useSettingsStore.setState({ tilePlacement: previous });
    });
    navigation.mode = "real";
    const store = useEpicCanvasStore.getState();
    if (chatOpenInAnotherTab) {
      store.openEpicTabWithId("tab-elsewhere", OPEN_TASK_ID, "Task");
      store.openTileInTab(
        "tab-elsewhere",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "instance-in-the-other-tab",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("instance-in-the-other-tab", OWNER_KEY, undefined);
    }
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    store.openTileInTab(
      "tab-open",
      makeOpenableNodeRef({
        id: CHAT_B_ID,
        instanceId: "instance-already-in-the-pane",
        type: "chat",
        name: "Another chat",
        hostId: HOST_ID,
      }),
    );
  }

  describe("an open through the app's own tile navigation into a pane that already holds a tile", () => {
    it("focuses the chat's tile when it is opened some other way while the click waits", async () => {
      seedPopulatedPane(false);
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id: CHAT_A_ID,
            instanceId: "instance-opened-meanwhile",
            type: "chat",
            name: "Fix the build",
            hostId: HOST_ID,
          }),
        );
        mountTileSurface("instance-opened-meanwhile", OWNER_KEY, undefined);
      });
      await held.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-opened-meanwhile",
      ]);
    });
  });

  describe("a filed open whose tile a tile tagged with another owner forfeits before the open places it", () => {
    const FOREIGN = "instance-foreign";

    /**
     * The open files B's expectation and places B's tile. A's tile arrives as
     * the navigation's first step.
     */
    async function clickedWithAArriving() {
      seedPopulatedPane(false);
      serveChat(AT_THE_LINE - 1);
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-foreign", OPEN_TASK_ID, "Task");
      store.setActiveTab("tab-open");
      const foreignTile = {
        ...makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: FOREIGN,
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
        ownerUserId: "owner-forfeiting",
      } satisfies EpicCanvasTileRef;
      mocks.openTile.mockImplementationOnce(() => {
        act(() => {
          useEpicCanvasStore
            .getState()
            .openTileInTab("tab-foreign", foreignTile);
        });
      });
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await held.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
    }

    it("retires the tile the open placed in that write saying nothing: only A's tile is open and no entry is held", async () => {
      await clickedWithAArriving();

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([FOREIGN]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("a chat whose tile is open only in another header tab of the task", () => {
    function tilesOf(tabId: string): string[] {
      return Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
    }

    /** The open is a new tile in the active tab; the other tab and the active tab are as they were. */
    function expectNewTileInTheActiveTab(): string {
      const placed = tilesOf("tab-open")
        .filter((instanceId) => instanceId !== "instance-already-in-the-pane")
        .at(0);
      expect(tilesOf("tab-open")).toHaveLength(2);
      expect(tilesOf("tab-elsewhere")).toEqual(["instance-in-the-other-tab"]);
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-open");
      if (placed === undefined) throw new Error("the open placed no tile");
      return placed;
    }

    it("is a new open there: the expectation is filed for it, as for any chat not open in the tab", async () => {
      seedPopulatedPane(true);
      serveChat(AT_THE_LINE);
      hostIs("away");
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await held.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        checked: false,
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    it("joins the expectation the other tab's tile was opened under when the old lookup's winner opens on a peer below 1.49: the entry is untouched, and the new tile is placed under it", async () => {
      seedPopulatedPane(true);
      // The chip that opened the other tab's tile filed this, and no peer
      // has checked it yet.
      const held = fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      expect(held).toMatchObject({ checked: false, askedText: PUBLIC_A });
      // What the registry reads for the address while the new tile is on the
      // route's tab: the expectation that tile's first subscribe states.
      const readAtPlacement: Array<ChatOpenExpectationEntry | null> = [];
      const stopWatching = useEpicCanvasStore.subscribe((state) => {
        const placed = Object.values(
          state.canvasByTabId["tab-open"]?.tilesByInstanceId ?? {},
        ).some((ref) => ref?.id === CHAT_A_ID);
        if (placed)
          readAtPlacement.push(readChatOpenExpectation(addressOf(CHAT_A_ID)));
      });
      onTestFinished(stopWatching);
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await click.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });

      expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      expect(readAtPlacement.length).toBeGreaterThan(0);
      for (const read of readAtPlacement) expect(read).toEqual(held);
    });

    it.each([
      ["a click", {}],
      ["a middle click", { button: 1 }],
    ])(
      "creates a second tile beside the live one under the same token for %s of the old lookup's winner, and keeps the first",
      async (_name, init) => {
        seedPopulatedPane(true);
        const held = fileOverOtherTab(
          { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
          PUBLIC_A,
        );
        serveChat(AT_THE_LINE - 1);
        hostIs("away");
        const click = await clickWithAndHold(
          listedReady(),
          CHAT_A_ID,
          AT_THE_LINE,
          init,
        );
        await click.releaseAndSettle();
        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });

        const instances = chatInstancesOnCanvas(CHAT_A_ID);
        expect(instances).toHaveLength(2);
        expect(instances).toContain("instance-in-the-other-tab");
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          modifiers: { middle: "button" in init && init.button === 1 },
        });
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("refuses the old lookup's create when an entry is filed at the empty address inside the real navigation, just before the open prepares: nothing is placed and the entry is as filed", async () => {
      seedPopulatedPane(false);
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      let interposed: ChatOpenExpectationEntry | null = null;
      navigation.beforeOpen = () => {
        installChatOpenExpectation(
          addressOf(CHAT_A_ID),
          { ownerUserId: "owner-key-2", publicId: "agt-public-2" },
          "agt-public-2",
        );
        interposed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      };
      const click = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        AT_THE_LINE - 1,
      );
      await click.releaseAndSettle();

      // One real placement attempt reached the navigation, and it placed nothing.
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(interposed).not.toBeNull();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(interposed);
    });

    it("places a second tile under the equal entry held at the address when a chip the host answered joins it", async () => {
      seedPopulatedPane(true);
      fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      if (filed === null) throw new Error("the expectation was not filed");
      markChatOpenExpectationChecked(addressOf(CHAT_A_ID), filed.token);
      const held = readChatOpenExpectation(addressOf(CHAT_A_ID));
      serveChat(AT_THE_LINE);
      hostIs("away");
      servingChatSubscribe(AT_THE_LINE, HOST_ID);
      answerWithPublicId();
      renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);
      const reCheck = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
      });
      await reCheck.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      // A real join: the entry is the one that was held, and the chip placed a
      // second tile beside the live one under it.
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      const instances = chatInstancesOnCanvas(CHAT_A_ID);
      expect(instances).toHaveLength(2);
      expect(instances).toContain("instance-in-the-other-tab");
    });

    /** The other tab's tile was opened under this expectation, which a peer has checked. */
    function holdCheckedExpectation(
      held: { readonly ownerUserId: string; readonly publicId: string },
      askedText: string,
    ): ChatOpenExpectationEntry {
      const entry = fileOverOtherTab(held, askedText);
      markChatOpenExpectationChecked(addressOf(CHAT_A_ID), entry.token);
      const checked = readChatOpenExpectation(addressOf(CHAT_A_ID));
      if (checked === null) throw new Error("the expectation was lost");
      return checked;
    }

    it("opens nothing when a different expectation is held at the address: it says it could not check before it asks the peer, and leaves that entry and the tile as they were", async () => {
      seedPopulatedPane(true);
      const held = holdCheckedExpectation(
        { ownerUserId: "owner-key-2", publicId: "agt-public-2" },
        "agt-public-2",
      );
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await click.releaseAndSettle();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(client.sessions).toHaveLength(0);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-in-the-other-tab",
      ]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
    });

    it("joins an equal expectation held at the address, though asked by another text and already checked: the entry is untouched and the chip opens", async () => {
      seedPopulatedPane(true);
      const held = holdCheckedExpectation(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        "an earlier spelling",
      );
      serveChat(AT_THE_LINE);
      hostIs("away");
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await click.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      expect(held).toMatchObject({
        checked: true,
        askedText: "an earlier spelling",
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    function listedWithConversionAtNavigation() {
      const handle = listedReady();
      const registry = getOpenEpicRegistry();
      registry.acquire(OPEN_TASK_ID, () => handle);
      onTestFinished(() => {
        registry.release(OPEN_TASK_ID, "discard", null);
      });
      navigation.beforeOpen = () => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_A_ID],
            byId: { [CHAT_A_ID]: { ...CHAT_A, pendingMove: true } },
          },
        });
      };
      return handle;
    }

    it("places no tile and takes back the expectation it filed when the chat starts converting between the click's decision and the open", async () => {
      seedPopulatedPane(false);
      serveChat(AT_THE_LINE);
      hostIs("away");
      const click = await clickAndHold(
        listedWithConversionAtNavigation(),
        CHAT_A_ID,
        AT_THE_LINE,
      );
      await click.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("leaves an equal expectation another tile holds untouched, by token, when its own open places nothing", async () => {
      seedPopulatedPane(true);
      const held = fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      expect(held).toMatchObject({ checked: false });
      serveChat(AT_THE_LINE);
      hostIs("away");
      const click = await clickAndHold(
        listedWithConversionAtNavigation(),
        CHAT_A_ID,
        AT_THE_LINE,
      );
      await click.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-in-the-other-tab",
      ]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
    });

    it("is focused as it is when the tab the open targets holds it: no expectation, nothing subscribed", async () => {
      seedPopulatedPane(false);
      useEpicCanvasStore.getState().openTileInTab(
        "tab-open",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "instance-open-in-the-tab",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("instance-open-in-the-tab", OWNER_KEY, undefined);
      const client = serveChat(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await held.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-open-in-the-tab",
      ]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(client.sessions).toHaveLength(0);
    });
  });

  it("places one tile for two chips of the chat clicked together and refuses the second as not checked", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    const handle = listedReady();
    // The first tile's body mounts as it is placed; the second chip names the
    // same address, which a second unchecked open may not take.
    navigation.afterOpen = (placement) => {
      if (placement.kind === "created") {
        mountTileSurface(placement.instanceId, OWNER_KEY, undefined);
      }
    };
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    const held = holdReCheck();
    renderMarkdown(handle, `Ask ${CHAT_A_ID} and ${PUBLIC_A} now.`);
    const chips = await screen.findAllByRole("button", {
      name: "Fix the build",
    });
    expect(chips).toHaveLength(2);
    for (const chip of chips) fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(2);
    });
    await held.releaseAndSettle();
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalled();
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
  });

  it("opens nothing and says nothing when the chip is unmounted while the re-check is out", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    const signal = reCheckSignal();

    held.view.unmount();
    expect(signal.aborted).toBe(true);
    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens on the pool without an attach attempt when the negotiated line is below 1.49", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    // The unary manifests say 1.49 for both peers; the stream handshakes say
    // what a subscribe would negotiate.
    for (const hostId of [HOST_ID, POOL_HOST_ID]) {
      recordNegotiatedHostManifest(hostId, {
        "agent.resolveReference": { major: 1, minor: 0 },
        "chat.subscribe": { major: 1, minor: AT_THE_LINE },
      });
    }
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });
});
