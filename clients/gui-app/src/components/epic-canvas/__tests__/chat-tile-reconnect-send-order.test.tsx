import "./chat-tile-evicted-send-stubs";
import {
  act,
  screen,
  waitFor,
  within,
  fireEvent,
} from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  asSnapshotMessage,
  otherWindow,
  expectTypedOrder,
  rowFor,
  installDeliveryFixture,
} from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  openStream,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { drawQueueAsRows } from "./queue-rows-test-support";

installDeliveryFixture();
beforeEach(drawQueueAsRows);
it.each(
  ([1, 2] as const).flatMap((windows) =>
    (["snapshot", "Send again", "Edit", "Remove"] as const).map((decision) => ({
      windows,
      decision,
    })),
  ),
)(
  "holds a later send in $windows window(s) until $decision settles the earlier one",
  async ({ windows, decision }) => {
    const sibling = windows === 2 ? otherWindow("offline", null) : null;
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    if (!sibling) {
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    }
    const first = (sibling?.other.sent ?? stream.sent).find(
      (frame) => frame.kind === "send",
    );
    if (!first) throw new Error("missing earlier send");
    const later = () =>
      sendFramesOf(stream).filter(
        (frame) => frame.messageId !== first.messageId,
      );
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    putInComposer(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByText("Sends when reconnected")).toBeTruthy(),
    );
    if (!sibling) expectTypedOrder();
    const reopen = () =>
      openStream(
        stream,
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    reopen();
    if (sibling) {
      await settleLegendList();
      expect(later()).toEqual([]);
      expect(screen.getByText("Sends after the message above.")).toBeTruthy();
      act(() => sibling.open());
    }
    await settleLegendList();
    expect(later()).toEqual([]);
    expect(screen.getByText("Sends after the message above.")).toBeTruthy();
    expectTypedOrder();
    const waiting = rowFor(SECOND_TEXT);
    for (const name of ["Edit", "Remove"])
      expect(within(waiting).getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
    const row = rowFor(FIRST_TEXT);
    if (decision === "snapshot") {
      // The host records the live send after the second local press.
      snapshotMessages.push({
        ...asSnapshotMessage(first),
        timestamp: Date.now() + 1,
      });
      reopen();
    } else {
      fireEvent.click(within(row).getByRole("button", { name: decision }));
      if (decision === "Send again") {
        const attempts = () =>
          sendFramesOf(stream).filter(
            (frame) => frame.messageId === first.messageId,
          );
        await waitFor(() => expect(attempts()).toHaveLength(sibling ? 1 : 2));
        expect(later()).toEqual([]);
        expectTypedOrder();
        act(() =>
          stream.callbacks.onActionAck({
            ...CHAT_ADDRESS,
            kind: "actionAck",
            hasBinaryPayload: false,
            clientActionId: first.clientActionId,
            action: "send",
            status: "accepted",
            reason: null,
            code: null,
            backgroundStopTaskIds: [],
            token: null,
          }),
        );
      }
    }
    await waitFor(() => expect(later()).toHaveLength(1));
    if (decision === "snapshot" || decision === "Send again") {
      await settleLegendList();
      if (decision === "snapshot") {
        expectTypedOrder();
        snapshotMessages.push({
          ...asSnapshotMessage(later()[0]),
          timestamp: Date.now() + 2,
        });
        reopen();
        await settleLegendList();
        expectTypedOrder();
      } else {
        const queued = screen.getByTestId("queued-message-row");
        expect(within(queued).getByText(SECOND_TEXT)).toBeTruthy();
        expect(
          rowFor(FIRST_TEXT).compareDocumentPosition(queued) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    }
    expect(later().map((frame) => textInContent(frame.content))).toEqual([
      SECOND_TEXT,
    ]);
  },
);

it("does not treat a transcript row as a predecessor on a sibling lock alone", async () => {
  const { other } = otherWindow("live", null);
  const first = other.sent.find((frame) => frame.kind === "send");
  if (!first) throw new Error("missing live send");
  // Same words, different ID. Only the other window knows the live send.
  snapshotMessages.push({
    ...asSnapshotMessage(first),
    messageId: "unrelated",
    timestamp: Date.now() + 60_000,
  });
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  putInComposer(SECOND_TEXT);
  clickSend();
  await screen.findByText("Sends when reconnected");
  openStream(
    stream,
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await screen.findByText("Sends after the message above.");
  await settleLegendList();
  expect(sendFramesOf(stream)).toEqual([]);
  const top = (text: string) =>
    Number.parseFloat(rowFor(text).parentElement?.style.top ?? "");
  expect(top(SECOND_TEXT)).toBeLessThan(top(FIRST_TEXT));
});
