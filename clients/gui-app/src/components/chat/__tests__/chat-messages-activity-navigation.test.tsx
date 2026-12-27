import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import { activityArrival, activityNote } from "./chat-activity-navigation-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  railEntries,
  rowOf,
  scene,
  sceneIdentity,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

describe("revealing activity inside the chat", () => {
  const arrivals = Array.from({ length: 6 }, (_, index) => activityArrival(index));

  it("opens the conversation beyond the preview for a message link", async () => {
    const view = mount(scene(null, arrivals));
    await settle();
    expect(rowOf("message-0")).toBeNull();
    view.update({
      scrollRequest: {kind: "message", messageId: "message-0", blockId: null, requestId: 1},
    });
    await settle();
    expect(rowOf("message-0")?.textContent).toContain("Incident 0");
    expect(rowOf("message-1")).toBeNull();
  });

  it("opens the answer's conversation for a quote", async () => {
    const view = mount(scene(null, [...arrivals, activityNote(6)]));
    await settle();
    expect(rowOf("message-6")).toBeNull();
    view.update({
      scrollRequest: {kind: "message", messageId: "message-6", blockId: "diagnosis", requestId: 2, glide: "conversation"},
    });
    await settle();
    expect(rowOf("message-6")?.textContent).toContain("A note for you");
    expect(rowOf("message-0")).not.toBeNull();
  });

  it("keeps original minimap entries and reveals the selected arrival", async () => {
    mount(scene(null, [...arrivals, userRow(6, "My question", 200)]));
    await settle();
    expect(railEntries()).toEqual([...arrivals.map(row => row.content), "My question"]);
    const rail = within(screen.getByTestId("chat-turn-minimap-card"));
    fireEvent.click(rail.getByText("Incident 1"));
    await settle();
    expect(rowOf("message-1")).not.toBeNull();
    expect(rowOf("message-0")).toBeNull();
  });
});
