import "./chat-tile-evicted-send-stubs";
import {
  act,
  screen,
  waitFor,
  within,
  fireEvent,
} from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  asSnapshotMessage,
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
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";

installDeliveryFixture();
const identity = {
  ...CHAT_ADDRESS,
  hostId: HOST_ID,
  snapshotHostId: HOST_ID,
  userId: SAVED_CREATOR_USER_ID,
};

function otherWindow() {
  const locks = installFakeWebLocks();
  const other = createLegacyChatSessionHarness(identity);
  onTestFinished(() => {
    other.handle.dispose();
    locks.releaseAll();
    locks.restore();
  });
  const open = () =>
    emitLegacySnapshot(other.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
  open();
  const content = textOnlyDraftOf(FIRST_TEXT);
  other.handle.store.getState().sendMessage({
    content: sendable(content),
    settings: PICKED_SETTINGS,
    sender: { type: "user", userId: identity.userId },
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  other.callbacks().onConnectionStatus("reconnecting", null, null, null);
  nextFakeWebLocksClient();
  return { other, open };
}

function expectTypedOrder() {
  expect(
    screen
      .getByText(FIRST_TEXT)
      .compareDocumentPosition(screen.getByText(SECOND_TEXT)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
}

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
    const sibling = windows === 2 ? otherWindow() : null;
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
      act(() => sibling.open());
    }
    await settleLegendList();
    expect(later()).toEqual([]);
    expect(screen.getByText("Sends after the message above.")).toBeTruthy();
    expectTypedOrder();
    const waiting = screen
      .getByText(SECOND_TEXT)
      .closest<HTMLElement>("[data-row-key]");
    if (!waiting) throw new Error("missing waiting message");
    for (const name of ["Edit", "Remove"])
      expect(within(waiting).getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
    const row = screen
      .getByText(FIRST_TEXT)
      .closest<HTMLElement>("[data-row-key]");
    if (!row) throw new Error("missing first row");
    if (decision === "snapshot") {
      snapshotMessages.push(asSnapshotMessage(first));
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
      expectTypedOrder();
    }
    expect(later().map((frame) => textInContent(frame.content))).toEqual([
      SECOND_TEXT,
    ]);
  },
);
