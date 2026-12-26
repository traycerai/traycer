/**
 * Agent reference chip re-checks when `chat.subscribe` is below the open
 * expectation, a prefix races with a newly listed chat, a terminal agent is
 * still converting, or a pending re-check outlives its chip.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  CHAT_C_ID,
  PREFIX,
  PUBLIC_A,
  addressOf,
  answerWithPublicId,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  holdChatTile,
  holdReCheck,
  mocks,
  reCheckSignal,
  reference,
  renderMarkdown,
  serving,
  servingChatSubscribe,
  setHostReady,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import { startTransition, useLayoutEffect } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  chatProjection,
  answerListWith,
  listedRefRow,
  openEpicListing,
  resolveCalls,
  signedInViewerId,
  streamedChatRecord,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { mountCopySurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const BELOW_EXPECTATION = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1;

describe("a click when the serving host's chat.subscribe is below the open expectation", () => {
  it("opens an ordinary tile when the chat was removed and listed again with a public id while the re-check was pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
      handle.store.getState().applyChatRecordRefDeltas(
        [
          {
            kind: "upsert",
            epicId: OPEN_TASK_ID,
            record: {
              ...streamedChatRecord(CHAT_A_ID, OWNER_KEY, "Fix the build"),
              publicId: PUBLIC_A,
            },
          },
        ],
        signedInViewerId(),
      );
    });

    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("drops the click of a listed chip, opening nothing and saying nothing, when the text comes to name another chat while its re-check is pending", async () => {
    const OTHER_CHAT_ID = "b1c2d3e4-aaaa-4bbb-8ccc-ddddeeeeffff";
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, "b1c2d3e4", BELOW_EXPECTATION);
    const other = chatProjection(OTHER_CHAT_ID, "Fix the build");
    act(() => {
      handle.store.setState({
        chats: { allIds: [other.id], byId: { [other.id]: other } },
      });
    });

    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(readChatOpenExpectation(addressOf(OTHER_CHAT_ID))).toBeNull();
  });

  it("opens unpinned for a click made that nothing changes while the re-check is pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);

    await held.releaseAndSettle();

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing, and says nothing, when a second chat sharing the typed prefix turns the chip into a tie while the re-check is pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);
    act(() => {
      const second = chatProjection(
        `${PREFIX}-9999-4888-8777-666655554444`,
        "Other",
      );
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID, second.id],
          byId: { [CHAT_A_ID]: CHAT_A, [second.id]: second },
        },
      });
    });

    expect(held.view.container.querySelector("button")).toBeNull();
    await held.releaseAndSettle();

    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });
});

describe("a click on a chip drawn by a prefix, with another chat listed since the draw", () => {
  const COMPETING = {
    listed: "whose public id shares the prefix",
    publicId: `${PREFIX}-9999-4888-8777-666655554444`,
  };
  const UNRELATED = {
    listed: "whose public id does not share the prefix",
    publicId: CHAT_C_ID,
  };

  /** Lists chat B under an owner; chat A stays the projection's row. */
  function listChatB(handle: OpenEpicStoreHandle, publicId: string): void {
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_B_ID,
        ownerUserId: OWNER_KEY,
        publicId,
        title: "Review it",
      }),
    ]);
  }

  /**
   * Draws chat A's chip by its prefix with the host not connected, then lists
   * chat B and clicks in one commit, so the click meets the chip as drawn.
   */
  async function clickOfflineAsChatBLists(
    ownerUserId: string | null,
    publicId: string,
  ): Promise<void> {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: ownerUserId }],
    });
    renderMarkdown(handle, `Ask ${PREFIX} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));
    act(() => {
      listChatB(handle, publicId);
      fireEvent.click(chip);
    });
  }

  /**
   * Chat B enters the store with no subscriber told, so the chip stays drawn
   * and its pending click is decided against a list it has not been redrawn
   * from. A notified change would redraw it as a tie and drop the click.
   */
  async function clickBelowLineAsChatBLists(publicId: string) {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);
    const withChatB = openEpicListing({ chats: [CHAT_A] });
    listChatB(withChatB, publicId);
    const state = {
      ...handle.store.getState(),
      chatRecordRefs: withChatB.store.getState().chatRecordRefs,
    };
    vi.spyOn(handle.store, "getState").mockReturnValue(state);
    await held.releaseAndSettle();
    return held.view;
  }

  it("opens nothing offline for an owned chip when the chat listed since shares the public-id prefix", async () => {
    await clickOfflineAsChatBLists(CHAT_A.userId, COMPETING.publicId);

    expect(toastError.mock.calls).toEqual([
      [
        "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
      ],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    {
      peer: "Traycer cloud",
      hostId: POOL_HOST_ID,
      notice: "Connect a computer to look up this agent.",
      action: "Connect a computer" as string | null,
    },
    {
      peer: "a computer",
      hostId: HOST_ID,
      notice: "This computer can’t look up this agent.",
      action: null,
    },
  ])(
    "says what $peer lacks when its handshake states no resolver",
    async ({ hostId, notice, action }) => {
      mocks.readiness.hostId = hostId;
      recordNegotiatedHostMethods(hostId, ["agent.resolveReference"]);
      const handle = openEpicListing({ chats: [CHAT_A] });
      renderMarkdown(handle, `Ask ${PREFIX} now.`);
      const chip = await chipOfChatA();
      act(() => {
        recordNegotiatedHostMethods(hostId, ["epic.listTasks"]);
      });
      act(() => {
        listChatB(handle, COMPETING.publicId);
        fireEvent.click(chip);
      });

      expect(toastError).toHaveBeenCalledTimes(1);
      const [message, options] = toastError.mock.calls[0];
      expect(message).toBe(notice);
      const offered = options?.action;
      expect(
        typeof offered === "object" && offered !== null && "label" in offered
          ? offered.label
          : null,
      ).toBe(action);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it("opens an owned chip offline when the chat listed since does not share the prefix", async () => {
    await clickOfflineAsChatBLists(CHAT_A.userId, UNRELATED.publicId);

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing below the open expectation when a chat sharing the public-id prefix is listed before the re-check answers", async () => {
    const view = await clickBelowLineAsChatBLists(COMPETING.publicId);

    expect(view.container.querySelector("button")).not.toBeNull();
    expect(toastError.mock.calls).toEqual([
      ["No agent you can open matches this reference."],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens unpinned below the open expectation when the chat listed before the re-check answers does not share the prefix", async () => {
    await clickBelowLineAsChatBLists(UNRELATED.publicId);

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    {
      ...COMPETING,
      opens: 0,
      notices: [["This agent could not be identified"]],
    },
    { ...UNRELATED, opens: 1, notices: [] },
  ])(
    "opens an ownerless chip $opens time(s) offline when the chat listed since is one $listed",
    async ({ publicId, opens, notices }) => {
      await clickOfflineAsChatBLists(null, publicId);

      expect(mocks.openTile).toHaveBeenCalledTimes(opens);
      expect(toastError.mock.calls).toEqual(notices);
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

describe("a chat the host is still converting from a terminal agent", () => {
  const CONVERTING = { ...CHAT_A, pendingMove: true };

  function listedRow(pendingMove: boolean) {
    return {
      ...listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
      pendingMove,
    };
  }

  /** Which store plane states the conversion: the projection's chat, or the record list's row. */
  const PLANES = [
    {
      plane: "the projection's chat",
      open: (pendingMove: boolean): OpenEpicStoreHandle =>
        openEpicListing({
          chats: [{ ...CHAT_A, pendingMove }],
        }),
      settle: (handle: OpenEpicStoreHandle): void => {
        handle.store.setState({
          chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
        });
      },
    },
    {
      plane: "the record list's row",
      open: (pendingMove: boolean): OpenEpicStoreHandle => {
        const handle = openEpicListing({ chats: [CHAT_A] });
        answerListWith(handle, [listedRow(pendingMove)]);
        return handle;
      },
      settle: (handle: OpenEpicStoreHandle): void => {
        answerListWith(handle, [listedRow(false)]);
      },
    },
  ];

  it.each(PLANES)(
    "is drawn as written, with no button and nothing asked, with the host not connected ($plane states it)",
    ({ open }) => {
      setHostReady(false);
      const handle = open(true);
      const { container } = renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(PLANES)(
    "is drawn as written, and the host is never asked, with the host connected ($plane states it)",
    ({ open }) => {
      const { container } = renderMarkdown(open(true), `Ask ${CHAT_A_ID} now.`);

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each(PLANES)(
    "draws a button again, and a fresh click opens the chat, once the conversion ends ($plane states it)",
    async ({ open, settle }) => {
      const handle = open(true);
      servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
      answerWithPublicId();
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();

      act(() => {
        settle(handle);
      });
      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
    },
  );

  it("is drawn as written when the list's row is ready but the projection's chat is converting", () => {
    const handle = openEpicListing({ chats: [CONVERTING] });
    answerListWith(handle, [listedRow(false)]);

    const { container } = renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing, and says the agent could not be identified, when the row turns converting between the draw and the click", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
      });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });

  it("draws no chip for a storage id typed in another letter case than the chat's", async () => {
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });

    renderMarkdown(handle, `Ask ${CHAT_A_ID.toUpperCase()} now.`);

    // The list draws no chip for it; the host is asked and finds nothing.
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBeGreaterThan(0);
    });
    expect(
      await screen.findByText(`Ask ${CHAT_A_ID.toUpperCase()} now.`),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fix the build" })).toBeNull();
  });

  it("opens nothing, for a chip drawn from a row with no owner, when its chat turns converting before the click", async () => {
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID],
          byId: { [CHAT_A_ID]: { ...ownerless, pendingMove: true } },
        },
      });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });

  it.each([
    [
      "another chat's storage id",
      (handle: OpenEpicStoreHandle) => {
        const other = chatProjection(
          "b1c2d3e4-aaaa-4bbb-8ccc-ddddeeeeffff",
          "Other",
        );
        handle.store.setState({
          chats: {
            allIds: [CHAT_A_ID, other.id],
            byId: {
              [CHAT_A_ID]: { ...CHAT_A, userId: null },
              [other.id]: other,
            },
          },
        });
      },
    ],
    [
      "another chat's public id",
      (handle: OpenEpicStoreHandle) => {
        handle.store.getState().applyChatRecordRefDeltas(
          [
            {
              kind: "upsert",
              epicId: OPEN_TASK_ID,
              record: {
                ...streamedChatRecord(CHAT_B_ID, OWNER_KEY, "Other"),
                publicId: "b1c2d3e4-9999-4222-8333-444455556666",
              },
            },
          ],
          signedInViewerId(),
        );
      },
    ],
  ])(
    "opens nothing, and says it could not identify the agent, for a chip drawn from a row with no owner, when %s comes to share the text before the chip is drawn again",
    async (_other, share) => {
      const ownerless = { ...CHAT_A, userId: null };
      const handle = openEpicListing({ chats: [ownerless] });
      renderMarkdown(handle, "Ask b1c2d3e4 now.");
      const chip = await chipOfChatA();

      act(() => {
        share(handle);
        fireEvent.click(chip);
      });

      expect(toastError).toHaveBeenCalledWith(
        "This agent could not be identified",
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(resolveCalls(mocks.request)).toBe(0);
    },
  );

  it("opens nothing for a chip the host answered when the task's chat turns converting while the re-check is pending", async () => {
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
    answerWithPublicId();
    const handle = openEpicListing({ chats: [] });
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });

    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
      });
    });
    await held.releaseAndSettle();

    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  describe("with chat.subscribe below the open expectation, and a ready list row", () => {
    function listedReady(): OpenEpicStoreHandle {
      const handle = openEpicListing({ chats: [CHAT_A] });
      answerListWith(handle, [listedRow(false)]);
      return handle;
    }

    it("is not checked, opening nothing, when a tile of another owner holds the address", async () => {
      holdChatTile("owner-key-other");
      const held = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        BELOW_EXPECTATION,
      );

      await held.releaseAndSettle();

      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("opens unpinned while nothing is converting", async () => {
      const held = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        BELOW_EXPECTATION,
      );

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("draws the token as text, aborts the click, and says nothing, when the projection's chat turns converting while the re-check is pending", async () => {
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
      const signal = reCheckSignal();
      act(() => {
        handle.store.setState({
          chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
        });
      });
      expect(screen.queryByRole("button")).toBeNull();
      expect(signal.aborted).toBe(true);

      await held.releaseAndSettle();

      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });
  });
});

/** Stands where the chip was, and reports as the commit that put it there lands. */
function InTheChipsPlace(props: { readonly onCommitted: () => void }) {
  const { onCommitted } = props;
  useLayoutEffect(() => {
    onCommitted();
  }, [onCommitted]);
  return null;
}

describe("a pending re-check and the chip that asked it", () => {
  const SERVING = [
    { minor: BELOW_EXPECTATION, expectation: "none" },
    { minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, expectation: "filed" },
  ] as const;

  it.each(SERVING)(
    "opens once the answer lands while the chip is still drawn (chat.subscribe 1.$minor, expectation $expectation)",
    async ({ minor, expectation }) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, minor);

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "none"
          : "filed",
      ).toBe(expectation);
    },
  );

  it.each(SERVING)(
    "cancels the request and opens nothing once the chip is unmounted (chat.subscribe 1.$minor)",
    async ({ minor }) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, minor);
      const signal = reCheckSignal();
      expect(signal.aborted).toBe(false);

      held.view.unmount();
      expect(signal.aborted).toBe(true);
      await held.releaseAndSettle();

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

  it("has aborted the click by the time a non-discrete commit that replaces the chip lands, before any passive cleanup", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );
    const signal = reCheckSignal();
    const abortedAtCommit: boolean[] = [];

    startTransition(() => {
      held.view.rerender(
        <InTheChipsPlace
          onCommitted={() => abortedAtCommit.push(signal.aborted)}
        />,
      );
    });

    // The first report is the commit's own layout pass, which no passive
    // cleanup precedes; StrictMode's replay of it comes after them.
    expect(abortedAtCommit[0]).toBe(true);
    await held.releaseAndSettle();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("says nothing for a host refusal that lands after the chip is unmounted", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );
    reference.current = "unauthorized";

    held.view.unmount();
    await held.releaseAndSettle();

    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("opens nothing, and says nothing, once the chat's row is removed while the re-check is pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );

    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
    });
    expect(screen.queryByRole("button", { name: "Fix the build" })).toBeNull();
    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });
});

/** Where the open task's list comes from, and what it says of chat A. */
interface ListedForAway {
  readonly holds: boolean;
  readonly published: boolean;
  readonly listHostId: string;
}

const OTHER_LIST_HOST = "host-list";

const NO_COPY: ListedForAway = {
  holds: true,
  published: false,
  listHostId: OTHER_LIST_HOST,
};

/** Chat A's computer is offline, and the pool states the line a tile needs. */
function ownerAway(listed: ListedForAway): OpenEpicStoreHandle {
  serving.entry = remoteEntry(HOST_ID, null);
  serving.pool = true;
  serving.discovered = true;
  serving.witness = new PoolChatServingWitness();
  serving.witness.setStreamClient(new FakeStreamClient(true), null);
  servingChatSubscribe(AT_THE_LINE, POOL_HOST_ID);
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
    ],
  }).goCold(HOST_ID);
  const handle = openEpicListing({ chats: [CHAT_A] });
  handleHostIds.set(handle, listed.listHostId);
  if (listed.holds) {
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
  }
  if (listed.published) {
    handle.store.getState().applyChatRecords(
      [
        {
          ...streamedChatRecord(CHAT_A_ID, OWNER_KEY, "Fix the build"),
          docResident: false,
          evicted: false,
          head: {
            headSha256: "a".repeat(64),
            throughRecordSeq: 3,
            publishedAt: 100,
          },
        },
      ],
      null,
    );
  }
  return handle;
}

/** Chat A's tab in the open task, reading a copy its older list does not state. */
function openCopyTabOfChatA(): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  store.openTileInTab(
    "tab-open",
    makeOpenableNodeRef({
      id: CHAT_A_ID,
      instanceId: "inst-copy",
      type: "chat",
      name: "Fix the build",
      hostId: HOST_ID,
    }),
  );
  mountCopySurface({
    epicId: OPEN_TASK_ID,
    chatId: CHAT_A_ID,
    hostId: HOST_ID,
    instanceId: "inst-copy",
    ownerTag: undefined,
    ref: makePublishedChatTileRef({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      ownerUserId: OWNER_KEY,
      ownerHostId: HOST_ID,
      hostId: HOST_ID,
      name: "Fix the build",
    }),
  });
}

async function clickChipOfChatA(handle: OpenEpicStoreHandle): Promise<void> {
  answerWithPublicId();
  renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
  fireEvent.click(await chipOfChatA());
  await waitFor(() => {
    expect(mocks.openTile).toHaveBeenCalledTimes(1);
  });
}

describe("a chip for a chat whose computer is offline", () => {
  it.each([
    { line: "not known", lookup: "asked" },
    { line: "known from an earlier connection", lookup: "asked" },
    { line: "not known", lookup: "offline" },
  ])(
    "opens a chat the list holds without a published copy on its host, its line $line and the lookup $lookup",
    async ({ line, lookup }) => {
      const handle = ownerAway(NO_COPY);
      if (line !== "not known") servingChatSubscribe(AT_THE_LINE, HOST_ID);
      if (lookup === "offline") mocks.readiness.ready = false;

      await clickChipOfChatA(handle);

      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: CHAT_A_ID, hostId: HOST_ID },
      });
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each(["timeout", "unauthorized"] as const)(
    "goes to the open tab that reads the chat's copy when the lookup cannot answer: %s",
    async (failure) => {
      const handle = ownerAway(NO_COPY);
      openCopyTabOfChatA();
      answerWithPublicId();
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      reference.current = failure;

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-copy"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      list: "holds it with a published copy",
      listed: { ...NO_COPY, published: true },
    },
    { list: "does not hold it", listed: { ...NO_COPY, holds: false } },
    {
      list: "is its own computer's",
      listed: { ...NO_COPY, listHostId: HOST_ID },
    },
  ])("reads the chat from the pool when the list $list", async ({ listed }) => {
    await clickChipOfChatA(ownerAway(listed));

    expect(
      readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
    ).toBe(OWNER_KEY);
  });
});
