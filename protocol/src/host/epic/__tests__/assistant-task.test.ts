import { version as uuidVersion } from "uuid";
import { describe, expect, it } from "vitest";
import {
  assistantTaskIdFor,
  isAssistantTaskId,
} from "@traycer/protocol/host/epic/assistant-task";

describe("assistant task id", () => {
  it("derives the value its namespace fixes for good", () => {
    // uuid5 of the id under 1716ed61-0788-4b2d-a9b0-c4ab2a7386e5, computed with Python's uuid module,
    // with the version digit set to 8.
    const taskId = assistantTaskIdFor("0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90");

    expect(taskId).toBe("715334c1-c902-85ad-92d3-09abcc6bcffc");
    expect(uuidVersion(taskId)).toBe(8);
  });

  it("recognises a person's own id, and not when asked of another person", () => {
    const userId = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
    const otherUserId = "5e2a9d47-1c83-4f6b-8a20-7b9e3c4d1f65";
    const taskId = assistantTaskIdFor(userId);

    expect(isAssistantTaskId(taskId, userId)).toBe(true);
    expect(isAssistantTaskId(taskId, otherUserId)).toBe(false);
  });
});
