import "./chat-tile-evicted-send-stubs";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  acceptMessage,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  putInComposer,
  sendFramesOf,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

installDeliveryFixture();

describe("same-tile send ordering while the first result is unconfirmed", () => {
  it("sends only the parked press when a second draft is in the box on return", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await screen.findByText("Sends when reconnected");
    putInComposer(SECOND_TEXT);
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const [first] = sendFramesOf(stream);
    expect(textInContent(first.content)).toBe(FIRST_TEXT);
    acceptMessage(stream, first);
    await settleLegendList();
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      SECOND_TEXT,
    );
  });

  it.each(["accepted", "rejected"] as const)(
    "keeps a live second send behind the first through a %s action ack",
    async (status) => {
      await mountOnItsHost(
        ADMITTED_SAVED_CREATOR_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      const stream = streams[0];

      act(() => {
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      });
      putInComposer(FIRST_TEXT);
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await waitFor(() => {
        expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
      });

      openStream(
        stream,
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
      const first: SendFrame = sendFramesOf(stream)[0];
      expect(textInContent(first.content)).toBe(FIRST_TEXT);

      putInComposer(SECOND_TEXT);
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await waitFor(() => {
        expect(
          screen.getByText("Sends after the message above."),
        ).toBeDefined();
        expect(screen.getByTestId("composer-editor").textContent).not.toContain(
          SECOND_TEXT,
        );
      });
      expect(sendFramesOf(stream)).toHaveLength(1);

      act(() => {
        stream.callbacks.onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: "epic-evicted-send",
          chatId: "chat-1",
          clientActionId: first.clientActionId,
          action: "send",
          ...(status === "accepted"
            ? { status, reason: null, code: null }
            : {
                status,
                reason: "The chat refused the message.",
                code: "not-owner" as const,
              }),
          backgroundStopTaskIds: [],
          token: null,
        });
      });
      if (status === "rejected") {
        await waitFor(() =>
          expect(screen.getByTestId("composer-editor").textContent).toContain(
            SECOND_TEXT,
          ),
        );
        expect(screen.queryByText("Sends after the message above.")).toBeNull();
        expect(sendFramesOf(stream)).toHaveLength(1);
        return;
      }
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
      expect(textInContent(sendFramesOf(stream)[1].content)).toBe(SECOND_TEXT);
    },
  );
});
