import { act } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { beginChatLiveMove, clearChatLiveMove } from "../chat-live-move-state";

export function moveRow(epicId: string, chatId: string): void {
  act(() => {
    beginChatLiveMove({
      epicId,
      chatId,
      sourceHostId: "source",
      targetHostId: "destination",
      targetLabel: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });
  });
  onTestFinished(() => {
    act(() => clearChatLiveMove(epicId, chatId));
  });
}
