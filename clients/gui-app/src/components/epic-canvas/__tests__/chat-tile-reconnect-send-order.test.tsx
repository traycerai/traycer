import "./chat-tile-evicted-send-stubs";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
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

function rowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-row-key]");
  if (!row) throw new Error("missing message row");
  return row;
}

function expectTypedOrder() {
  // LegendList reuses absolutely positioned cells in a different DOM order.
  const top = (text: string) =>
    Number.parseFloat(rowFor(text).parentElement?.style.top ?? "");
  expect(top(FIRST_TEXT)).toBeLessThan(top(SECOND_TEXT));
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
      if (decision === "snapshot") expectTypedOrder();
      else {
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

it.each(["reconnected", "fresh tile", "refused retry"] as const)(
  "holds Enter behind an earlier unresolved message (%s)",
  async (mode) => {
    if (mode === "fresh tile") {
      const sibling = otherWindow();
      sibling.open();
      sibling.other.handle.dispose();
      await useUnsentMessageStore.persist.rehydrate();
    }
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    if (mode !== "fresh tile") {
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      openStream(
        stream,
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    }
    await screen.findByText("Couldn't check whether this was sent.");
    const later = () =>
      sendFramesOf(stream).filter(
        (frame) => textInContent(frame.content) === SECOND_TEXT,
      );
    putInComposer(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await settleLegendList();
    expect(later()).toEqual([]);
    expect(screen.getByText("Sends after the message above.")).toBeTruthy();
    expectTypedOrder();
    const earlier = rowFor(FIRST_TEXT);
    if (mode === "refused retry") {
      fireEvent.click(
        within(earlier).getByRole("button", { name: "Send again" }),
      );
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
      act(() =>
        stream.callbacks.onActionAck({
          ...CHAT_ADDRESS,
          kind: "actionAck",
          hasBinaryPayload: false,
          clientActionId: sendFramesOf(stream)[1].clientActionId,
          action: "send",
          status: "rejected",
          reason: "The chat refused this message.",
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await settleLegendList();
      expect(later()).toEqual([]);
      expectTypedOrder();
    }
    const current = rowFor(FIRST_TEXT);
    fireEvent.click(
      within(current).getByRole("button", {
        name: mode === "refused retry" ? "Delete unsent message" : "Remove",
      }),
    );
    await waitFor(() => expect(later()).toHaveLength(1));
  },
);

it("keeps consecutive healthy sends live without waiting for the first receipt", async () => {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  for (const text of [FIRST_TEXT, SECOND_TEXT]) {
    putInComposer(text);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await settleLegendList();
  }
  expect(
    sendFramesOf(streams[0]).map((frame) => textInContent(frame.content)),
  ).toEqual([FIRST_TEXT, SECOND_TEXT]);
});
