import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import * as presence from "@/lib/notifications/notification-presence";
import * as drawn from "@/stores/chats/drawn-screen";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { publishBot } from "./chat-tile-old-history-harness";
import { answerAll } from "./chat-tile-paged-scene";
import { resetOpeningTile, sayYes } from "./chat-tile-opening-text-scene";
import {
  chat,
  cleanUpArtifactTile,
  openSection,
  visible,
} from "./chat-tile-opening-text-artifacts-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpArtifactTile);

async function coveredTail() {
  const reads = useThreadReadStore.getState();
  onTestFinished(() => {
    useThreadReadStore.setState(reads, true);
  });
  const seen = vi.fn(reads.markThreadSeen);
  useThreadReadStore.setState({ byChatId: {}, markThreadSeen: seen });
  const shown = vi.spyOn(drawn, "noteShownTranscript");
  vi.spyOn(presence, "readFocusedHostNotificationPresence").mockReturnValue({
    originHostId: CHAT_ARTIFACT.hostId,
    entity: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
  });
  const { stream, lane } = await openSection(true, true);
  publishBot({ version: 1, state: "new" }, 2);
  sayYes(stream, chat);
  await answerAll(stream, chat);
  visible();
  expect(screen.getByTestId("first-chat-cover")).toBeTruthy();
  async function release() {
    act(() => lane.flush());
    await settleLegendList();
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
  }
  return { seen, shown, release };
}

it("measures a focused bot's ordinary tail without counting a covered reply as seen", async () => {
  const { seen, shown } = await coveredTail();
  expect.soft(seen).not.toHaveBeenCalled();
  expect(shown).not.toHaveBeenCalled();
});

it("leaves the reply unread when the person switches away before Artifacts answers", async () => {
  const { release, shown } = await coveredTail();
  setEvictedTilePaneVisible(false);
  await release();
  expect
    .soft(useThreadReadStore.getState().byChatId[CHAT_ARTIFACT.id])
    .toBeUndefined();
  expect(shown).not.toHaveBeenCalled();
});

it("records both receipts exactly once when the cover lifts", async () => {
  const { release, seen, shown } = await coveredTail();
  seen.mockClear();
  shown.mockClear();
  await release();
  expect.soft(seen).toHaveBeenCalledTimes(1);
  expect(shown).toHaveBeenCalledTimes(1);
});
