/**
 * Agent reference chip re-checks when `chat.subscribe` is below the open
 * expectation, a prefix races with a newly listed chat, a terminal agent is
 * still converting, or a pending re-check outlives its chip.
 */
import {
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  CHAT_C_ID,
  CLAIM_SUFFIX,
  PREFIX,
  PUBLIC_A,
  renderWithChipProviders,
  addressOf,
  answerWithPublicId,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  holdChatTile,
  holdReCheck,
  messageIn,
  mocks,
  reCheckSignal,
  reference,
  renderMarkdown,
  roleClaim,
  servingChatSubscribe,
  setAgentRolesEnabled,
  setHostReady,
  toastError,
} from "./agent-reference-chip-harness";
import {
  startTransition,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
import { AgentRolesEnabledContext } from "@/hooks/runner/use-runner-feature-settings-query";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const BELOW_EXPECTATION = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1;

/**
 * Agent roles on, until the setter it hands out turns them off: a setting a
 * transition can change, which the shared mock's external store cannot be.
 * Reports from the layout pass of the commit that turned them off.
 */
function RoleSetting(props: {
  readonly onSetter: (setEnabled: (enabled: boolean) => void) => void;
  readonly onOffCommitted: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { onSetter, onOffCommitted } = props;
  const [enabled, setEnabled] = useState(true);
  useLayoutEffect(() => {
    onSetter(setEnabled);
  }, [onSetter]);
  useLayoutEffect(() => {
    if (!enabled) onOffCommitted();
  }, [enabled, onOffCommitted]);
  return (
    <AgentRolesEnabledContext value={enabled}>
      {props.children}
    </AgentRolesEnabledContext>
  );
}

describe("a click when the serving host's chat.subscribe is below the open expectation", () => {
  it("opens nothing when agent roles turned on during the re-check make the token a tie, drawn as written before the answer lands", async () => {
    // Roles off: the prefix names chat A alone. Another chat's role claim
    // shares it, which counts once roles are on.
    mocks.agentRoles.enabled = false;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(`${PREFIX}${CLAIM_SUFFIX}`, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [CHAT_A, chatProjection(CHAT_B_ID, "Review it")],
    });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);

    act(() => {
      setAgentRolesEnabled(true);
    });
    expect(held.view.container.querySelector("button")).toBeNull();
    expect(held.view.container.textContent).toContain(`Ask ${PREFIX} now.`);
    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens an ordinary tile when the chat was removed and listed again with a public id while the re-check was pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
      handle.store.getState().applyChatRecordRefDelta(
        {
          kind: "upsert",
          epicId: OPEN_TASK_ID,
          record: {
            ...streamedChatRecord(CHAT_A_ID, OWNER_KEY, "Fix the build"),
            publicId: PUBLIC_A,
          },
        },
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

  it("opens nothing when agent roles were turned off while the re-check was pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      setAgentRolesEnabled(false);
    });

    await held.releaseAndSettle();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      );
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing when the reply lands after the commit that turned agent roles off and before that commit's passive effects", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    servingChatSubscribe(BELOW_EXPECTATION, HOST_ID);
    answerWithPublicId();
    const held = holdReCheck();
    const setters: Array<(enabled: boolean) => void> = [];
    renderWithChipProviders(
      <RoleSetting
        onSetter={(setEnabled) => setters.push(setEnabled)}
        onOffCommitted={held.release}
      >
        {messageIn(handle, `Ask ${CHAT_A_ID} now.`)}
      </RoleSetting>,
    );
    fireEvent.click(await chipOfChatA());
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(1);
    });
    const turnRoles = setters.at(-1);
    if (turnRoles === undefined) throw new Error("no role setting mounted");

    // Outside `act`, which would run the commit's passive effects before any
    // continuation of the reply: React leaves them to a later task.
    const actEnvironment: unknown = Reflect.get(
      globalThis,
      "IS_REACT_ACT_ENVIRONMENT",
    );
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
    try {
      startTransition(() => {
        turnRoles(false);
      });
      await waitFor(() => {
        expect(
          toastError.mock.calls.length + mocks.openTile.mock.calls.length,
        ).toBe(1);
      });
    } finally {
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
    }

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens unpinned for a click made with agent roles off that nothing changes while the re-check is pending", async () => {
    mocks.agentRoles.enabled = false;
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);

    await held.releaseAndSettle();

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing when agent roles were turned on and off again while the re-check was pending", async () => {
    mocks.agentRoles.enabled = false;
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      setAgentRolesEnabled(true);
    });
    act(() => {
      setAgentRolesEnabled(false);
    });

    await held.releaseAndSettle();

    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    ["once", [true]],
    ["and changed back", [true, false]],
  ])(
    "opens nothing when agent roles changed %s and the chip was pressed again while the re-check was pending",
    async (_changes, settings) => {
      mocks.agentRoles.enabled = false;
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
      for (const enabled of settings) {
        act(() => {
          setAgentRolesEnabled(enabled);
        });
      }
      fireEvent.click(await chipOfChatA());
      // The second press asked nothing of its own: the first is still out.
      expect(resolveCalls(mocks.request)).toBe(1);

      await held.releaseAndSettle();

      expect(toastError.mock.calls).toEqual([
        ["No agent you can open matches this reference."],
      ]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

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
        handle.store.getState().applyChatRecordRefDelta(
          {
            kind: "upsert",
            epicId: OPEN_TASK_ID,
            record: {
              ...streamedChatRecord(CHAT_B_ID, OWNER_KEY, "Other"),
              publicId: "b1c2d3e4-9999-4222-8333-444455556666",
            },
          },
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
