import { afterEach, describe, expect, it } from "vitest";
import {
  setWorkerListOpen,
  setWorkingAgentsOpen,
} from "../working-agents-open-store";
import { workerListOpen } from "./worker-list-open-probe";

const CHAT = "chat-open-store";
const OTHER = "chat-open-store-other";

afterEach(() => {
  setWorkerListOpen(CHAT, null);
  setWorkerListOpen(OTHER, null);
});

describe("the open worker list of a chat", () => {
  it("is one at a time: opening one closes the other", () => {
    setWorkerListOpen(CHAT, "working");
    setWorkerListOpen(CHAT, "failed");

    expect(workerListOpen(CHAT)).toBe("failed");
  });

  it("is kept per chat", () => {
    setWorkerListOpen(CHAT, "failed");
    setWorkerListOpen(OTHER, "working");
    setWorkerListOpen(OTHER, null);

    expect(workerListOpen(CHAT)).toBe("failed");
    expect(workerListOpen(OTHER)).toBeNull();
  });

  it("opens the working list through the panel's setter, and closes it", () => {
    setWorkingAgentsOpen(CHAT, true);
    expect(workerListOpen(CHAT)).toBe("working");

    setWorkingAgentsOpen(CHAT, false);
    expect(workerListOpen(CHAT)).toBeNull();
  });

  it("leaves an open failed list as it is when the working list is closed", () => {
    setWorkerListOpen(CHAT, "failed");

    setWorkingAgentsOpen(CHAT, false);

    expect(workerListOpen(CHAT)).toBe("failed");
  });
});
