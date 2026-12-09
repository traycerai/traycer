/**
 * Team sandbox agent reference chip clicks decided by the serving peer's
 * `chat.subscribe` version, including pane placement and other-tab tiles.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  CLAIM_SUFFIX,
  PREFIX,
  PUBLIC_A,
  addressOf,
  answerReference,
  answerWithPublicId,
  answered,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  holdReCheck,
  listedReady,
  mocks,
  mountServingReader,
  mountTileSurface,
  navigation,
  placeOpenedTile,
  placedInstanceOf,
  reCheckSignal,
  renderMarkdown,
  roleClaim,
  serveChat,
  serving,
  servingChatSubscribe,
  setHostReady,
  state,
  statePublicIds,
  clickedOnThePool,
  everySessionClosed,
  everySessionOpen,
  expectEachRetainReleasedOnce,
  openedByReferenceOnThePool,
  toastError,
} from "./agent-reference-chip-harness";

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";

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
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  it.each(["at-rest", "live"] as const)(
    "waits for a serving answer before opening an ownerless chip on %s",
    async (peer) => {
      const client = serveChat(AT_THE_LINE - 1);
      const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      fireEvent.click(await chipOfChatA());

      await waitFor(() => expect(client.sessions).toHaveLength(1));
      expect(mocks.openTile).not.toHaveBeenCalled();
      await act(() => {
        state(client, peer);
        return Promise.resolve();
      });
      if (peer === "at-rest") {
        expect(toastError).toHaveBeenCalledWith(
          "This reference doesn’t say whose agent to open.",
        );
        expect(mocks.openTile).not.toHaveBeenCalled();
      } else {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(toastError).not.toHaveBeenCalled();
      }
    },
  );

  it("refuses a role chip without a projection owner when the pool serves", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = { [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)] };
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${claimId} now.`,
    );
    fireEvent.click(await screen.findByRole("button", { name: "reviewer" }));
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    await act(() => {
      state(client, "at-rest");
      return Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledWith(
      "This reference doesn’t say whose agent to open.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses a direct chip whose bound host changes during its serving check", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${CHAT_A_ID} now.`,
    );
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    serving.openRefHostId = "different-chat-host";
    await act(() => {
      state(client, "live");
      return Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reads the authoritative role before computer placement, reassigned %s",
    async (reassigned) => {
      const client = serveChat(AT_THE_LINE - 1);
      const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
      mocks.freezeDrawnClaim = true;
      mocks.roleClaims.current = {
        [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)],
      };
      const handle = openEpicListing({
        chats: [
          { ...CHAT_A, userId: null },
          chatProjection(CHAT_B_ID, "Planner"),
        ],
      });
      renderMarkdown(handle, `Ask ${claimId} now.`);
      const chip = await screen.findByRole("button", { name: "reviewer" });
      fireEvent.click(chip);
      await waitFor(() => expect(client.sessions).toHaveLength(1));

      if (reassigned) {
        act(() =>
          handle.store.setState({
            agentRoles: {
              byAgentId: { [CHAT_B_ID]: [roleClaim(claimId, CHAT_B_ID)] },
            },
          }),
        );
      }
      expect(screen.getByRole("button", { name: "reviewer" })).toBe(chip);
      await act(() => {
        state(client, "live");
        return Promise.resolve();
      });

      if (reassigned) {
        expect(toastError).toHaveBeenCalledWith(
          "This reference now points to a different agent.",
        );
        expect(mocks.openTile).not.toHaveBeenCalled();
      } else {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          node: { id: CHAT_A_ID },
        });
        expect(toastError).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["live", OWNER_KEY, true],
    ["live", "replacement-owner", false],
    ["at-rest", OWNER_KEY, true],
    ["at-rest", "replacement-owner", false],
    ["at-rest", null, false],
  ] as const)(
    "keeps the click bound to its known role owner on %s when the owner becomes %s",
    async (peer, owner, opens) => {
      const client = serveChat(AT_THE_LINE - 1);
      const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
      mocks.roleClaims.current = {
        [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)],
      };
      const handle = openEpicListing({ chats: [CHAT_A] });
      const listOwner = (ownerUserId: string | null) =>
        answerListWith(
          handle,
          ownerUserId === null
            ? []
            : [
                listedRefRow({
                  chatId: CHAT_A_ID,
                  ownerUserId,
                  title: CHAT_A.title,
                  publicId: null,
                }),
              ],
        );
      listOwner(OWNER_KEY);
      renderMarkdown(handle, `Ask ${claimId} now.`);
      const chip = await screen.findByRole("button", { name: "reviewer" });
      fireEvent.click(chip);
      await waitFor(() => expect(client.sessions).toHaveLength(1));

      act(() => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_A_ID],
            byId: { [CHAT_A_ID]: { ...CHAT_A, userId: owner } },
          },
        });
        listOwner(owner);
      });
      expect(screen.getByRole("button", { name: "reviewer" })).toBe(chip);
      await act(() => {
        state(client, peer);
        return Promise.resolve();
      });

      if (opens) {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          node: { id: CHAT_A_ID },
        });
        expect(toastError).not.toHaveBeenCalledWith(
          "This agent could not be identified",
        );
      } else {
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        expect(toastError).toHaveBeenCalledWith(
          "This agent could not be identified",
        );
      }
    },
  );

  it("keeps the claimless legacy direct-open arm on a resting sandbox", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    mocks.drawLegacyAgent = true;
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${CHAT_A_ID} now.`,
    );
    fireEvent.click(await chipOfChatA());
    expect(client.sessions).toHaveLength(0);
    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID },
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses an ownerless prefix that becomes ambiguous during the serving check", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });
    renderMarkdown(handle, `Ask ${PREFIX} now.`);
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    const other = chatProjection(
      `${PREFIX}abcd-1234-4bbb-8ccc-ddddeeeeffff`,
      "Other name",
    );
    await act(() => {
      handle.store.setState({
        chats: {
          allIds: [ownerless.id, other.id],
          byId: { [ownerless.id]: ownerless, [other.id]: other },
        },
      });
      state(client, "live");
      return Promise.resolve();
    });

    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("hands an ownerless click to the address path when its row gains an owner during the wait", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    recordNegotiatedHostMethods(HOST_ID, []);
    const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));
    act(() =>
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      }),
    );

    state(client, "at-rest");

    await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
    expect(
      readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
    ).toBe(OWNER_KEY);
  });

  it("rechecks on the clicked computer when an owner arrives after its readiness drops", async () => {
    const client = serveChat(AT_THE_LINE);
    answerReference("none", {});
    const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    fireEvent.click(chip);
    await waitFor(() => expect(client.sessions).toHaveLength(1));
    expect(resolveCalls(mocks.request)).toBe(0);

    act(() => setHostReady(false));
    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      });
    });
    expect(await chipOfChatA()).toBe(chip);
    expect(resolveCalls(mocks.request)).toBe(0);
    state(client, "at-rest");

    await waitFor(() => expect(resolveCalls(mocks.request)).toBe(1));
    expect(mocks.requestWithSignal.mock.calls).toEqual([
      [
        "agent.resolveReference",
        { taskId: OPEN_TASK_ID, text: CHAT_A_ID },
        reCheckSignal(),
      ],
    ]);
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([
        ["No agent you can open matches this reference."],
      ]),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  const SERVED_FROM = [
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "at-rest",
      opens: "filed",
    },
    { owner: AT_THE_LINE, pool: AT_THE_LINE - 1, at: "live", opens: "filed" },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "at-rest",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "live",
      opens: "unpinned",
    },
  ] as const;

  it.each(SERVED_FROM)(
    "opens the old lookup's winner $opens with the host at 1.$owner, the pool at 1.$pool, and the chat $at",
    async ({ owner, pool, at, opens }) => {
      const client = serveChat(pool);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, owner);
      await answered(client, held);

      state(client, at);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "unpinned"
          : "filed",
      ).toBe(opens);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      change: "a replacement public id",
      publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9",
    },
    { change: "an unknown id", publicId: null },
    {
      change: "a case-only spelling",
      publicId: PUBLIC_A.toUpperCase(),
    },
  ])(
    "keeps the drawn expectation for $change on a pool without a public-id check",
    async ({ publicId }) => {
      const client = serveChat(AT_THE_LINE - 1);
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);

      act(() => {
        if (publicId === null) answerListWith(handle, []);
        else statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId }]);
      });
      state(client, "at-rest");

      await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected).toEqual({
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
      });
    },
  );

  it("refuses reuse if a tile arrives and the public id changes during the serving wait", async () => {
    const client = serveChat(AT_THE_LINE);
    const handle = listedReady();
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);

    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
      for (const [id, instanceId, name] of [
        [CHAT_A_ID, "held-chat", "Fix the build"],
        [CHAT_B_ID, "bystander", "Another chat"],
      ]) {
        store.openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id,
            instanceId,
            type: "chat",
            name,
            hostId: HOST_ID,
          }),
        );
      }
      statePublicIds(handle, [
        { chatId: CHAT_A_ID, publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9" },
      ]);
    });
    const before = useEpicCanvasStore.getState().canvasByTabId["tab-open"];
    state(client, "at-rest");

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      ),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().canvasByTabId["tab-open"]).toBe(
      before,
    );
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("files the drawn expectation for a host-answered chip even on a 1.48 pool", async () => {
    const client = serveChat(AT_THE_LINE - 1);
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

  it("opens a chip the host answered with the expectation when the chat is live on its host at the line", async () => {
    const client = serveChat(AT_THE_LINE - 1);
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

    state(client, "live");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
  });

  it("acts on the peer serving the chat when it acts, not on the one it waited for: a list chip whose chat goes live on its owner at the line as the wait ends opens with the expectation", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);
    // Published once the click has been told the pool serves the chat, and
    // before the click carries on with it.
    let published = false;
    const stopWatching = serving.witness?.subscribe(() => {
      if (published) return;
      published = true;
      queueMicrotask(() => {
        state(client, "live");
      });
    });

    state(client, "at-rest");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    stopWatching?.();
    expect(published).toBe(true);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("files the drawn expectation from the public-id chip on a 1.48 pool", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    const held = await clickAndHold(handle, PUBLIC_A, AT_THE_LINE);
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

  it("decides nothing while the server has not said which peer serves the chat, holding the chat's state subscribed", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

    await answered(client, held);

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(client.sessions[0]?.closed).toBe(false);

    state(client, "at-rest");
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    // The tile this open creates has not read yet: the state is kept for it.
    expect(client.sessions[0]?.closed).toBe(false);
    mountServingReader(placedInstanceOf(0)).unmount();
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
  });

  it("keeps the serving state an open was decided on for the tile it places: the tile's first read names the pool the click decided on, not the owner at the line", async () => {
    const { client, releases } = await openedByReferenceOnThePool();
    expect(everySessionOpen(client)).toBe(true);

    const tile = mountServingReader(placedInstanceOf(0));

    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("keeps the state for the tile when the chip that clicked is unmounted before the tile mounts", async () => {
    const { client, releases } = await openedByReferenceOnThePool();

    cleanup();

    expect(everySessionOpen(client)).toBe(true);
    const tile = mountServingReader(placedInstanceOf(0));
    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("keeps the state for the tile through another reader of the chat that mounts and unmounts before it", async () => {
    const { client, releases } = await openedByReferenceOnThePool();

    // A reader standing in for a tile of the same chat in another group.
    mountServingReader("instance-in-another-group").unmount();

    expect(everySessionOpen(client)).toBe(true);
    const tile = mountServingReader(placedInstanceOf(0));
    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it.each([
    [
      "the chat's tile is already open, and the navigation focuses it",
      () => {
        placeOpenedTile(
          {
            node: {
              id: CHAT_A_ID,
              instanceId: "instance-already-open",
              hostId: HOST_ID,
            },
          },
          false,
        );
        mountTileSurface("instance-already-open", OWNER_KEY, undefined);
      },
    ],
    [
      "the open goes elsewhere and places nothing",
      () => {
        navigation.mode = "nowhere";
      },
    ],
  ])(
    "lets the chat's state go at once, once, when %s",
    async (_case, beforeClick) => {
      beforeClick();

      const { client, releaseOther, releases } = await clickedOnThePool();
      releaseOther();

      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    },
  );

  it("lets the chat's state go once, and drops its canvas subscription, when the placed tile leaves the canvas before it reads", async () => {
    const { client, releases, canvas } = await openedByReferenceOnThePool();
    expect(everySessionOpen(client)).toBe(true);
    expect(canvas.subscribed()).toBe(1);
    expect(canvas.unsubscribed()).toBe(0);

    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });

    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expect(canvas.unsubscribed()).toBe(1);
    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-later", OPEN_TASK_ID, "Task");
    });
    expect(canvas.unsubscribed()).toBe(1);
    expectEachRetainReleasedOnce(releases);
  });
});
