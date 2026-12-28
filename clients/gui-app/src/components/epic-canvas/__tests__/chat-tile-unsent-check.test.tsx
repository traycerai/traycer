import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  sendFramesOf,
  streams,
} from "./chat-tile-evicted-send-support";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";

installDeliveryFixture();

it("only asks about an uncertain row and never sends it again after a receipt", async () => {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  const checks = () => stream.sent.filter((f) => f.kind === "checkSend");
  putInComposer(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const [first] = sendFramesOf(stream);
  expect(checks()).toEqual([]);
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  const snapshot = windowedSnapshotWith(
    { ...CHAT_ADDRESS, userId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId },
    { role: "owner", canAct: true },
    [],
  );
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
    stream.callbacks.onWindowedSnapshot({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        chat: { ...snapshot.snapshot.chat, hostId: HOST_ID },
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
    });
  });
  const warning = "Couldn't check whether this was sent.";
  await screen.findByText(warning);
  expect(checks()).toHaveLength(1);
  const [check] = checks();
  expect(check.target).toEqual({
    clientActionId: first.clientActionId,
    messageId: first.messageId,
  });
  act(() =>
    stream.callbacks.onSendStatus?.({
      ...check,
      kind: "sendStatus",
      status: "accepted",
    }),
  );
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
  expect(screen.queryByText(FIRST_TEXT)).toBeNull();
  expect(sendFramesOf(stream)).toEqual([first]);
});
