import "./chat-tile-evicted-send-stubs";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import * as images from "@/lib/composer/landing-image-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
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
  textOnlyDraftOf,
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

it.each([
  "warning",
  "reading bytes",
  "inline retry",
  "refused inline retry",
  "lost inline answer",
] as const)(
  "holds the next Enter behind a live message during its %s",
  async (phase) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    const enter = () =>
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
    const enterSecond = () => {
      act(() =>
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null),
      );
      enter();
    };
    putInComposer(FIRST_TEXT);
    enter();
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const original = sendFramesOf(stream)[0];
    if (phase === "warning") {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await screen.findByText("Couldn't check whether this was sent.");
      enterSecond();
    } else {
      const data = new Uint8Array([1, 2, 3, 4]);
      const bytes = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
      const read = vi
        .spyOn(images, "getImageBytes")
        .mockReturnValue(bytes.promise);
      onTestFinished(() => {
        bytes.resolve(data);
        read.mockRestore();
      });
      act(() =>
        stream.callbacks.onActionAck({
          ...CHAT_ADDRESS,
          kind: "actionAck",
          hasBinaryPayload: false,
          clientActionId: original.clientActionId,
          action: "send",
          status: "rejected",
          reason: "Missing image",
          code: "MISSING_ATTACHMENT_BYTES",
          cause: "not-on-host",
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() => expect(read).toHaveBeenCalled());
      if (phase === "reading bytes") {
        enterSecond();
        await settleLegendList();
        expect(sendFramesOf(stream)).toEqual([original]);
      }
      bytes.resolve(data);
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
      const inline = sendFramesOf(stream)[1];
      expect(inline.messageId).toBe(original.messageId);
      expect(inline.clientActionId).not.toBe(original.clientActionId);
      expect(inline.content.content?.[1]?.content?.[0]?.attrs?.b64content).toBe(
        btoa(String.fromCharCode(...data)),
      );
      if (phase !== "reading bytes") enterSecond();
    }
    await settleLegendList();
    const attempts = () =>
      sendFramesOf(stream).map((frame) => textInContent(frame.content));
    const first = phase === "warning" ? [FIRST_TEXT] : [FIRST_TEXT, FIRST_TEXT];
    expect(attempts()).toEqual(first);
    expect(screen.getByText("Sends after the message above.")).toBeTruthy();
    const last = sendFramesOf(stream)[first.length - 1];
    if (phase === "lost inline answer") {
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      await screen.findByText("Sends when reconnected");
      openStream(
        stream,
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await screen.findByText("Couldn't check whether this was sent.");
      expect(screen.getByText("Sends after the message above.")).toBeTruthy();
      expect(sendFramesOf(stream)).toEqual([original, last]);
    }
    if (phase === "refused inline retry") {
      act(() =>
        stream.callbacks.onActionAck({
          ...CHAT_ADDRESS,
          kind: "actionAck",
          hasBinaryPayload: false,
          clientActionId: last.clientActionId,
          action: "send",
          status: "rejected",
          reason: "The computer refused the inline retry.",
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() =>
        expect(screen.getByTestId("composer-editor").textContent).toBe(
          FIRST_TEXT,
        ),
      );
    } else acceptMessage(stream, last);
    await waitFor(() => expect(attempts()).toEqual([...first, SECOND_TEXT]));
    if (phase === "lost inline answer") {
      expect(
        screen.queryByText("Couldn't check whether this was sent."),
      ).toBeNull();
      expect(screen.queryByText("Sends after the message above.")).toBeNull();
    }
  },
);
