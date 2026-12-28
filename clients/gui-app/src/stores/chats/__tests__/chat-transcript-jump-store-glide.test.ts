import { afterEach, expect, it } from "vitest";
import { useChatTranscriptJumpStore } from "../chat-tab-transcript-jump-store";

const first = {
  tileInstanceId: "tile-glide-1",
  chatId: "same-chat",
  publicId: null,
  target: { kind: "end" },
} as const;

afterEach(() => {
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
});

it("retires only the replaced occurrence and keeps a newer jump when the old landing reports", () => {
  const { requestJump, finishJump } = useChatTranscriptJumpStore.getState();
  const requests = () => useChatTranscriptJumpStore.getState().requestsByTileId;
  requestJump({ ...first, glide: "conversation" });
  const old = requests()[first.tileInstanceId];
  if (old === undefined) throw new Error("expected the quote jump");
  requestJump({ ...first, tileInstanceId: "tile-glide-2" });
  requestJump(first);
  finishJump(first.tileInstanceId, old.requestId);
  expect(old.signal.aborted).toBe(true);
  expect(requests()[first.tileInstanceId]?.signal.aborted).toBe(false);
  expect(requests()[first.tileInstanceId]?.glide).toBeUndefined();
  expect(requests()["tile-glide-2"]?.signal.aborted).toBe(false);
});
