/**
 * Agent reference chip resolution for role claims, ties, offline/disconnected
 * hosts, dynamic list changes, tooltips, signed-in viewer switches, and
 * recreated chats.
 */
import {
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  CHAT_C_ID,
  CLAIM_SUFFIX,
  PUBLIC_A,
  addressOf,
  answerReference,
  auxclick,
  chatInstancesOnCanvas,
  chipOfChatA,
  getQueryClient,
  holdChatTile,
  holdReCheck,
  mocks,
  reCheckSignal,
  reference,
  renderMarkdown,
  roleClaim,
  setHostReady,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  askedParams,
  askedTexts,
  chatProjection,
  answerListWith,
  artifactProjection,
  listedRefRow,
  openEpicListing,
  referencedAgent,
  resolveCalls,
  signedInViewerId,
  streamedChatRecord,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  BOT_ID,
  holdThreads,
  threadSummary,
} from "@/components/chat/__tests__/thread-reference-chip-support";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { useAuthStore } from "@/stores/auth/auth-store";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const NOTHING_ID = "9f9f9f9f-8888-4777-8666-555544443333";

/** The task ids each `epic.getTaskContexts` request asked about. */
function askedTaskIds(request: typeof mocks.request): ReadonlyArray<string> {
  return request.mock.calls
    .filter(([method]) => method === "epic.getTaskContexts")
    .flatMap(([, params]) => {
      const { taskIds } = params as { readonly taskIds: readonly string[] };
      return taskIds;
    });
}

function onlyChip(container: HTMLElement): HTMLElement {
  const chip = container.querySelector("button");
  if (chip === null) throw new Error("the text drew no chip");
  return chip;
}

describe("a role claim chip", () => {
  const ROLE_CLAIM_ID = `7c1d2e3f${CLAIM_SUFFIX}`;
  const cases = [
    {
      name: "a role claim",
      prefix: "7c1d2e3f",
      openedId: CHAT_B_ID,
      install: (): OpenEpicStoreHandle => {
        mocks.roleClaims.current = {
          [CHAT_B_ID]: [roleClaim(ROLE_CLAIM_ID, CHAT_B_ID)],
        };
        return openEpicListing({
          chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
        });
      },
    },
  ];

  it.each(cases)(
    "is drawn and opened with no agent.resolveReference request when $name is all its prefix names",
    ({ prefix, openedId, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      const chip = container.querySelector("button");
      if (chip === null) throw new Error("the prefix drew no chip");
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: openedId },
        target: { epicId: OPEN_TASK_ID },
      });
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "says no agent is assigned when $name is removed between the draw and the click",
    ({ prefix, install }) => {
      const handle = install();
      const { container } = renderMarkdown(handle, `Ask ${prefix} now.`);
      const chip = onlyChip(container);

      act(() => {
        handle.store.setState({ agentRoles: { byAgentId: {} } });
        fireEvent.click(chip);
      });

      expect(toastError.mock.calls).toEqual([
        ["No agent is assigned to this role."],
      ]);
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "opens $name's chip with an explicit gesture",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      fireEvent.click(onlyChip(container));

      // A chip is a button: there is no double-click on it to promote a
      // preview, so `single` would leave the tile evictable by the next one.
      expect(mocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({ gesture: "explicit", dedupe: true }),
        "user",
      );
    },
  );

  it.each(cases)(
    "opens a middle-click on $name's chip in the background, which only auxclick carries",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      auxclick(onlyChip(container), 1);

      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        modifiers: { middle: true },
      });
    },
  );

  it.each(cases)(
    "leaves a right-click on $name's chip to the context menu",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      auxclick(onlyChip(container), 2);

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "is plain text once a distinct listed chat's public id begins with the same 8 characters as $name's",
    ({ prefix, install }) => {
      const handle = install();
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, CHAT_C_ID],
          byId: {
            ...state.chats.byId,
            [CHAT_C_ID]: chatProjection(CHAT_C_ID, "Other chat"),
          },
        },
      }));
      const { container } = renderMarkdown(handle, `Ask ${prefix} now.`);
      expect(container.querySelector("button")).not.toBeNull();

      act(() => {
        statePublicIds(handle, [
          {
            chatId: CHAT_C_ID,
            publicId: `${prefix}-9999-4888-8777-666655554444`,
          },
        ]);
      });

      expect(container.querySelector("button")).toBeNull();
      expect(container.textContent).toBe(`Ask ${prefix} now.`);
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

describe("a tie between a listed chat and a role claim", () => {
  it("is plain text and never asks agent.resolveReference, even for a complete id", async () => {
    const claimedId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(claimedId, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
    });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: claimedId }]);
    const { container } = renderMarkdown(
      handle,
      `Tie ${claimedId} and ${NOTHING_ID}.`,
    );

    // The id that names nothing is asked of the host, so the tie's silence is
    // not a host that never answers.
    await waitFor(() => {
      expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
    });
    expect(container.textContent).toBe(`Tie ${claimedId} and ${NOTHING_ID}.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
    expect(askedTaskIds(mocks.request)).not.toContain(claimedId);
  });

  it("draws the id as written even when a held bot thread has it", () => {
    const claimedId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(claimedId, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
    });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: claimedId }]);
    holdThreads(getQueryClient(), [threadSummary(claimedId, "A held thread")], {
      botId: BOT_ID,
      hostId: HOST_ID,
    });
    const { container } = renderMarkdown(handle, `Tie ${claimedId} now.`);

    // The tie's token never reaches the thread, task or agent lookups, so
    // there is no completion to await: the draw itself is the whole answer.
    expect(container.textContent).toBe(`Tie ${claimedId} now.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("a role claim on a storage id the list holds under one owner", () => {
  /** Begins both the claim's id and the listed row's public id. */
  const SHARED_PREFIX = PUBLIC_A.slice(0, 8);

  /** The list holds chat A under `OWNER_KEY`; the projection's chat A is `owner`'s. */
  function claimedWithProjectionOwner(
    owner: string | null,
  ): OpenEpicStoreHandle {
    mocks.roleClaims.current = {
      [CHAT_A_ID]: [roleClaim(`${SHARED_PREFIX}${CLAIM_SUFFIX}`, CHAT_A_ID)],
    };
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: owner }],
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  it.each([
    ["another owner", "owner-key-2"],
    ["no owner", null],
  ])(
    "is plain text, and nothing is asked of it, when the projection's chat under that id records %s",
    async (_case, owner) => {
      const text = `Tie ${SHARED_PREFIX} and ${NOTHING_ID}.`;
      const { container } = renderMarkdown(
        claimedWithProjectionOwner(owner),
        text,
      );

      // The id that names nothing is asked of the host, so the tie's silence
      // is not a host that never answers.
      await waitFor(() => {
        expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
      });
      expect(container.textContent).toBe(text);
      expect(screen.queryByRole("button")).toBeNull();
      expect(askedTaskIds(mocks.request)).not.toContain(SHARED_PREFIX);
    },
  );

  it("is the listed chat's one chip when the projection's chat records the same owner", async () => {
    renderMarkdown(
      claimedWithProjectionOwner(OWNER_KEY),
      `Ask ${SHARED_PREFIX} now.`,
    );

    const chip = await chipOfChatA();

    expect(chip.getAttribute("data-agent-reference")).toBe(CHAT_A_ID);
    expect(chip.getAttribute("data-role-claim-reference")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("two owners' chats under one storage id", () => {
  const SECOND_OWNER = "owner-key-2";

  function listedUnderTwoOwners(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: SECOND_OWNER,
        publicId: "second-public-id",
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  it.each([
    ["the host is connected", (): void => undefined],
    [
      "the host is not connected",
      (): void => {
        setHostReady(false);
      },
    ],
  ] as const)(
    "draws the storage id as plain text, so there is no click that opens either, when %s",
    (_name, setUp) => {
      act(() => {
        setUp();
      });
      const { container } = renderMarkdown(
        listedUnderTwoOwners(),
        `Ask ${CHAT_A_ID} now.`,
      );

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

describe.each([
  ["the host is not connected", () => setHostReady(false)],
  [
    "the host has no agent.resolveReference",
    () => recordNegotiatedHostMethods(HOST_ID, []),
  ],
] as const)("a click when %s", (_name, goOffline) => {
  function clickOffline(chip: HTMLElement): void {
    act(() => goOffline());
    fireEvent.click(chip);
  }

  it("opens a chat that is the old lookup's winner, with no expectation and no request", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens an ordinary tile for a chat drawn only by its listed public id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens an ordinary tile for a listed chat the old lookup does not single out, because a role claim of that chat also matches", async () => {
    const prefix = CHAT_A_ID.slice(0, 8);
    mocks.roleClaims.current = {
      [CHAT_A_ID]: [roleClaim(`${prefix}${CLAIM_SUFFIX}`, CHAT_A_ID)],
    };
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${prefix} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

// A host without the method draws no such chip: `task-reference-chip.test.tsx`.
describe("a chip the host answered, once the host is not connected", () => {
  it("is drawn as the text as written, so nothing opens and nothing more is asked", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);

    act(() => {
      setHostReady(false);
    });
    // The answer is kept only while the lookup can run: the chip is gone.
    expect(chip.isConnected).toBe(false);
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.click(chip);

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(askedAtDraw);
  });
});

describe("a re-check that cannot answer", () => {
  it.each([
    ["a timeout", "timeout"],
    ["a refusal", "unauthorized"],
  ] as const)(
    "opens an ordinary tile and asks no second time after %s",
    async (_name, failure) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      reference.current = failure;

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(resolveCalls(mocks.request)).toBe(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );
});

describe("a click reads the listed chat as it stands then", () => {
  it("opens a chat with no owner on record directly: no request and no expectation", async () => {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: null }],
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    fireEvent.click(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID },
      target: { epicId: OPEN_TASK_ID },
    });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("checks a pending chat whose owner landed since the chip was drawn, then opens it by address", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: null }],
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    // The click lands before the chip is drawn again from the owned row.
    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      });
      fireEvent.click(chip);
    });

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(askedParams(mocks.request)).toEqual([
      { taskId: OPEN_TASK_ID, text: CHAT_A_ID },
    ]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
    });
  });

  it("opens nothing, and says the agent could not be identified, for a row removed after the chip was drawn", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });
});

describe("a click reads the list's rows as they stand then", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  it.each([
    {
      asked: "its storage id, which still names it",
      text: CHAT_A_ID,
      goes: false,
      says: [["No agent you can open matches this reference."]],
    },
    // The text names nothing any more, so the chip and its pending click go.
    {
      asked: "that public id, so the chip goes",
      text: PUBLIC_A,
      goes: true,
      says: [],
    },
  ])(
    "opens nothing once the list no longer states the public id the chip was drawn with, for a chip asked by $asked",
    async ({ text, goes, says }) => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: null,
        }),
        {},
      );
      const handle = listedByPublicId();
      const answered = holdReCheck();
      renderMarkdown(handle, `Ask ${text} now.`);
      const chip = await chipOfChatA();

      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(1);
      });
      const signal = reCheckSignal();

      act(() => {
        answerListWith(handle, [
          listedRefRow({
            chatId: CHAT_A_ID,
            ownerUserId: OWNER_KEY,
            publicId: null,
            title: "Fix the build",
          }),
        ]);
      });
      expect(signal.aborted).toBe(goes);
      await answered.releaseAndSettle();

      expect(toastError.mock.calls).toEqual(says);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

  it("uses the updated list when the public ID is removed before clicking the still-drawn storage-ID chip", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: null,
      }),
      {},
    );
    const handle = listedByPublicId();
    const answered = holdReCheck();
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      answerListWith(handle, [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
          title: "Fix the build",
        }),
      ]);
      fireEvent.click(chip);
    });

    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(1);
    });
    expect(reCheckSignal().aborted).toBe(false);
    await answered.releaseAndSettle();
    expect(toastError.mock.calls).toEqual([
      ["No agent you can open matches this reference."],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("does not open a chip drawn from an owned row directly, or ask the host, once the chat lost its owner", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID],
          byId: { [CHAT_A_ID]: { ...CHAT_A, userId: null } },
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
});

describe("an offline click on the old lookup's winner", () => {
  it("opens nothing when an artifact of the task has the chat's id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    handle.store.setState({
      artifacts: {
        allIds: [CHAT_A_ID],
        byId: { [CHAT_A_ID]: artifactProjection(CHAT_A_ID) },
      },
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));

    fireEvent.click(chip);

    expect(toastError).toHaveBeenCalledWith(
      "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing when another owner's chat is listed under the chat's id after the chip was drawn", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));

    act(() => {
      answerListWith(handle, [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: "owner-key-2",
          publicId: null,
          title: "Fix the build",
        }),
      ]);
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("whether the host can be asked is decided before the click", () => {
  it("opens an ordinary tile when the host's support for the method is not known yet", async () => {
    resetNegotiatedManifests();
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    fireEvent.click(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  describe("when the session peer's handshake states no agent.resolveReference", () => {
    it("is not checked, opening nothing and asking nothing, for the old lookup's winner when a tile of another owner holds the address", async () => {
      holdChatTile("owner-key-other");
      renderMarkdown(
        openEpicListing({ chats: [CHAT_A] }),
        `Ask ${CHAT_A_ID} now.`,
      );
      const chip = await chipOfChatA();
      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });

      fireEvent.click(chip);

      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("a chip for a chat the task lists opens the old lookup's winner unpinned: one tile, no expectation, no notice, and nothing is asked", async () => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();

      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    });

    it("a chip for a chat the task does not list is drawn as the text as written once the handshake states no resolver: nothing to click, nothing opens, nothing is said or asked again", async () => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: PUBLIC_A,
        }),
        {},
      );
      renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);

      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });
      fireEvent.click(chip);

      expect(chip.isConnected).toBe(false);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw);
    });
  });

  describe("when the open task's link to the host is not connected, with the method's support cached", () => {
    it.each(["connecting", "reconnecting", "closed"] as const)(
      "takes the offline rule on a %s link: the old lookup's winner opens unpinned, with no request",
      async (status) => {
        const handle = openEpicListing({ chats: [CHAT_A] });
        renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
        const chip = await chipOfChatA();

        act(() => handle.store.setState({ hostTransportStatus: status }));
        fireEvent.click(chip);

        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        expect(mocks.request).not.toHaveBeenCalled();
      },
    );

    it("opens an ordinary tile for a chip drawn only by its public id, with no request", async () => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();

      act(() => handle.store.setState({ hostTransportStatus: "reconnecting" }));
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    });

    it("asks the host again once the link is back", async () => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: PUBLIC_A,
        }),
        {},
      );
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      act(() => handle.store.setState({ hostTransportStatus: "reconnecting" }));
      act(() => handle.store.setState({ hostTransportStatus: "open" }));

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(resolveCalls(mocks.request)).toBe(1);
    });
  });

  it.each([
    ["a timeout", "timeout"],
    ["a refusal", "unauthorized"],
    ["the method's own could-not-check", "unchecked"],
  ] as const)(
    "opens the listed chat as an ordinary tile once a re-check started and ended in %s",
    async (_name, failure) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      reference.current = failure;

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
      });
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(resolveCalls(mocks.request)).toBe(1);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("a listed chat's tooltip", () => {
  it("is its label only, naming neither the storage id nor the public id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);

    const chip = await chipOfChatA();
    act(() => chip.focus());

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Fix the build");
  });
});

describe("a chip after the signed-in viewer changed", () => {
  const NEXT_VIEWER = "user-next";

  function signInAs(userId: string): void {
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId, username: userId },
        profile: { userId, userName: userId, email: `${userId}@example.com` },
      });
    });
  }

  it("draws the previous viewer's chat as written, by public id and by storage id, and a late snapshot asked for that viewer does not bring it back", async () => {
    const previousViewer = signedInViewerId();
    const handle = openEpicListing({ chats: [] });
    const previousViewersRow = listedRefRow({
      chatId: CHAT_A_ID,
      ownerUserId: previousViewer,
      publicId: PUBLIC_A,
      title: "Fix the build",
    });
    // The chat as the host's list serves it: a record of the signed-in
    // viewer, which the next viewer's projection does not show.
    handle.store.getState().applyChatRecords(
      [
        {
          ...streamedChatRecord(CHAT_A_ID, previousViewer, "Fix the build"),
          docResident: false,
          evicted: false,
        },
      ],
      null,
    );
    answerListWith(handle, [previousViewersRow]);
    const issuedAt = handle.store.getState().chatRecordRefs.seq;
    const text = `Ask ${PUBLIC_A} and ${CHAT_A_ID} now.`;
    const { container } = renderMarkdown(handle, text);
    expect(
      await screen.findAllByRole("button", { name: "Fix the build" }),
    ).toHaveLength(2);

    // The next viewer's list answer is still on its way: nothing of the
    // previous viewer's rows may be matched until it lands.
    signInAs(NEXT_VIEWER);

    await waitFor(() => {
      expect(container.textContent).toBe(text);
      expect(screen.queryByRole("button")).toBeNull();
    });
    // An id the list holds no row for is the host's to answer; it names
    // nothing for the next viewer, so the text stays as written.
    await waitFor(() => {
      expect(askedTexts(mocks.request)).toEqual(
        expect.arrayContaining([PUBLIC_A, CHAT_A_ID]),
      );
    });
    const askedAtSwitch = resolveCalls(mocks.request);

    act(() => {
      handle.store
        .getState()
        .applyChatRecordRefs(
          [previousViewersRow],
          issuedAt,
          true,
          previousViewer,
        );
    });

    expect(container.textContent).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
    expect(resolveCalls(mocks.request)).toBe(askedAtSwitch);
  });
});

describe("a chat recreated under another owner while the list was in flight", () => {
  const SECOND_OWNER = "owner-key-2";

  it("is one chip for the new owner's row, not a tie with the previous owner's row the older snapshot still lists, and opens that owner's chat", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const issuedAt = handle.store.getState().chatRecordRefs.seq;

    // The list request has left; its snapshot will hold (OWNER_KEY, chat).
    handle.store.getState().applyChatRecordRefDelta(
      {
        kind: "remove",
        epicId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        reason: "deleted",
      },
      signedInViewerId(),
    );
    handle.store.getState().applyChatRecordRefDelta(
      {
        kind: "upsert",
        epicId: OPEN_TASK_ID,
        record: {
          ...streamedChatRecord(CHAT_A_ID, SECOND_OWNER, "Fix the build"),
          publicId: PUBLIC_A,
        },
      },
      signedInViewerId(),
    );
    handle.store.getState().applyChatRecordRefs(
      [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
          title: "Fix the build",
        }),
      ],
      issuedAt,
      true,
      signedInViewerId(),
    );
    handle.store.setState({ chats: { allIds: [], byId: {} } });
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: SECOND_OWNER,
        publicId: PUBLIC_A,
      }),
      {},
    );

    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    // The chip is drawn from the reconciled list, not found by host discovery.
    expect(resolveCalls(mocks.request)).toBe(0);
    fireEvent.click(chip);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: SECOND_OWNER, publicId: PUBLIC_A },
    });
  });
});
