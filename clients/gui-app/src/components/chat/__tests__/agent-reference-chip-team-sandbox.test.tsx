/**
 * Team sandbox agent reference chip clicks decided by the serving peer's
 * `chat.subscribe` version, including pane placement and other-tab tiles.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  PUBLIC_A,
  addressOf,
  answerWithPublicId,
  chipOfChatA,
  clickAndHold,
  holdReCheck,
  listedReady,
  mocks,
  renderMarkdown,
  serveChat,
  servingChatSubscribe,
  hostIs,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";

import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  answerListWith,
  openEpicListing,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  it.each(["running", "away"] as const)(
    "opens a chip with no owner on record on its host at once, asking no witness, with that host %s",
    async (at) => {
      const client = serveChat(AT_THE_LINE);
      hostIs(at);
      const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

      fireEvent.click(await chipOfChatA());

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: CHAT_A_ID, hostId: HOST_ID },
      });
      expect(client.sessions).toHaveLength(0);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  const SERVED_FROM = [
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "away",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "running",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "away",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "running",
      opens: "unpinned",
    },
  ] as const;

  it.each(SERVED_FROM)(
    "opens the old lookup's winner $opens with the host at 1.$owner, the pool at 1.$pool, and the chat $at",
    async ({ owner, pool, at, opens }) => {
      serveChat(pool);
      hostIs(at);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, owner);
      await held.releaseAndSettle();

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
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
      act(() => {
        if (publicId === null) answerListWith(handle, []);
        else statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId }]);
      });
      await held.releaseAndSettle();

      await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected).toEqual({
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
      });
    },
  );

  it("refuses reuse if a tile arrives and the public id changes while the re-check is out", async () => {
    serveChat(AT_THE_LINE);
    hostIs("away");
    const handle = listedReady();
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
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
    await held.releaseAndSettle();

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
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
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

  it("opens a chip the host answered with the expectation when the chat is live on its host at the line", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("running");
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
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
  });

  it("files the drawn expectation from the public-id chip on a 1.48 pool", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    const held = await clickAndHold(handle, PUBLIC_A, AT_THE_LINE);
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
