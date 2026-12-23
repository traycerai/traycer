import { afterEach, describe, expect, it } from "vitest";
import {
  setWorkerListOpen,
  setWorkingAgentsOpen,
} from "../working-agents-open-store";
import { workerListOpen } from "./worker-list-open-probe";

const EPIC = "epic-open-store";
const CHAT = "chat-open-store";
const OTHER = "chat-open-store-other";

afterEach(() => {
  setWorkerListOpen(EPIC, CHAT, null);
  setWorkerListOpen(EPIC, OTHER, null);
});

describe("the open worker list of a chat", () => {
  it("is one at a time: opening one closes the other", () => {
    setWorkerListOpen(EPIC, CHAT, "working");
    setWorkerListOpen(EPIC, CHAT, "failed");

    expect(workerListOpen(EPIC, CHAT)).toBe("failed");
  });

  it("is kept per chat", () => {
    setWorkerListOpen(EPIC, CHAT, "failed");
    setWorkerListOpen(EPIC, OTHER, "working");
    setWorkerListOpen(EPIC, OTHER, null);

    expect(workerListOpen(EPIC, CHAT)).toBe("failed");
    expect(workerListOpen(EPIC, OTHER)).toBeNull();
  });

  it("opens the working list through the panel's setter, and closes it", () => {
    setWorkingAgentsOpen(EPIC, CHAT, true);
    expect(workerListOpen(EPIC, CHAT)).toBe("working");

    setWorkingAgentsOpen(EPIC, CHAT, false);
    expect(workerListOpen(EPIC, CHAT)).toBeNull();
  });

  it("leaves an open failed list as it is when the working list is closed", () => {
    setWorkerListOpen(EPIC, CHAT, "failed");

    setWorkingAgentsOpen(EPIC, CHAT, false);

    expect(workerListOpen(EPIC, CHAT)).toBe("failed");
  });
});
