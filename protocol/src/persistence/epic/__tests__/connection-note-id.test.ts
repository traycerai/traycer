import { describe, expect, it } from "vitest";
import {
  connectionNoteId,
  connectionOfNote,
} from "@traycer/protocol/persistence/epic/connection-note-id";

describe("the id of a connection's note", () => {
  it.each(["delivery-1", "delivery:with:colons"])(
    "gives its connection back beside the delivery %s",
    (deliveryId) => {
      expect(connectionOfNote(connectionNoteId("install-1", deliveryId))).toBe(
        "install-1",
      );
    },
  );

  it.each([
    "message-1",
    "assistant:turn-1",
    "connection-note:",
    "connection-note::x",
  ])("names no connection for %s", (messageId) => {
    expect(connectionOfNote(messageId)).toBeNull();
  });
});
