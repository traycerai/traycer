import "./chat-tile-evicted-send-stubs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { chatViewTabKeys } from "@/stores/chats/chat-tab-persistence-key";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  asSnapshotMessage,
  installDeliveryFixture,
  rowFor,
} from "./chat-tile-reconnect-delivery-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  mountOnThePool,
  POOL_VIEWER_ACCESS,
  answerHydrate,
  openStream,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
} from "./chat-tile-evicted-send-support";

installDeliveryFixture();
afterEach(() =>
  evictActivityGroupOpenStores(chatViewTabKeys([CHAT_ARTIFACT.instanceId])),
);
beforeEach(() => {
  setCourierDetailedView(CHAT_ADDRESS.chatId, false);
  snapshotMessages.push(outsideRow(priya("earlier event", Date.now() - 1000)));
});

function liveSnapshot(index: number) {
  openStream(
    streams[index],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
}

it.each(["Edit", "Remove", "confirm"])(
  "keeps a waiting row between events through %s",
  async (action) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    await settleLegendList();
    const line = screen.getByTestId("outside-fold");
    fireEvent.click(within(line).getByRole("button"));
    await settleLegendList();
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() =>
      expect(screen.getByText("Sends when reconnected")).toBeTruthy(),
    );
    const later = outsideRow(priya("later event", Date.now() + 1000));
    snapshotMessages.push(later);
    act(() =>
      stream.callbacks.onMessageAccepted({
        ...CHAT_ADDRESS,
        kind: "messageAccepted",
        hasBinaryPayload: false,
        message: later,
      }),
    );
    await settleLegendList();
    const lines = screen.getAllByTestId("outside-fold");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(line);
    const row = rowFor(FIRST_TEXT);
    const top = (node: Element) =>
      Number.parseFloat(
        node.closest("[data-courier-row-box]")?.parentElement?.style.top ?? "",
      );
    expect(top(line)).toBeLessThan(top(row));
    expect(top(lines[1])).toBeGreaterThan(top(row));
    if (action === "confirm") {
      liveSnapshot(0);
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
      snapshotMessages.splice(1, 0, {
        ...asSnapshotMessage(sendFramesOf(stream)[0]),
        timestamp: later.timestamp - 1,
      });
    } else {
      fireEvent.click(within(row).getByRole("button", { name: action }));
      await waitFor(() =>
        expect(screen.queryByText("Sends when reconnected")).toBeNull(),
      );
    }
    liveSnapshot(0);
    await settleLegendList();
    expect(
      screen.getAllByTestId("outside-fold").map((n) => n.textContent),
    ).toEqual(
      action === "confirm"
        ? ["#eng·1 message", "#eng·1 message"]
        : ["#eng·2 messages"],
    );
    expect(
      screen
        .getAllByTestId("outside-fold")[0]
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
  },
);

it("replaces a saved activity line with the live copy of the same event once", async () => {
  await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  await settleLegendList();
  const toggle = screen.getByRole("button", { name: "#eng · 1 message" });
  fireEvent.click(toggle);
  await settleLegendList();
  expect(screen.getByText("earlier event")).toBeTruthy();
  putInComposer(FIRST_TEXT);
  clickSend();
  await answerHydrate(0);
  await waitFor(() => expect(streams).toHaveLength(2));
  snapshotMessages[0] = {
    ...outsideRow(priya("updated event", snapshotMessages[0].timestamp)),
    messageId: "earlier event",
  };
  liveSnapshot(1);
  await settleLegendList();
  expect(
    screen
      .getByRole("button", { name: "#eng · 1 message" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.queryByText("earlier event")).toBeNull();
  expect(screen.getByText("updated event")).toBeTruthy();
});
