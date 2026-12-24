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
  answered,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  clickWithAndHold,
  holdReCheck,
  listedReady,
  mocks,
  mountServingReader,
  mountTileSurface,
  navigation,
  placedInstanceOf,
  reCheckSignal,
  renderMarkdown,
  serveChat,
  servingChatSubscribe,
  state,
  crossHostChatAtRest,
  everySessionClosed,
  everySessionOpen,
  expectEachRetainReleasedOnce,
  openedByReferenceOnThePool,
  toastError,
  trackWitnessReleases,
} from "./agent-reference-chip-harness";
import { type MountedLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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

import * as chatServingWitness from "@/lib/chats/chat-serving-witness";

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
    /** The click on the cross-host chat at rest; the other surface lets go once the tile is placed. */
    async function clickedIntoThePane(init: MouseEventInit) {
      seedPopulatedPane(false);
      const chat = await crossHostChatAtRest();
      const held = await clickWithAndHold(
        chat.handle,
        CHAT_A_ID,
        AT_THE_LINE,
        init,
      );
      await answered(chat.client, held);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
      ).toBe(OWNER_KEY);
      // The pane open mints the instance it places; the intent's own id never
      // reaches the canvas.
      const placed = chatInstancesOnCanvas(CHAT_A_ID);
      expect(placed).toHaveLength(1);
      const [instanceId] = placed;
      expect(instanceId).not.toBe(placedInstanceOf(0));
      chat.releaseOther();
      return { ...chat, instanceId };
    }

    it.each([
      ["a plain open", {}],
      ["a background open", { button: 1 }],
    ])(
      "keeps the state the click decided on for the instance the pane minted: the tile's first read names the pool, and it is released once (%s)",
      async (_case, init) => {
        const { client, releases, instanceId } = await clickedIntoThePane(init);
        expect(everySessionOpen(client)).toBe(true);

        const tile = mountServingReader(instanceId);

        expect(tile.hosts[0]).toBe(POOL_HOST_ID);
        tile.unmount();
        await waitFor(() => {
          expect(everySessionClosed(client)).toBe(true);
        });
        expectEachRetainReleasedOnce(releases);
      },
    );

    it("lets the chat's state go at once, once, when the chat's tile is opened some other way while the click waits, and the open focuses it", async () => {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE - 1);
      const releases = trackWitnessReleases();
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);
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
      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-opened-meanwhile",
      ]);
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    });
  });

  describe("a filed open whose tile a tile tagged with another owner forfeits before the open places it", () => {
    const FOREIGN = "instance-foreign";

    /**
     * The open files B's expectation and places B's tile. `arrival` runs in
     * the canvas write that places it, as a subscriber heard before the
     * entry's watcher, or as the navigation's first step.
     */
    async function clickedWithAArriving(
      arrival: "before-placement" | "at-park",
    ) {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE - 1);
      const releases = trackWitnessReleases();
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
      const bringForeign = (): void => {
        act(() => {
          useEpicCanvasStore
            .getState()
            .openTileInTab("tab-foreign", foreignTile);
        });
      };
      if (arrival === "before-placement") {
        mocks.openTile.mockImplementationOnce(bringForeign);
      } else {
        // After the open placed B's tile, as the click parks the chat's
        // state for it: the one step between the placement and the park.
        const park = chatServingWitness.parkServingRetainForTile;
        const spy = vi
          .spyOn(chatServingWitness, "parkServingRetainForTile")
          .mockImplementationOnce((instanceId, release) => {
            bringForeign();
            return park(instanceId, release);
          });
        onTestFinished(() => {
          spy.mockRestore();
        });
      }
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      return { client, releases };
    }

    it("retires the tile the open placed in that write saying nothing: only A's tile is open and no entry is held", async () => {
      await clickedWithAArriving("before-placement");

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([FOREIGN]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("lets the chat's state go at once, once, with no later canvas event, when A's arrival retires the placed tile between the placement and the park", async () => {
      const { client, releases } = await clickedWithAArriving("at-park");

      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([FOREIGN]);
      expect(toastError).not.toHaveBeenCalled();
      expectEachRetainReleasedOnce(releases);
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
      const client = serveChat(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);

      state(client, "at-rest");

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

    it("keeps the state the click decided on for the new tile when the reference opens on the pool: the tile's first read names the pool, and it is released once", async () => {
      seedPopulatedPane(true);
      const chat = await crossHostChatAtRest();
      const held = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
      await answered(chat.client, held);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      const instanceId = expectNewTileInTheActiveTab();
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
      ).toBe(OWNER_KEY);
      chat.releaseOther();
      expect(everySessionOpen(chat.client)).toBe(true);

      const tile = mountServingReader(instanceId);

      expect(tile.hosts[0]).toBe(POOL_HOST_ID);
      tile.unmount();
      await waitFor(() => {
        expect(everySessionClosed(chat.client)).toBe(true);
      });
      expectEachRetainReleasedOnce(chat.releases);
    });

    it("joins the expectation the other tab's tile was opened under when the old lookup's winner opens on a peer below 1.49: the entry is untouched, the new tile is placed under it, and the serving state is let go at once", async () => {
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
      const chat = await crossHostChatAtRest();
      const click = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
      await answered(chat.client, click);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });

      const instanceId = expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      expect(readAtPlacement.length).toBeGreaterThan(0);
      for (const read of readAtPlacement) expect(read).toEqual(held);
      // The click's own hold on the chat's state is gone: with the other
      // surface's let go, nothing keeps a session open for the new tile.
      expect(everySessionOpen(chat.client)).toBe(true);
      chat.releaseOther();
      await waitFor(() => {
        expect(everySessionClosed(chat.client)).toBe(true);
      });
      expectEachRetainReleasedOnce(chat.releases);
      const tile = mountServingReader(instanceId);
      expect(tile.hosts[0]).not.toBe(POOL_HOST_ID);
      tile.unmount();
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
        const chat = await crossHostChatAtRest();
        const click = await clickWithAndHold(
          chat.handle,
          CHAT_A_ID,
          AT_THE_LINE,
          init,
        );
        await answered(chat.client, click);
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
      const client = serveChat(AT_THE_LINE - 1);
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
      await answered(client, click);

      state(client, "live");

      // One real placement attempt reached the navigation, and it placed nothing.
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(interposed).not.toBeNull();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(interposed);
    });

    it("lets the click's retain go at once, and parks nothing for the new tile, when a chip the host answered joins the equal entry held at the address", async () => {
      seedPopulatedPane(true);
      fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      if (filed === null) throw new Error("the expectation was not filed");
      markChatOpenExpectationChecked(addressOf(CHAT_A_ID), filed.token);
      const held = readChatOpenExpectation(addressOf(CHAT_A_ID));
      const client = serveChat(AT_THE_LINE);
      const releases = trackWitnessReleases();
      // The real parking boundary: a joined tile's session dials no peer of
      // this decision, so nothing is parked for it.
      const parked: string[] = [];
      const park = chatServingWitness.parkServingRetainForTile;
      const parkSpy = vi
        .spyOn(chatServingWitness, "parkServingRetainForTile")
        .mockImplementation((instanceId, release) => {
          parked.push(instanceId);
          return park(instanceId, release);
        });
      onTestFinished(() => {
        parkSpy.mockRestore();
      });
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
      await answered(client, reCheck);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      // A real join: the entry is the one that was held, and the chip placed a
      // second tile beside the live one under it.
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      const instances = chatInstancesOnCanvas(CHAT_A_ID);
      expect(instances).toHaveLength(2);
      expect(instances).toContain("instance-in-the-other-tab");
      const created = instances.find(
        (instanceId) => instanceId !== "instance-in-the-other-tab",
      );
      if (created === undefined) throw new Error("the chip placed no tile");
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
      expect(parked).not.toContain(created);
      expect(parked).toEqual([]);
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
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, click);

      state(client, "at-rest");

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
      const client = serveChat(AT_THE_LINE);
      const releases = trackWitnessReleases();
      const click = await clickAndHold(
        listedWithConversionAtNavigation(),
        CHAT_A_ID,
        AT_THE_LINE,
      );
      await answered(client, click);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    });

    it("leaves an equal expectation another tile holds untouched, by token, when its own open places nothing", async () => {
      seedPopulatedPane(true);
      const held = fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      expect(held).toMatchObject({ checked: false });
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(
        listedWithConversionAtNavigation(),
        CHAT_A_ID,
        AT_THE_LINE,
      );
      await answered(client, click);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-in-the-other-tab",
      ]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
    });

    it("is focused as it is when the tab the open targets holds it: no expectation, no retain, nothing subscribed", async () => {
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
      const releases = trackWitnessReleases();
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
      expect(releases).toEqual([]);
    });
  });

  it("drops the canvas subscription once the tile has taken the state: its later removal releases nothing more", async () => {
    const { client, releases, canvas } = await openedByReferenceOnThePool();

    const tile = mountServingReader(placedInstanceOf(0));

    expect(canvas.unsubscribed()).toBe(1);
    const releasedByTake = [...releases];
    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    expect(releases).toEqual(releasedByTake);
    expect(canvas.unsubscribed()).toBe(1);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("places one tile for two chips of the chat clicked together, refuses the second as not checked, and hands the chat's state to that tile alone", async () => {
    const { client, handle, releaseOther, releases } =
      await crossHostChatAtRest();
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
    releaseOther();
    expect(everySessionOpen(client)).toBe(true);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);

    const only = mountServingReader(chatInstancesOnCanvas(CHAT_A_ID)[0] ?? "");
    expect(only.hosts[0]).toBe(POOL_HOST_ID);
    only.unmount();

    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("opens nothing, says nothing, and lets the chat's state go when the chip is unmounted while the click waits for the peer", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    const signal = reCheckSignal();
    await answered(client, held);
    expect(client.sessions[0]?.closed).toBe(false);

    held.view.unmount();
    expect(signal.aborted).toBe(true);
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
    state(client, "at-rest");

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens on the pool without an attach attempt when the negotiated line is below 1.49", async () => {
    const client = serveChat(AT_THE_LINE - 1);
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
    await answered(client, held);

    state(client, "at-rest");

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
