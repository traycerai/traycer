import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  CHAT_ADDRESS,
  FIRST_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { startRetry, reconnect } from "./chat-tile-retry-attempt";

installDeliveryFixture();
it.each(["accepted", "changed"] as const)(
  "leaves no return to the editor when an idle retry checks as %s",
  async (status) => {
    const { stream, check } = await startRetry("uncertain");
    const next = reconnect(stream, status);
    expect(next?.requestId).toBeDefined();
    expect(next?.requestId).not.toBe(check.requestId);
    await settleLegendList();
    expect(screen.queryByText("Send again", { selector: "button" })).toBeNull();
    expect(
      textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content),
    ).not.toContain(FIRST_TEXT);
    expect(sendFramesOf(stream)).toHaveLength(2);
  },
);

it("offers only the saved row when setup fails before proof", async () => {
  const { stream, first } = await startRetry("acked");
  act(() =>
    stream.callbacks.onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: first.epicId,
      chatId: first.chatId,
      event: {
        eventId: "setup-retry",
        type: "setup.failed",
        timestamp: 5,
        clientActionId: null,
        actor: null,
        message: null,
        turnId: null,
        messageId: first.messageId,
        queueItemId: null,
        approvalId: null,
        blockId: null,
        severity: "error",
        metadata: { workspacePath: "/repo", setupExitCode: 2 },
      },
    }),
  );
  await settleLegendList();
  expect(
    screen
      .getByText("Send again", { selector: "button" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(
    textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content),
  ).not.toContain(FIRST_TEXT);
  expect(sendFramesOf(stream)).toHaveLength(2);
});

it.each(["Edit", "Delete"] as const)(
  "honors %s on a refused retry after the saved map refreshes",
  async (action) => {
    const { stream, first } = await startRetry("sending");
    act(() =>
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: first.epicId,
        chatId: first.chatId,
        clientActionId: first.clientActionId,
        action: "send",
        status: "rejected",
        code: "SEND_REFUSED",
        reason: "folder unavailable",
        backgroundStopTaskIds: [],
        token: null,
      }),
    );
    await settleLegendList();
    const refused = readUnsentMessage(first.messageId);
    expect(refused?.offerId).toBeTruthy();
    await act(async () => {
      await useUnsentMessageStore.persist.rehydrate();
    });
    expect(readUnsentMessage(first.messageId)).toBe(refused);
    fireEvent.click(screen.getByText(action, { selector: "button" }));
    await settleLegendList();
    expect(readUnsentMessage(first.messageId)).toBeNull();
    expect(
      textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content).split(
        FIRST_TEXT,
      ).length - 1,
    ).toBe(action === "Edit" ? 1 : 0);
    expect(sendFramesOf(stream)).toHaveLength(2);
  },
);
