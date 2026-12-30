import { openChatSubscribeWindowedServerFrameSchemaV183 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  resolveTurnFrame,
  resolveTurnSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type { RecordStreamFrame } from "@traycer-clients/shared/host-transport/chat-record-transfer";

// Store fixtures bypass ChatStreamClient and have no prior wire orders.
export function parseRecordFixture(input: unknown): RecordStreamFrame {
  const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse(input);
  switch (frame.kind) {
    case "snapshot": {
      const snapshot = resolveTurnSnapshot(frame.snapshot, undefined);
      if (snapshot) return { ...frame, snapshot };
      break;
    }
    case "turn": {
      const turn = resolveTurnFrame(frame, new Map());
      if (turn) return turn;
      break;
    }
    case "range":
    case "record":
    case "openingTranscript":
      return frame;
  }
  throw new Error("Expected a full record frame");
}
